from __future__ import annotations

import json
import re
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

from ..extensions import db
from ..models import SourceDocument, TrendWeeklySnapshot
from .external_ingest_service import get_external_ingest_summary
from .notification_service import send_notification
from .time_utils import utc_now_naive


def _normalize_topic(topic: str | None) -> str:
    cleaned = (topic or "").strip()
    return cleaned or "all"


def _normalize_time_window(time_window: str | None) -> str:
    raw = (time_window or "12m").strip().lower()
    if raw.endswith("m") and raw[:-1].isdigit():
        months = max(1, min(36, int(raw[:-1])))
        return f"{months}m"
    return "12m"


def _months_in_window(time_window: str) -> int:
    return int(time_window[:-1]) if time_window.endswith("m") else 12


def _topic_slug(topic: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", topic).strip("_")
    return slug or "all"


def _snapshot_dir() -> Path:
    path = Path(__file__).resolve().parents[2] / "data" / "trend_snapshots"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _parse_iso_datetime(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(str(raw).replace("Z", ""))
    except ValueError:
        return None


def build_trend_payload(topic: str | None, time_window: str | None, *, force_change_alert: bool = False) -> dict:
    normalized_topic = _normalize_topic(topic)
    normalized_window = _normalize_time_window(time_window)
    months = _months_in_window(normalized_window)
    lower_bound = utc_now_naive() - timedelta(days=30 * months)

    docs = (
        SourceDocument.query.filter(SourceDocument.captured_at >= lower_bound)
        .order_by(SourceDocument.captured_at.asc())
        .all()
    )

    bucket = defaultdict(int)
    key_events = []
    for doc in docs:
        text = f"{doc.title} {doc.summary or ''}".lower()
        if normalized_topic != "all" and normalized_topic.lower() not in text:
            continue
        key = doc.captured_at.strftime("%Y-%m")
        bucket[key] += 1
        key_events.append(
            {
                "date": doc.captured_at.date().isoformat(),
                "title": doc.title,
                "source_ref": doc.source_id,
            }
        )

    trend_series = [{"month": month, "count": count} for month, count in sorted(bucket.items())]

    change_alerts = []
    if len(trend_series) >= 2:
        last = trend_series[-1]["count"]
        prev = trend_series[-2]["count"]
        if prev > 0 and last >= prev * 1.5:
            change_alerts.append(
                {
                    "level": "high",
                    "message": f"Topic '{normalized_topic}' increased sharply from {prev} to {last}.",
                }
            )
    if force_change_alert and not change_alerts:
        change_alerts.append(
            {
                "level": "high",
                "message": f"Injected change event for topic '{normalized_topic}'",
            }
        )

    now = utc_now_naive()
    week_count = sum(
        1
        for doc in docs
        if (now - doc.captured_at).days <= 7
        and (
            normalized_topic == "all"
            or normalized_topic.lower() in f"{doc.title} {doc.summary or ''}".lower()
        )
    )

    weekly_summary = {
        "topic": normalized_topic,
        "window": "7d",
        "new_items": week_count,
        "generated_at": now.isoformat() + "Z",
    }

    return {
        "topic": normalized_topic,
        "time_window": normalized_window,
        "trend_series": trend_series,
        "key_events": key_events[-20:],
        "change_alerts": change_alerts,
        "weekly_summary": weekly_summary,
    }


def _persist_snapshot_file(run_id: str, topic: str, payload: dict) -> str:
    file_path = _snapshot_dir() / f"{run_id}-{_topic_slug(topic)}.json"
    file_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return str(file_path)


def persist_trend_snapshot(
    *,
    run_id: str,
    topic: str,
    time_window: str,
    payload: dict,
    source: str,
    status: str = "success",
    fallback_used: bool = False,
    fallback_reason: str | None = None,
) -> TrendWeeklySnapshot:
    file_path = _persist_snapshot_file(run_id, topic, payload)
    record = TrendWeeklySnapshot(
        run_id=run_id,
        topic=topic,
        time_window=time_window,
        status=status,
        fallback_used=fallback_used,
        fallback_reason=fallback_reason,
        source=source,
        snapshot_json={**payload, "snapshot_file": file_path},
    )
    db.session.add(record)
    db.session.commit()
    return record


def get_latest_success_snapshot(topic: str, time_window: str) -> TrendWeeklySnapshot | None:
    return (
        TrendWeeklySnapshot.query.filter_by(topic=topic, time_window=time_window, status="success")
        .order_by(TrendWeeklySnapshot.created_at.desc())
        .first()
    )


def _serialize_snapshot(record: TrendWeeklySnapshot) -> dict:
    return {
        "run_id": record.run_id,
        "topic": record.topic,
        "time_window": record.time_window,
        "status": record.status,
        "fallback_used": bool(record.fallback_used),
        "fallback_reason": record.fallback_reason,
        "source": record.source,
        "created_at": record.created_at.isoformat() + "Z" if record.created_at else None,
        "snapshot": record.snapshot_json or {},
    }


def get_trend_dashboard(
    *,
    topic: str | None,
    time_window: str | None,
    source: str = "api",
    allow_fallback: bool = True,
    simulate_failure: bool = False,
    run_id: str | None = None,
    force_change_alert: bool = False,
) -> dict:
    normalized_topic = _normalize_topic(topic)
    normalized_window = _normalize_time_window(time_window)
    current_run_id = run_id or f"trend-{uuid4().hex[:10]}"

    try:
        if simulate_failure:
            raise RuntimeError("simulated trend data refresh failure")
        payload = build_trend_payload(
            normalized_topic,
            normalized_window,
            force_change_alert=force_change_alert,
        )
        record = persist_trend_snapshot(
            run_id=current_run_id,
            topic=normalized_topic,
            time_window=normalized_window,
            payload=payload,
            source=source,
            status="success",
            fallback_used=False,
        )
        return {
            **payload,
            "snapshot_mode": "live",
            "snapshot_generated_at": record.created_at.isoformat() + "Z" if record.created_at else None,
            "snapshot_run_id": current_run_id,
            "fallback_reason": None,
        }
    except Exception as exc:
        if not allow_fallback:
            raise
        latest = get_latest_success_snapshot(normalized_topic, normalized_window)
        if not latest:
            raise
        fallback_payload = dict(latest.snapshot_json or {})
        if "snapshot_file" in fallback_payload:
            fallback_payload.pop("snapshot_file", None)
        persist_trend_snapshot(
            run_id=current_run_id,
            topic=normalized_topic,
            time_window=normalized_window,
            payload=fallback_payload,
            source=source,
            status="fallback",
            fallback_used=True,
            fallback_reason=str(exc),
        )
        return {
            **fallback_payload,
            "snapshot_mode": "fallback",
            "snapshot_generated_at": latest.created_at.isoformat() + "Z" if latest.created_at else None,
            "snapshot_run_id": latest.run_id,
            "fallback_reason": str(exc),
        }


def run_weekly_trend_job(
    *,
    topics: list[str],
    time_window: str = "12m",
    source: str = "scheduler",
    allow_fallback: bool = True,
    simulate_failure_topics: list[str] | None = None,
    simulate_change_topics: list[str] | None = None,
    event_occurred_at: str | None = None,
) -> dict:
    normalized_window = _normalize_time_window(time_window)
    normalized_topics = sorted({_normalize_topic(item) for item in topics if (item or "").strip()})
    if not normalized_topics:
        normalized_topics = ["all"]
    failure_set = {item.strip() for item in (simulate_failure_topics or []) if item and item.strip()}
    change_set = {item.strip() for item in (simulate_change_topics or []) if item and item.strip()}
    run_id = f"trend-weekly-{uuid4().hex[:10]}"
    event_time = _parse_iso_datetime(event_occurred_at) or utc_now_naive()

    items = []
    for topic in normalized_topics:
        try:
            payload = get_trend_dashboard(
                topic=topic,
                time_window=normalized_window,
                source=source,
                allow_fallback=allow_fallback,
                simulate_failure=(topic in failure_set),
                run_id=run_id,
                force_change_alert=(topic in change_set),
            )
            items.append({"topic": topic, "result": payload})
        except Exception as exc:
            failure_payload = {
                "topic": topic,
                "time_window": normalized_window,
                "trend_series": [],
                "key_events": [],
                "change_alerts": [],
                "weekly_summary": {},
            }
            persist_trend_snapshot(
                run_id=run_id,
                topic=topic,
                time_window=normalized_window,
                payload=failure_payload,
                source=source,
                status="failed",
                fallback_used=False,
                fallback_reason=str(exc),
            )
            items.append(
                {
                    "topic": topic,
                    "result": {
                        **failure_payload,
                        "snapshot_mode": "failed",
                        "snapshot_generated_at": None,
                        "snapshot_run_id": run_id,
                        "fallback_reason": str(exc),
                    },
                }
            )

    success_count = sum(1 for item in items if item["result"].get("snapshot_mode") == "live")
    fallback_count = sum(1 for item in items if item["result"].get("snapshot_mode") == "fallback")
    fail_count = sum(1 for item in items if item["result"].get("snapshot_mode") == "failed")
    status = "success" if fail_count == 0 else "partial"

    alerts_total = 0
    alerts_within_24h = 0
    alerts_overdue = 0

    # Push weekly trend alerts to notification channels (file outbox/webhook).
    for item in items:
        topic = str(item.get("topic") or "all")
        result = item.get("result") or {}
        mode = str(result.get("snapshot_mode") or "")
        alerts = list(result.get("change_alerts") or [])
        if mode == "failed":
            send_notification(
                event_type="trend_weekly_failed",
                title=f"Trend weekly failed: {topic}",
                severity="high",
                payload={
                    "run_id": run_id,
                    "topic": topic,
                    "time_window": normalized_window,
                    "fallback_reason": result.get("fallback_reason"),
                },
            )
            continue
        for alert in alerts:
            delay_hours = max(0.0, round((utc_now_naive() - event_time).total_seconds() / 3600.0, 3))
            within_24h = delay_hours <= 24.0
            alerts_total += 1
            if within_24h:
                alerts_within_24h += 1
            else:
                alerts_overdue += 1
            send_notification(
                event_type="trend_change_alert",
                title=f"Trend change alert: {topic}",
                severity=str(alert.get("level") or "medium"),
                payload={
                    "run_id": run_id,
                    "topic": topic,
                    "time_window": normalized_window,
                    "message": alert.get("message"),
                    "snapshot_mode": mode,
                    "event_occurred_at": event_time.isoformat() + "Z",
                    "delay_hours": delay_hours,
                    "within_24h": within_24h,
                },
            )

    return {
        "run_id": run_id,
        "status": status,
        "time_window": normalized_window,
        "topics": normalized_topics,
        "stats": {
            "total": len(items),
            "success": success_count,
            "fallback": fallback_count,
            "fail": fail_count,
        },
        "alert_sla": {
            "event_occurred_at": event_time.isoformat() + "Z",
            "alerts_total": alerts_total,
            "alerts_within_24h": alerts_within_24h,
            "alerts_overdue": alerts_overdue,
            "within_24h_rate": round(alerts_within_24h / max(1, alerts_total), 4) if alerts_total else 1.0,
        },
        "external_ingest_metrics": get_external_ingest_summary(window_days=7),
        "items": items,
    }


def list_weekly_trend_snapshots(*, topic: str | None = None, limit: int = 20) -> list[dict]:
    query = TrendWeeklySnapshot.query
    normalized_topic = _normalize_topic(topic) if topic else ""
    if normalized_topic:
        query = query.filter_by(topic=normalized_topic)
    records = query.order_by(TrendWeeklySnapshot.created_at.desc()).limit(max(1, min(limit, 200))).all()
    return [_serialize_snapshot(item) for item in records]
