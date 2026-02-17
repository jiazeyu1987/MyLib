from __future__ import annotations

from flask import Blueprint, request

from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.notification_service import list_notification_outbox, send_notification

notifications_bp = Blueprint("notifications", __name__)


@notifications_bp.get("/notifications/outbox")
def notifications_outbox():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    limit = int(request.args.get("limit", 100))
    items = list_notification_outbox(limit=max(1, min(limit, 1000)))
    return success_response({"items": items, "count": len(items)})


@notifications_bp.post("/notifications/test")
def notifications_test():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    title = str(payload.get("title") or "test notification")
    severity = str(payload.get("severity") or "info")
    event_type = str(payload.get("event_type") or "manual_test")
    result = send_notification(
        event_type=event_type,
        title=title,
        severity=severity,
        payload=payload.get("payload") if isinstance(payload.get("payload"), dict) else {},
    )
    return success_response({"result": result})
