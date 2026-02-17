from __future__ import annotations

import json
import math
import time
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

from ..extensions import db
from ..models import ExternalIngestRun, ExternalSourceState
from .external_connectors import CONNECTOR_REGISTRY
from .ingest_job_service import run_ingest_documents
from .time_utils import utc_iso, utc_now_naive


def _policy_file() -> Path:
    return Path(__file__).resolve().parents[1] / "configs" / "external_ingest_policy.json"


def _load_policy() -> dict:
    path = _policy_file()
    if not path.exists():
        return {
            "default": {
                "time_window": "24m",
                "limit_per_source": 20,
                "max_items_per_run": 80,
                "max_retries": 2,
            },
            "enabled_sources": [
                "paper",
                "patent",
                "competitor",
                "peer",
                "supply_chain",
                "standard",
                "market",
            ],
            "source_policies": {},
        }
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("external_ingest_policy.json must be an object")
    return data


def _merge_source_policy(policy: dict, source_type: str, override_time_window: str | None) -> dict:
    default_policy = dict(policy.get("default") or {})
    source_policy = dict((policy.get("source_policies") or {}).get(source_type) or {})
    merged = {**default_policy, **source_policy}
    if override_time_window:
        merged["time_window"] = override_time_window
    merged["limit_per_source"] = max(0, int(merged.get("limit_per_source", 20)))
    merged["max_items_per_run"] = max(0, int(default_policy.get("max_items_per_run", 80)))
    merged["max_retries"] = max(0, int(merged.get("max_retries", default_policy.get("max_retries", 2))))
    merged["time_window"] = str(merged.get("time_window") or "24m")
    return merged


def _p95(values: list[int]) -> int:
    if not values:
        return 0
    sorted_values = sorted(values)
    idx = max(0, int(math.ceil(len(sorted_values) * 0.95)) - 1)
    return int(sorted_values[idx])


def _get_state(source_type: str) -> ExternalSourceState:
    row = ExternalSourceState.query.filter_by(source_type=source_type).first()
    if row:
        return row
    row = ExternalSourceState(source_type=source_type)
    db.session.add(row)
    db.session.flush()
    return row


def _serialize_run(row: ExternalIngestRun) -> dict:
    return {
        "run_id": row.run_id,
        "trigger_source": row.trigger_source,
        "status": row.status,
        "total_sources": int(row.total_sources),
        "success_sources": int(row.success_sources),
        "failed_sources": int(row.failed_sources),
        "total_fetched": int(row.total_fetched),
        "total_ingested": int(row.total_ingested),
        "total_failed": int(row.total_failed),
        "retry_cases": int(row.retry_cases),
        "retry_successes": int(row.retry_successes),
        "latency_p95_ms": int(row.latency_p95_ms),
        "started_at": row.started_at.isoformat() + "Z" if row.started_at else None,
        "finished_at": row.finished_at.isoformat() + "Z" if row.finished_at else None,
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
        "report": row.report_json or {},
    }


def run_external_ingest_job(
    *,
    sources: list[str] | None = None,
    time_window: str | None = None,
    trigger_source: str = "manual",
    connector_mode: str | None = None,
) -> dict:
    policy = _load_policy()
    enabled = [str(item) for item in (policy.get("enabled_sources") or []) if str(item).strip()]
    selected_sources = [str(item) for item in (sources or enabled) if str(item).strip()]
    selected_sources = list(dict.fromkeys(selected_sources))
    selected_sources = [src for src in selected_sources if src in CONNECTOR_REGISTRY]
    if not selected_sources:
        selected_sources = [src for src in enabled if src in CONNECTOR_REGISTRY]
    if not selected_sources:
        return {
            "run_id": f"ext-ingest-{uuid4().hex[:10]}",
            "status": "failed",
            "message": "no available source connectors",
            "sources": [],
            "stats": {},
        }

    run_id = f"ext-ingest-{uuid4().hex[:10]}"
    started_at = utc_now_naive()
    max_items_per_run = max(0, int((policy.get("default") or {}).get("max_items_per_run", 80)))
    remaining_budget = max_items_per_run

    source_reports: list[dict] = []
    latencies = []
    total_fetched = 0
    total_ingested = 0
    total_failed = 0
    retry_cases = 0
    retry_successes = 0
    success_sources = 0
    failed_sources = 0

    for source_type in selected_sources:
        merged_policy = _merge_source_policy(policy, source_type, time_window)
        source_limit = int(merged_policy.get("limit_per_source", 20))
        if max_items_per_run > 0:
            source_limit = min(source_limit, max(0, remaining_budget))
        connector = CONNECTOR_REGISTRY[source_type]
        state = _get_state(source_type)

        attempts = 0
        connector_result = None
        last_error = None
        start_ts = time.perf_counter()
        max_retries = int(merged_policy.get("max_retries", 2))
        while attempts <= max_retries:
            attempts += 1
            try:
                connector_result = connector.incremental_fetch(
                    last_cursor=state.last_cursor,
                    last_published_at=state.last_published_at.isoformat() if state.last_published_at else None,
                    limit=source_limit,
                    time_window=str(merged_policy.get("time_window") or "24m"),
                    connector_mode=connector_mode,
                )
                break
            except Exception as exc:
                last_error = str(exc)
                if attempts > max_retries:
                    break

        latency_ms = int((time.perf_counter() - start_ts) * 1000)
        latencies.append(latency_ms)
        if attempts > 1:
            retry_cases += 1

        if connector_result is None:
            failed_sources += 1
            total_failed += source_limit
            source_reports.append(
                {
                    "source_type": source_type,
                    "provider": getattr(connector, "provider", "unknown"),
                    "status": "failed",
                    "attempts": attempts,
                    "retry_used": attempts > 1,
                    "retry_success": False,
                    "limit_per_source": source_limit,
                    "time_window": merged_policy.get("time_window"),
                    "fetched_count": 0,
                    "ingest_success_count": 0,
                    "ingest_failed_count": 0,
                    "duplicate_count": 0,
                    "latency_ms": latency_ms,
                    "error": last_error or "connector fetch failed",
                }
            )
            continue

        if attempts > 1:
            retry_successes += 1

        docs = list(connector_result.documents or [])
        fetch_count = len(docs)
        total_fetched += fetch_count
        if max_items_per_run > 0:
            remaining_budget = max(0, remaining_budget - fetch_count)

        ingest_result = run_ingest_documents(source_type, docs)
        ingested_count = int(ingest_result.get("success_count") or 0) + int(ingest_result.get("duplicate_count") or 0)
        total_ingested += ingested_count
        total_failed += int(ingest_result.get("failed_count") or 0)
        success_sources += 1

        state.last_cursor = str(connector_result.next_cursor or state.last_cursor or "0")
        latest = connector_result.latest_published_at
        if latest:
            try:
                state.last_published_at = datetime.fromisoformat(latest)
            except ValueError:
                pass
        state.last_run_at = utc_now_naive()
        state.meta_json = {
            "provider": connector_result.provider,
            "last_run_id": run_id,
            "time_window": merged_policy.get("time_window"),
        }

        source_reports.append(
            {
                "source_type": source_type,
                "provider": connector_result.provider,
                "status": "success",
                "attempts": attempts,
                "retry_used": attempts > 1,
                "retry_success": attempts > 1,
                "limit_per_source": source_limit,
                "time_window": merged_policy.get("time_window"),
                "fetched_count": fetch_count,
                "ingest_success_count": int(ingest_result.get("success_count") or 0),
                "ingest_failed_count": int(ingest_result.get("failed_count") or 0),
                "duplicate_count": int(ingest_result.get("duplicate_count") or 0),
                "latency_ms": latency_ms,
                "last_cursor": state.last_cursor,
                "last_published_at": (
                    state.last_published_at.date().isoformat() if state.last_published_at else None
                ),
            }
        )

    status = "success" if failed_sources == 0 else ("partial" if success_sources > 0 else "failed")
    finished_at = utc_now_naive()
    report = {
        "run_id": run_id,
        "trigger_source": trigger_source,
        "status": status,
        "generated_at": utc_iso(),
        "policy": {
            "max_items_per_run": max_items_per_run,
            "selected_sources": selected_sources,
            "time_window": time_window or "",
            "connector_mode": connector_mode or "",
        },
        "stats": {
            "total_sources": len(selected_sources),
            "success_sources": success_sources,
            "failed_sources": failed_sources,
            "total_fetched": total_fetched,
            "total_ingested": total_ingested,
            "total_failed": total_failed,
            "retry_cases": retry_cases,
            "retry_successes": retry_successes,
            "latency_p95_ms": _p95(latencies),
        },
        "source_reports": source_reports,
    }

    row = ExternalIngestRun(
        run_id=run_id,
        trigger_source=trigger_source,
        status=status,
        total_sources=len(selected_sources),
        success_sources=success_sources,
        failed_sources=failed_sources,
        total_fetched=total_fetched,
        total_ingested=total_ingested,
        total_failed=total_failed,
        retry_cases=retry_cases,
        retry_successes=retry_successes,
        latency_p95_ms=_p95(latencies),
        started_at=started_at,
        finished_at=finished_at,
        report_json=report,
    )
    db.session.add(row)
    db.session.commit()
    return report


def list_external_ingest_runs(limit: int = 20) -> list[dict]:
    rows = (
        ExternalIngestRun.query.order_by(ExternalIngestRun.created_at.desc())
        .limit(max(1, min(limit, 500)))
        .all()
    )
    return [_serialize_run(row) for row in rows]


def get_external_ingest_summary(window_days: int = 30) -> dict:
    lower = utc_now_naive() - timedelta(days=max(1, int(window_days)))
    rows = ExternalIngestRun.query.filter(ExternalIngestRun.created_at >= lower).all()
    if not rows:
        return {
            "window_days": window_days,
            "runs_total": 0,
            "acquisition_success_rate": None,
            "latency_p95_ms": None,
            "volume_by_source": {},
            "retry_success_rate": None,
        }

    total_source_jobs = 0
    success_source_jobs = 0
    retry_cases = 0
    retry_successes = 0
    latencies = []
    volume_by_source: dict[str, int] = {}

    for row in rows:
        report = row.report_json or {}
        source_reports = report.get("source_reports") or []
        for item in source_reports:
            source_type = str(item.get("source_type") or "unknown")
            fetched = int(item.get("fetched_count") or 0)
            volume_by_source[source_type] = volume_by_source.get(source_type, 0) + fetched
            total_source_jobs += 1
            if str(item.get("status")) == "success":
                success_source_jobs += 1
            if bool(item.get("retry_used")):
                retry_cases += 1
                if bool(item.get("retry_success")):
                    retry_successes += 1
            latencies.append(int(item.get("latency_ms") or 0))

    return {
        "window_days": window_days,
        "runs_total": len(rows),
        "acquisition_success_rate": round(success_source_jobs / max(1, total_source_jobs), 4),
        "latency_p95_ms": _p95(latencies),
        "volume_by_source": volume_by_source,
        "retry_success_rate": round(retry_successes / retry_cases, 4) if retry_cases > 0 else None,
        "stats": {
            "total_source_jobs": total_source_jobs,
            "successful_source_jobs": success_source_jobs,
            "retry_cases": retry_cases,
            "retry_successes": retry_successes,
        },
    }
