from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from ..extensions import db
from ..models import AsyncTask
from .acceptance_pipeline_service import run_acceptance_pipeline
from .external_ingest_service import run_external_ingest_job
from .trend_dashboard_service import run_weekly_trend_job


SUPPORTED_TASK_TYPES = {"trend_weekly", "acceptance_pipeline", "external_ingest"}


def _now() -> datetime:
    return datetime.now()


def enqueue_task(*, task_type: str, payload: dict, max_retries: int = 2) -> dict:
    if task_type not in SUPPORTED_TASK_TYPES:
        raise ValueError(f"unsupported task_type: {task_type}")
    row = AsyncTask(
        task_id=f"task-{uuid4().hex[:12]}",
        task_type=task_type,
        payload_json=payload or {},
        status="queued",
        max_retries=max(0, int(max_retries)),
    )
    db.session.add(row)
    db.session.commit()
    return serialize_task(row)


def serialize_task(row: AsyncTask) -> dict:
    return {
        "task_id": row.task_id,
        "task_type": row.task_type,
        "status": row.status,
        "retry_count": int(row.retry_count),
        "max_retries": int(row.max_retries),
        "payload": row.payload_json or {},
        "result": row.result_json or {},
        "error_message": row.error_message,
        "picked_at": row.picked_at.isoformat() + "Z" if row.picked_at else None,
        "finished_at": row.finished_at.isoformat() + "Z" if row.finished_at else None,
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
    }


def get_task(task_id: str) -> dict | None:
    row = AsyncTask.query.filter_by(task_id=task_id).first()
    if not row:
        return None
    return serialize_task(row)


def list_tasks(limit: int = 50, status: str | None = None) -> list[dict]:
    query = AsyncTask.query
    if status:
        query = query.filter_by(status=status)
    rows = query.order_by(AsyncTask.created_at.desc()).limit(max(1, min(limit, 500))).all()
    return [serialize_task(row) for row in rows]


def _execute_task(row: AsyncTask) -> dict:
    payload = row.payload_json or {}
    if row.task_type == "trend_weekly":
        return run_weekly_trend_job(
            topics=list(payload.get("topics") or []),
            time_window=str(payload.get("time_window") or "12m"),
            source=str(payload.get("source") or "queue"),
            allow_fallback=bool(payload.get("allow_fallback", True)),
            simulate_failure_topics=list(payload.get("simulate_failure_topics") or []),
        )
    if row.task_type == "acceptance_pipeline":
        return run_acceptance_pipeline(
            window_days=max(1, min(int(payload.get("days", 30)), 365)),
            app_version=str(payload.get("app_version") or "dev"),
            environment=str(payload.get("environment") or "queue"),
            dataset_snapshot_id=str(payload.get("dataset_snapshot_id") or ""),
            triggered_by=str(payload.get("triggered_by") or "queue"),
        )
    if row.task_type == "external_ingest":
        return run_external_ingest_job(
            sources=list(payload.get("sources") or []),
            time_window=str(payload.get("time_window") or "").strip() or None,
            trigger_source=str(payload.get("trigger_source") or "queue"),
            connector_mode=str(payload.get("connector_mode") or "").strip() or None,
        )
    raise ValueError(f"unsupported task_type: {row.task_type}")


def run_worker_cycle(limit: int = 20) -> dict:
    rows = (
        AsyncTask.query.filter(AsyncTask.status.in_(["queued", "retrying"]))
        .order_by(AsyncTask.created_at.asc())
        .limit(max(1, min(limit, 200)))
        .all()
    )
    stats = {"picked": 0, "success": 0, "failed": 0}
    for row in rows:
        stats["picked"] += 1
        row.status = "running"
        row.picked_at = _now()
        db.session.commit()
        try:
            result = _execute_task(row)
            row.result_json = result
            row.status = "success"
            row.error_message = None
            stats["success"] += 1
        except Exception as exc:
            row.retry_count = int(row.retry_count) + 1
            row.error_message = str(exc)
            if row.retry_count > int(row.max_retries):
                row.status = "failed"
                stats["failed"] += 1
            else:
                row.status = "retrying"
        finally:
            row.finished_at = _now()
            db.session.commit()
    return stats
