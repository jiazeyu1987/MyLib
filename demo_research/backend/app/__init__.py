import os
import time
from pathlib import Path

from flask import Flask, g, request, send_from_directory

try:
    from flask_cors import CORS
except ImportError:  # pragma: no cover - fallback for minimal test env
    def CORS(_app, *args, **kwargs):
        return _app

from .config import Config
from .extensions import db
from .routes import ALL_BLUEPRINTS
from .services.api_response import error_response
from .services.bootstrap import seed_sample_documents
from .services.cost_governance_service import get_current_degrade_level, record_request_cost
from .services.observability_service import init_request_observation, record_request_observation
from .services.prometheus_exporter_service import (
    record_prometheus_cost,
    record_prometheus_request,
)
from .services.rate_limit import is_rate_limited
from .services.schema_compat_service import apply_runtime_sqlite_compat_migrations
from .services.trace import ensure_trace_context, get_span_id, get_trace_id


def create_app() -> Flask:
    app = Flask(__name__)
    app.config.from_object(Config)
    # Re-resolve DATABASE_URL at runtime so tests that set env per case are isolated.
    app.config["SQLALCHEMY_DATABASE_URI"] = os.getenv(
        "DATABASE_URL",
        app.config.get("SQLALCHEMY_DATABASE_URI"),
    )
    app.config["AUTHZ_ALLOW_LEGACY_ANON"] = (
        str(os.getenv("AUTHZ_ALLOW_LEGACY_ANON", "0")).strip().lower() in {"1", "true", "yes"}
    )

    CORS(app, resources={r"/api/*": {"origins": "*"}})
    db.init_app(app)

    @app.before_request
    def _before_request():
        ensure_trace_context()
        init_request_observation()
        # Very lightweight in-memory limiter for MVP.
        from flask import request

        if request.path.startswith("/api/v1") and not request.path.endswith("/health"):
            if app.config.get("TESTING"):
                return None
            client_id = f"{request.remote_addr or 'unknown'}:{request.headers.get('User-Agent', '-')[:80]}"
            if is_rate_limited(client_id):
                return error_response("E0004")
            degrade_level = get_current_degrade_level()
            if degrade_level == "hard" and request.path in {
                "/api/v1/proposals",
                "/api/v1/trend/weekly/run",
            }:
                return error_response(
                    "E5001",
                    "service temporarily degraded due to cost control policy",
                    status_code=503,
                    details={"degrade_level": degrade_level},
                )

    @app.after_request
    def _after_request(response):
        response.headers["X-Trace-Id"] = get_trace_id()
        response.headers["X-Span-Id"] = get_span_id()
        try:
            record_request_observation(status_code=int(response.status_code))
            cost_result = record_request_cost(
                endpoint=request.path,
                request_size_bytes=int(request.content_length or 0),
                response_size_bytes=len(response.get_data() or b""),
                status_code=int(response.status_code),
            )
            latency_sec = 0.0
            started = float(getattr(g, "request_started_at", 0.0) or 0.0)
            if started > 0:
                latency_sec = max(0.0, time.perf_counter() - started)
            record_prometheus_request(
                method=request.method,
                path=request.path,
                status_code=int(response.status_code),
                latency_sec=latency_sec,
            )
            if isinstance(cost_result, dict) and cost_result.get("recorded"):
                record_prometheus_cost(
                    amount=float(cost_result.get("total_cost") or 0.0),
                    currency="CNY",
                    model_strategy=str(cost_result.get("model_strategy") or "standard"),
                )
        except Exception:
            # Observability/cost logging should not break request path.
            pass
        return response

    @app.errorhandler(404)
    def _not_found(_err):
        return error_response("E0002")

    @app.errorhandler(500)
    def _server_error(_err):
        return error_response("E5000")

    for bp in ALL_BLUEPRINTS:
        app.register_blueprint(bp, url_prefix="/api/v1")

    with app.app_context():
        db.create_all()
        apply_runtime_sqlite_compat_migrations()
        seed_sample_documents()

    @app.get("/artifacts/<path:filename>")
    def get_artifact(filename: str):
        artifact_dir = Path(app.root_path).parent / "data" / "artifacts"
        return send_from_directory(artifact_dir, filename, as_attachment=False)

    return app
