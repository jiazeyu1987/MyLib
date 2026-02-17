from __future__ import annotations

import json
import threading
import time
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

from flask import g, request

from .trace import get_span_id, get_trace_id
from .time_utils import utc_iso, utc_now_naive


OBS_DIR = Path(__file__).resolve().parents[2] / "data" / "observability"
REQUEST_LOG_FILE = OBS_DIR / "request_logs.jsonl"
ALERT_LOG_FILE = OBS_DIR / "alerts.jsonl"
_WRITE_LOCK = threading.Lock()


def _utcnow_iso() -> str:
    return utc_iso()


def _append_jsonl(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(payload, ensure_ascii=False) + "\n"
    with _WRITE_LOCK:
        with path.open("a", encoding="utf-8") as fp:
            fp.write(line)


def init_request_observation() -> None:
    g.request_started_at = time.perf_counter()
    g.error_code = None
    g.retry_attempts = 1
    g.retry_success = None


def mark_retry_result(*, attempts: int, success: bool) -> None:
    current = int(getattr(g, "retry_attempts", 1) or 1)
    g.retry_attempts = max(current, max(1, int(attempts)))
    g.retry_success = bool(success)


def record_request_observation(status_code: int) -> None:
    if not request.path.startswith("/api/v1"):
        return
    started = float(getattr(g, "request_started_at", time.perf_counter()))
    latency_ms = max(0, int((time.perf_counter() - started) * 1000))
    payload = {
        "ts": _utcnow_iso(),
        "method": request.method,
        "path": request.path,
        "status_code": int(status_code),
        "success": int(status_code) < 500,
        "error_code": getattr(g, "error_code", None),
        "latency_ms": latency_ms,
        "trace_id": get_trace_id(),
        "span_id": get_span_id(),
        "retry_attempts": int(getattr(g, "retry_attempts", 1) or 1),
        "retry_success": getattr(g, "retry_success", None),
        "request_size_bytes": int(request.content_length or 0),
        "remote_addr": request.remote_addr or "unknown",
        "synthetic": False,
    }
    _append_jsonl(REQUEST_LOG_FILE, payload)


def emit_alert(*, category: str, severity: str, message: str, context: dict | None = None) -> dict:
    payload = {
        "alert_id": f"alt-{int(time.time() * 1000)}",
        "ts": _utcnow_iso(),
        "category": category,
        "severity": severity,
        "message": message,
        "context": context or {},
    }
    _append_jsonl(ALERT_LOG_FILE, payload)
    return payload


def _iter_jsonl(path: Path):
    if not path.exists():
        return
    with path.open("r", encoding="utf-8") as fp:
        for raw in fp:
            line = raw.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def _filter_by_days(items: list[dict], days: int) -> list[dict]:
    lower = utc_now_naive() - timedelta(days=max(1, int(days)))
    result = []
    for item in items:
        ts = str(item.get("ts") or "")
        if not ts:
            continue
        try:
            created_at = datetime.fromisoformat(ts.replace("Z", ""))
        except ValueError:
            continue
        if created_at >= lower:
            result.append(item)
    return result


def load_request_logs(window_days: int = 30, *, include_synthetic: bool = True) -> list[dict]:
    all_items = list(_iter_jsonl(REQUEST_LOG_FILE) or [])
    items = _filter_by_days(all_items, window_days)
    if include_synthetic:
        return items
    return [item for item in items if not bool(item.get("synthetic"))]


def load_alerts(window_days: int = 30, *, category: str | None = None, limit: int = 50) -> list[dict]:
    all_items = list(_iter_jsonl(ALERT_LOG_FILE) or [])
    items = _filter_by_days(all_items, window_days)
    if category:
        items = [item for item in items if str(item.get("category")) == category]
    items.sort(key=lambda item: str(item.get("ts", "")), reverse=True)
    return items[: max(1, min(limit, 500))]


def _p95(values: list[int]) -> int:
    if not values:
        return 0
    sorted_values = sorted(values)
    idx = max(0, int(len(sorted_values) * 0.95) - 1)
    return int(sorted_values[idx])


def get_performance_summary(window_days: int = 30, *, include_synthetic: bool = True) -> dict:
    logs = load_request_logs(window_days=window_days, include_synthetic=include_synthetic)
    query_lats = [int(item.get("latency_ms", 0)) for item in logs if str(item.get("path")).endswith("/query")]
    trend_lats = [int(item.get("latency_ms", 0)) for item in logs if "/trend" in str(item.get("path"))]
    proposal_lats = [int(item.get("latency_ms", 0)) for item in logs if str(item.get("path")).endswith("/proposals")]
    trend_batch_lats = [
        int(item.get("latency_ms", 0)) for item in logs if str(item.get("path")).endswith("/trend/weekly/run")
    ]
    overall_lats = [int(item.get("latency_ms", 0)) for item in logs]

    summary = {
        "window_days": window_days,
        "samples": len(overall_lats),
        "query_p95_ms": _p95(query_lats),
        "trend_p95_ms": _p95(trend_lats),
        "proposal_p95_ms": _p95(proposal_lats),
        "trend_batch_p95_ms": _p95(trend_batch_lats),
        "overall_p95_ms": _p95(overall_lats),
        "query_samples": len(query_lats),
        "trend_samples": len(trend_lats),
        "proposal_samples": len(proposal_lats),
        "trend_batch_samples": len(trend_batch_lats),
        "include_synthetic": include_synthetic,
    }
    if summary["query_samples"] > 0 and summary["query_p95_ms"] >= 5000:
        emit_alert(
            category="performance",
            severity="high",
            message="Query P95 exceeds 5000ms threshold",
            context=summary,
        )
    if summary["proposal_samples"] > 0 and summary["proposal_p95_ms"] >= 10 * 60 * 1000:
        emit_alert(
            category="performance",
            severity="high",
            message="Proposal generation P95 exceeds 10 minutes",
            context=summary,
        )
    if summary["trend_batch_samples"] > 0 and summary["trend_batch_p95_ms"] >= 30 * 60 * 1000:
        emit_alert(
            category="performance",
            severity="high",
            message="Trend batch P95 exceeds 30 minutes",
            context=summary,
        )
    return summary


def get_stability_summary(window_days: int = 30, *, include_synthetic: bool = True) -> dict:
    logs = load_request_logs(window_days=window_days, include_synthetic=include_synthetic)
    total = len(logs)
    synthetic_requests = sum(1 for item in logs if bool(item.get("synthetic")))
    real_requests = total - synthetic_requests
    if total == 0:
        return {
            "window_days": window_days,
            "requests_total": 0,
            "availability_rate": None,
            "retry_cases": 0,
            "retry_success_rate": None,
            "daily_availability": [],
            "synthetic_requests": synthetic_requests,
            "real_requests": 0,
            "synthetic_ratio": None,
            "include_synthetic": include_synthetic,
        }

    success_count = sum(1 for item in logs if bool(item.get("success")))
    availability_rate = round(success_count / total, 4)

    retry_cases = [item for item in logs if int(item.get("retry_attempts") or 1) > 1]
    retry_success_rate = (
        round(sum(1 for item in retry_cases if bool(item.get("retry_success"))) / len(retry_cases), 4)
        if retry_cases
        else None
    )

    per_day = defaultdict(lambda: {"total": 0, "success": 0})
    for item in logs:
        day = str(item.get("ts", ""))[:10]
        per_day[day]["total"] += 1
        if bool(item.get("success")):
            per_day[day]["success"] += 1
    daily = []
    for day, value in sorted(per_day.items()):
        total_req = max(1, int(value["total"]))
        daily.append(
            {
                "date": day,
                "total": int(value["total"]),
                "success": int(value["success"]),
                "availability_rate": round(int(value["success"]) / total_req, 4),
            }
        )

    summary = {
        "window_days": window_days,
        "requests_total": total,
        "availability_rate": availability_rate,
        "retry_cases": len(retry_cases),
        "retry_success_rate": retry_success_rate,
        "daily_availability": daily,
        "synthetic_requests": synthetic_requests,
        "real_requests": real_requests,
        "synthetic_ratio": round(synthetic_requests / max(1, total), 4),
        "include_synthetic": include_synthetic,
    }
    if availability_rate < 0.99:
        emit_alert(
            category="stability",
            severity="high",
            message="Availability below 99.0%",
            context={"availability_rate": availability_rate, "window_days": window_days},
        )
    return summary


def get_monthly_stability_report(
    *,
    window_days: int = 30,
    consecutive_failure_threshold: int = 3,
    include_synthetic: bool = True,
) -> dict:
    raw_logs = load_request_logs(window_days=window_days, include_synthetic=True)
    synthetic_requests = sum(1 for item in raw_logs if bool(item.get("synthetic")))
    real_requests = len(raw_logs) - synthetic_requests
    synthetic_ratio = round(synthetic_requests / max(1, len(raw_logs)), 4) if raw_logs else None
    logs = raw_logs if include_synthetic else [item for item in raw_logs if not bool(item.get("synthetic"))]
    logs = sorted(logs, key=lambda x: str(x.get("ts", "")))

    longest_streak = 0
    current_streak = 0
    incidents = []
    for item in logs:
        failed = int(item.get("status_code", 200)) >= 500
        if failed:
            current_streak += 1
            longest_streak = max(longest_streak, current_streak)
            if current_streak == consecutive_failure_threshold:
                incidents.append(
                    {
                        "ts": item.get("ts"),
                        "path": item.get("path"),
                        "status_code": item.get("status_code"),
                        "message": "consecutive failure threshold reached",
                    }
                )
        else:
            current_streak = 0

    summary = get_stability_summary(window_days=window_days, include_synthetic=include_synthetic)
    report = {
        "window_days": window_days,
        "summary": summary,
        "consecutive_failure_threshold": consecutive_failure_threshold,
        "longest_failure_streak": longest_streak,
        "manual_takeover_required": longest_streak >= consecutive_failure_threshold,
        "incidents": incidents,
        "data_source": "mixed" if include_synthetic else "real_only",
        "synthetic_requests": synthetic_requests if include_synthetic else 0,
        "real_requests": real_requests if include_synthetic else len(logs),
        "synthetic_ratio": synthetic_ratio if include_synthetic else 0.0,
        "evidence_status": "real_observed" if (synthetic_ratio or 0.0) == 0.0 else "mixed_with_synthetic",
    }
    if report["manual_takeover_required"]:
        emit_alert(
            category="stability",
            severity="high",
            message="Consecutive failures require manual takeover",
            context=report,
        )
    return report


def get_observability_summary(window_days: int = 30) -> dict:
    logs = load_request_logs(window_days=window_days)
    total = len(logs)
    if total == 0:
        return {
            "window_days": window_days,
            "requests_total": 0,
            "trace_coverage": None,
            "span_coverage": None,
            "error_code_coverage": None,
            "error_code_distribution": {},
        }

    with_trace = sum(1 for item in logs if str(item.get("trace_id") or "").strip())
    with_span = sum(1 for item in logs if str(item.get("span_id") or "").strip())
    failed = [item for item in logs if int(item.get("status_code", 200)) >= 400]
    with_error_code = sum(1 for item in failed if str(item.get("error_code") or "").strip())
    error_dist = defaultdict(int)
    for item in failed:
        code = str(item.get("error_code") or "unknown")
        error_dist[code] += 1

    summary = {
        "window_days": window_days,
        "requests_total": total,
        "trace_coverage": round(with_trace / total, 4),
        "span_coverage": round(with_span / total, 4),
        "error_code_coverage": round(with_error_code / len(failed), 4) if failed else 1.0,
        "error_code_distribution": dict(error_dist),
    }
    if summary["trace_coverage"] < 1.0 or summary["span_coverage"] < 1.0:
        emit_alert(
            category="observability",
            severity="medium",
            message="Trace/span coverage below 100%",
            context=summary,
        )
    return summary
