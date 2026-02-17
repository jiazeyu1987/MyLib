from flask import Blueprint, request

from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.task_queue_service import enqueue_task, get_task, list_tasks, run_worker_cycle

tasks_bp = Blueprint("tasks", __name__)


@tasks_bp.post("/tasks/submit")
def tasks_submit():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    task_type = str(payload.get("task_type") or "").strip()
    if not task_type:
        return error_response("E0001", "task_type is required")
    try:
        task = enqueue_task(
            task_type=task_type,
            payload=payload.get("payload") or {},
            max_retries=int(payload.get("max_retries", 2)),
        )
    except ValueError as exc:
        return error_response("E0001", str(exc))
    return success_response({"task": task})


@tasks_bp.post("/tasks/worker/run")
def tasks_worker_run():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    limit = int(payload.get("limit", 20))
    stats = run_worker_cycle(limit=max(1, min(limit, 200)))
    return success_response({"stats": stats})


@tasks_bp.get("/tasks/<task_id>")
def tasks_get(task_id: str):
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    task = get_task(task_id)
    if not task:
        return error_response("E0002", "task not found")
    return success_response({"task": task})


@tasks_bp.get("/tasks")
def tasks_list():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    limit = int(request.args.get("limit", 50))
    status = str(request.args.get("status", "")).strip() or None
    items = list_tasks(limit=limit, status=status)
    return success_response({"items": items, "count": len(items)})
