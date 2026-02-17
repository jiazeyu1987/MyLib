from __future__ import annotations

import copy
from pathlib import Path
import re
from uuid import uuid4

import jsonschema
import yaml


def _load_spec() -> dict:
    spec_file = Path(__file__).resolve().parents[2] / "doc" / "spec" / "assets" / "openapi_mvp.yaml"
    return yaml.safe_load(spec_file.read_text(encoding="utf-8"))


def _resolve_pointer(spec: dict, pointer: str):
    current = spec
    for part in pointer.lstrip("#/").split("/"):
        current = current[part]
    return current


def _normalize_nullable(schema: dict) -> dict:
    if schema.get("nullable") and "type" in schema and isinstance(schema["type"], str):
        schema["type"] = [schema["type"], "null"]
    schema.pop("nullable", None)
    return schema


def _resolve_schema(schema: dict, spec: dict) -> dict:
    schema = copy.deepcopy(schema)
    if "$ref" in schema:
        base = copy.deepcopy(_resolve_pointer(spec, schema["$ref"]))
        schema.pop("$ref")
        base.update(schema)
        schema = base
    schema = _normalize_nullable(schema)

    for key, value in list(schema.items()):
        if isinstance(value, dict):
            schema[key] = _resolve_schema(value, spec)
        elif isinstance(value, list):
            schema[key] = [_resolve_schema(item, spec) if isinstance(item, dict) else item for item in value]
    return schema


def _response_schema(spec: dict, path: str, method: str, status: str = "200") -> dict:
    schema = (
        spec["paths"][path][method]["responses"][status]["content"]["application/json"]["schema"]
    )
    return _resolve_schema(schema, spec)


def _validate(instance: dict, schema: dict):
    jsonschema.Draft7Validator(schema).validate(instance)


def _normalize_path(path: str) -> str:
    normalized = re.sub(r"<[^>]+>", "{}", path)
    normalized = re.sub(r"\{[^}]+\}", "{}", normalized)
    return normalized


def test_openapi_paths_methods_exist_in_flask_app(app):
    spec = _load_spec()
    implemented = {}
    for rule in app.url_map.iter_rules():
        if not rule.rule.startswith("/api/v1"):
            continue
        path = rule.rule.replace("/api/v1", "", 1) or "/"
        path = _normalize_path(path)
        methods = {m.lower() for m in rule.methods if m not in {"HEAD", "OPTIONS"}}
        implemented[path] = methods

    missing = []
    for path, methods in spec["paths"].items():
        normalized_path = _normalize_path(path)
        if normalized_path not in implemented:
            missing.append(path)
            continue
        for method in methods.keys():
            if method.lower() not in implemented[normalized_path]:
                missing.append(f"{method.upper()} {path}")

    assert not missing, f"OpenAPI path/method missing in app: {missing}"


def test_openapi_response_schema_validation(client):
    spec = _load_spec()
    ingest_key = f"contract-ingest-{uuid4().hex[:8]}"
    proposal_key = f"contract-proposal-{uuid4().hex[:8]}"
    feedback_key = f"contract-feedback-{uuid4().hex[:8]}"
    proposal_id = f"P-contract-{uuid4().hex[:8]}"

    # 1. ingest
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "paper",
            "documents": [{"source_format": "text", "title": "a", "content": "b"}],
        },
        headers={"Idempotency-Key": ingest_key},
    )
    assert ingest_resp.status_code == 200
    _validate(ingest_resp.get_json(), _response_schema(spec, "/ingest/jobs", "post"))

    # 2. query
    query_resp = client.post("/api/v1/query", json={"query_text": "thermal", "page_size": 5})
    assert query_resp.status_code == 200
    _validate(query_resp.get_json(), _response_schema(spec, "/query", "post"))

    # 3. evidence
    evidence_resp = client.post("/api/v1/evidence", json={"claim_text": "thermal route"})
    assert evidence_resp.status_code == 200
    _validate(evidence_resp.get_json(), _response_schema(spec, "/evidence", "post"))

    # 4. score + score evaluate
    score_resp = client.post(
        "/api/v1/score",
        json={
            "route_candidates": ["A", "B"],
            "constraints": {"target_unit_cost": 1.2},
            "evidence_bundle": [{"source_id": "SRC-1", "snippet": "cost and process"}] * 5,
        },
    )
    assert score_resp.status_code == 200
    score_body = score_resp.get_json()
    _validate(score_body, _response_schema(spec, "/score", "post"))

    score_eval_resp = client.post(
        "/api/v1/score/evaluate",
        json={
            "route_candidates": ["A", "B"],
            "constraints": {"target_unit_cost": 1.2},
            "expected_total": float(score_body["total_score"]),
            "tolerance": 0.5,
        },
    )
    assert score_eval_resp.status_code == 200
    _validate(score_eval_resp.get_json(), _response_schema(spec, "/score/evaluate", "post"))

    score_config_resp = client.get("/api/v1/score/config")
    assert score_config_resp.status_code == 200
    _validate(score_config_resp.get_json(), _response_schema(spec, "/score/config", "get"))

    # 5. proposal + edit + confirm
    proposal_resp = client.post(
        "/api/v1/proposals",
        json={
            "proposal_id": proposal_id,
            "objective": "contract validation",
            "score_result": score_body,
            "evidence_bundle": [{"source_id": "SRC-1", "snippet": "evidence"}] * 5,
        },
        headers={"Idempotency-Key": proposal_key},
    )
    assert proposal_resp.status_code == 200
    _validate(proposal_resp.get_json(), _response_schema(spec, "/proposals", "post"))

    edit_resp = client.post(
        "/api/v1/proposals/edit",
        json={"proposal_id": proposal_id, "edited_md": "# edited"},
    )
    assert edit_resp.status_code == 200
    _validate(edit_resp.get_json(), _response_schema(spec, "/proposals/edit", "post"))

    confirm_resp = client.post(
        "/api/v1/proposals/confirm",
        json={"proposal_id": proposal_id, "approved": True},
        headers={"X-User-Role": "rnd_manager"},
    )
    assert confirm_resp.status_code == 200
    _validate(confirm_resp.get_json(), _response_schema(spec, "/proposals/confirm", "post"))

    # 6. trend
    trend_resp = client.post("/api/v1/trend", json={"topic": "thermal", "time_window": "12m"})
    assert trend_resp.status_code == 200
    _validate(trend_resp.get_json(), _response_schema(spec, "/trend", "post"))

    trend_weekly_run_resp = client.post(
        "/api/v1/trend/weekly/run",
        json={"topics": ["thermal"], "time_window": "12m"},
    )
    assert trend_weekly_run_resp.status_code == 200
    _validate(
        trend_weekly_run_resp.get_json(),
        _response_schema(spec, "/trend/weekly/run", "post"),
    )

    trend_weekly_snapshots_resp = client.get("/api/v1/trend/weekly/snapshots?limit=5")
    assert trend_weekly_snapshots_resp.status_code == 200
    _validate(
        trend_weekly_snapshots_resp.get_json(),
        _response_schema(spec, "/trend/weekly/snapshots", "get"),
    )

    # 7. feedback
    feedback_resp = client.post(
        "/api/v1/feedback",
        json={
            "proposal_id": proposal_id,
            "review_id": "R-contract-1",
            "adopted": False,
            "reason": "need more evidence",
            "stage_result": "hold",
        },
        headers={"Idempotency-Key": feedback_key},
    )
    assert feedback_resp.status_code == 200
    _validate(feedback_resp.get_json(), _response_schema(spec, "/feedback", "post"))

    weight_proposal_resp = client.post("/api/v1/feedback/weights/proposal", json={"limit": 20})
    assert weight_proposal_resp.status_code == 200
    _validate(
        weight_proposal_resp.get_json(),
        _response_schema(spec, "/feedback/weights/proposal", "post"),
    )
    proposal_payload = weight_proposal_resp.get_json()["proposal"]

    weight_approve_resp = client.post(
        "/api/v1/feedback/weights/approve",
        json={
            "approver": "contract-tester",
            "reason": "contract test approval",
            "proposal": proposal_payload,
        },
        headers={"X-User-Role": "product_owner"},
    )
    assert weight_approve_resp.status_code == 200
    _validate(
        weight_approve_resp.get_json(),
        _response_schema(spec, "/feedback/weights/approve", "post"),
    )
    approved_version = weight_approve_resp.get_json()["result"]["new_version"]

    weight_history_resp = client.get("/api/v1/feedback/weights/history?limit=10")
    assert weight_history_resp.status_code == 200
    _validate(
        weight_history_resp.get_json(),
        _response_schema(spec, "/feedback/weights/history", "get"),
    )

    weight_rollback_resp = client.post(
        "/api/v1/feedback/weights/rollback",
        json={
            "operator": "contract-tester",
            "reason": "contract rollback test",
            "target_version": approved_version,
        },
        headers={"X-User-Role": "product_owner"},
    )
    assert weight_rollback_resp.status_code == 200
    _validate(
        weight_rollback_resp.get_json(),
        _response_schema(spec, "/feedback/weights/rollback", "post"),
    )

    # 8. metrics summary + acceptance
    metrics_resp = client.get("/api/v1/metrics/summary?days=30")
    assert metrics_resp.status_code == 200
    _validate(metrics_resp.get_json(), _response_schema(spec, "/metrics/summary", "get"))

    acceptance_resp = client.get("/api/v1/metrics/acceptance?days=30")
    assert acceptance_resp.status_code == 200
    _validate(acceptance_resp.get_json(), _response_schema(spec, "/metrics/acceptance", "get"))

    acceptance_run_resp = client.post("/api/v1/metrics/acceptance/run", json={"days": 30})
    assert acceptance_run_resp.status_code == 200
    _validate(
        acceptance_run_resp.get_json(),
        _response_schema(spec, "/metrics/acceptance/run", "post"),
    )

    acceptance_history_resp = client.get("/api/v1/metrics/acceptance/history?limit=10")
    assert acceptance_history_resp.status_code == 200
    _validate(
        acceptance_history_resp.get_json(),
        _response_schema(spec, "/metrics/acceptance/history", "get"),
    )

    nfr_performance_resp = client.get("/api/v1/metrics/nfr/performance?days=30")
    assert nfr_performance_resp.status_code == 200
    _validate(
        nfr_performance_resp.get_json(),
        _response_schema(spec, "/metrics/nfr/performance", "get"),
    )

    nfr_stability_resp = client.get("/api/v1/metrics/nfr/stability?days=30")
    assert nfr_stability_resp.status_code == 200
    _validate(
        nfr_stability_resp.get_json(),
        _response_schema(spec, "/metrics/nfr/stability", "get"),
    )

    cost_summary_resp = client.get("/api/v1/metrics/cost/summary?days=30")
    assert cost_summary_resp.status_code == 200
    _validate(
        cost_summary_resp.get_json(),
        _response_schema(spec, "/metrics/cost/summary", "get"),
    )

    cost_alerts_resp = client.get("/api/v1/metrics/cost/alerts?days=30&limit=10")
    assert cost_alerts_resp.status_code == 200
    _validate(
        cost_alerts_resp.get_json(),
        _response_schema(spec, "/metrics/cost/alerts", "get"),
    )

    observability_summary_resp = client.get("/api/v1/metrics/observability/summary?days=30")
    assert observability_summary_resp.status_code == 200
    _validate(
        observability_summary_resp.get_json(),
        _response_schema(spec, "/metrics/observability/summary", "get"),
    )

    observability_alerts_resp = client.get("/api/v1/metrics/observability/alerts?days=30&limit=10")
    assert observability_alerts_resp.status_code == 200
    _validate(
        observability_alerts_resp.get_json(),
        _response_schema(spec, "/metrics/observability/alerts", "get"),
    )
