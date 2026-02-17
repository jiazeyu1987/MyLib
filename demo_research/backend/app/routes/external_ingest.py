from __future__ import annotations

from flask import Blueprint, request

from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.external_ingest_service import list_external_ingest_runs, run_external_ingest_job
from ..services.patent_intel_service import (
    get_patent_intel_summary,
    list_patent_intel,
    list_patent_legal_events,
)
from ..services.task_queue_service import enqueue_task, get_task, run_worker_cycle

external_ingest_bp = Blueprint("external_ingest", __name__)


def _parse_sources(raw) -> list[str]:
    if isinstance(raw, list):
        return [str(item).strip() for item in raw if str(item).strip()]
    if isinstance(raw, str):
        return [part.strip() for part in raw.split(",") if part.strip()]
    return []


@external_ingest_bp.post("/external/ingest/run")
def external_ingest_run():
    if not can("ingest"):
        return error_response("E0001", "permission denied: ingest required")

    payload = request.get_json(silent=True) or {}
    sources = _parse_sources(payload.get("sources"))
    time_window = str(payload.get("time_window") or "").strip() or None
    trigger_source = str(payload.get("trigger_source") or "api")
    connector_mode = str(payload.get("connector_mode") or "").strip() or None
    via_queue = bool(payload.get("via_queue", False))

    if via_queue:
        task = enqueue_task(
            task_type="external_ingest",
            payload={
                "sources": sources,
                "time_window": time_window,
                "trigger_source": trigger_source,
                "connector_mode": connector_mode,
            },
            max_retries=2,
        )
        run_worker_cycle(limit=10)
        final_task = get_task(task["task_id"]) or {}
        result = final_task.get("result") or {}
        return success_response({"task": final_task, "report": result})

    report = run_external_ingest_job(
        sources=sources,
        time_window=time_window,
        trigger_source=trigger_source,
        connector_mode=connector_mode,
    )
    return success_response({"report": report})


@external_ingest_bp.get("/external/ingest/runs")
def external_ingest_runs():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    limit = int(request.args.get("limit", 20))
    items = list_external_ingest_runs(limit=limit)
    return success_response({"items": items, "count": len(items)})


@external_ingest_bp.get("/external/patent/intel")
def external_patent_intel():
    if not can("query"):
        return error_response("E0001", "permission denied: query required")
    limit = int(request.args.get("limit", 50))
    legal_status = request.args.get("legal_status", "").strip() or None
    items = list_patent_intel(limit=max(1, min(limit, 500)), legal_status=legal_status)
    return success_response({"items": items, "count": len(items)})


@external_ingest_bp.get("/external/patent/intel/summary")
def external_patent_intel_summary():
    if not can("query"):
        return error_response("E0001", "permission denied: query required")
    days = int(request.args.get("days", 180))
    summary = get_patent_intel_summary(window_days=max(1, min(days, 3650)))
    return success_response({"summary": summary})


@external_ingest_bp.get("/external/patent/intel/events")
def external_patent_intel_events():
    if not can("query"):
        return error_response("E0001", "permission denied: query required")
    source_id = request.args.get("source_id", "").strip() or None
    limit = int(request.args.get("limit", 200))
    items = list_patent_legal_events(source_id=source_id, limit=max(1, min(limit, 1000)))
    return success_response({"items": items, "count": len(items)})
