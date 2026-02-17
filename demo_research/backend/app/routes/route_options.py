from flask import Blueprint, request

from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.route_generation_service import generate_route_candidates

route_options_bp = Blueprint("route_options", __name__)


@route_options_bp.post("/routes/generate")
def generate_routes():
    if not can("score"):
        return error_response("E0001", "permission denied: score required")
    payload = request.get_json(silent=True) or {}
    objective = str(payload.get("objective") or "").strip()
    if not objective:
        return error_response("E0001", "objective is required")

    routes = generate_route_candidates(
        objective=objective,
        constraints=payload.get("constraints"),
        evidence_bundle=payload.get("evidence_bundle"),
        min_routes=max(2, int(payload.get("min_routes", 3))),
    )
    return success_response({"route_candidates": routes, "count": len(routes)})
