from flask import Blueprint, request

from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.cost_governance_service import get_current_model_strategy
from ..services.route_generation_service import generate_route_candidates
from ..services.score_eval_service import record_score_eval
from ..services.scoring_service import score_routes
from ..services.weight_governance_service import get_active_score_config

score_bp = Blueprint("score", __name__)


@score_bp.post("/score")
def score():
    if not can("score"):
        return error_response("E0001", "permission denied: score required")
    payload = request.get_json(silent=True) or {}
    route_candidates = payload.get("route_candidates", [])
    constraints = payload.get("constraints", {})
    evidence_bundle = payload.get("evidence_bundle", [])
    objective = str(payload.get("objective") or "")

    auto_generated = False
    if not route_candidates:
        route_candidates = generate_route_candidates(
            objective=objective or "Auto generated objective",
            constraints=constraints,
            evidence_bundle=evidence_bundle,
            min_routes=3,
        )
        auto_generated = True

    result = score_routes(
        route_candidates=route_candidates,
        constraints=constraints,
        evidence_bundle=evidence_bundle,
    )
    model_strategy = get_current_model_strategy()

    eval_payload = None
    if payload.get("expected_total") is not None:
        eval_payload = record_score_eval(
            expected_total=float(payload.get("expected_total")),
            actual_total=float(result.get("total_score", 0)),
            tolerance=float(payload.get("tolerance", 0.1)),
            route_count=len(result.get("route_scores", [])),
            notes=str(payload.get("notes") or ""),
        )

    return success_response(
        {
            "auto_generated_routes": auto_generated,
            **result,
            "model_strategy": model_strategy,
            "evaluation": eval_payload,
        }
    )


@score_bp.get("/score/config")
def get_score_config():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    config = get_active_score_config()
    return success_response({"config": config})


@score_bp.post("/score/evaluate")
def evaluate_score():
    if not can("score"):
        return error_response("E0001", "permission denied: score required")
    payload = request.get_json(silent=True) or {}
    expected_total = payload.get("expected_total")
    route_candidates = payload.get("route_candidates", [])
    if expected_total is None:
        return error_response("E0001", "expected_total is required")
    if not route_candidates:
        return error_response("E0001", "route_candidates is required")

    constraints = payload.get("constraints", {})
    evidence_bundle = payload.get("evidence_bundle", [])
    result = score_routes(
        route_candidates=route_candidates,
        constraints=constraints,
        evidence_bundle=evidence_bundle,
    )
    eval_payload = record_score_eval(
        expected_total=float(expected_total),
        actual_total=float(result.get("total_score", 0)),
        tolerance=float(payload.get("tolerance", 0.1)),
        route_count=len(result.get("route_scores", [])),
        notes=str(payload.get("notes") or ""),
    )
    return success_response({"score_result": result, "model_strategy": get_current_model_strategy(), "evaluation": eval_payload})
