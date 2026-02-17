from flask import Blueprint, request

from ..services.api_response import success_response
from ..services.api_response import error_response
from ..services.authz_service import can
from ..services.trend_dashboard_service import (
    get_trend_dashboard,
    list_weekly_trend_snapshots,
    run_weekly_trend_job,
)

trend_bp = Blueprint("trend", __name__)


@trend_bp.post("/trend")
def trend():
    if not can("weekly"):
        return error_response("E0001", "permission denied: weekly required")
    payload = request.get_json(silent=True) or {}
    topic = (payload.get("topic") or "").strip()
    time_window = (payload.get("time_window") or "12m").strip().lower()
    allow_fallback = bool(payload.get("allow_fallback", True))
    simulate_failure = bool(payload.get("simulate_failure", False))
    force_change_alert = bool(payload.get("simulate_change_event", False))

    result = get_trend_dashboard(
        topic=topic,
        time_window=time_window,
        source="api",
        allow_fallback=allow_fallback,
        simulate_failure=simulate_failure,
        force_change_alert=force_change_alert,
    )
    return success_response(result)


@trend_bp.post("/trend/weekly/run")
def trend_weekly_run():
    if not can("weekly"):
        return error_response("E0001", "permission denied: weekly required")
    payload = request.get_json(silent=True) or {}
    topics = payload.get("topics") or []
    if not isinstance(topics, list):
        topics = []
    time_window = str(payload.get("time_window") or "12m")
    allow_fallback = bool(payload.get("allow_fallback", True))
    simulate_failure_topics = payload.get("simulate_failure_topics") or []
    if not isinstance(simulate_failure_topics, list):
        simulate_failure_topics = []
    simulate_change_topics = payload.get("simulate_change_topics") or []
    if not isinstance(simulate_change_topics, list):
        simulate_change_topics = []

    result = run_weekly_trend_job(
        topics=[str(item) for item in topics],
        time_window=time_window,
        source=str(payload.get("source") or "api"),
        allow_fallback=allow_fallback,
        simulate_failure_topics=[str(item) for item in simulate_failure_topics],
        simulate_change_topics=[str(item) for item in simulate_change_topics],
        event_occurred_at=str(payload.get("event_occurred_at") or "").strip() or None,
    )
    return success_response(result)


@trend_bp.get("/trend/weekly/snapshots")
def trend_weekly_snapshots():
    if not can("weekly"):
        return error_response("E0001", "permission denied: weekly required")
    topic = request.args.get("topic", "").strip() or None
    limit = int(request.args.get("limit", 20))
    items = list_weekly_trend_snapshots(topic=topic, limit=limit)
    return success_response({"items": items, "count": len(items)})
