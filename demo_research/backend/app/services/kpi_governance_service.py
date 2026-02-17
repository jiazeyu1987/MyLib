from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta
from typing import Any
from uuid import uuid4

from ..extensions import db
from ..models import AcceptanceReport, BaselineSnapshot, FeedbackRecord, GoNoGoReport, KpiMeasurement, Proposal


KPI_TARGETS = {
    "K1": {"op": "<=", "target": 6.0, "desc": "立项调研周期(工作日)"},
    "K2": {"op": "<=", "target": 2.0, "desc": "建议书准备时长(工作日)"},
    "K3": {"op": ">=", "target": 0.65, "desc": "一次通过率"},
    "K4": {"op": "<=", "target": 0.24, "desc": "3个月方向变更率"},
    "K5": {"op": ">=", "target": 0.95, "desc": "证据覆盖率"},
    "K6": {"op": ">=", "target": 8.2, "desc": "专家盲评均分"},
    "K7": {"op": ">=", "target": 0.60, "desc": "建议采纳率"},
}

KPI_SAMPLE_MIN = {
    "K1": 10,
    "K2": 10,
    "K3": 20,
    "K4": 10,
    "K5": 100,
    "K6": 15,
    "K7": 10,
}

EPHEMERAL_SOURCES = {"pytest", "manual"}
PROXY_SOURCES = {"acceptance_report_proxy", "proposal_feedback_cycle", "proposal_records"}
REAL_SYSTEM_SOURCES = {"task_system", "review_system", "project_system"}


def _safe_float(raw: Any) -> float | None:
    try:
        if raw is None:
            return None
        return float(raw)
    except (TypeError, ValueError):
        return None


def _safe_int(raw: Any, default: int = 0) -> int:
    try:
        return int(raw)
    except (TypeError, ValueError):
        return default


def _parse_datetime(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(str(raw).replace("Z", ""))
    except ValueError:
        return None


def _serialize_kpi(row: KpiMeasurement) -> dict:
    return {
        "kpi_id": row.kpi_id,
        "value": float(row.value),
        "sample_size": int(row.sample_size),
        "unit": row.unit,
        "source": row.source,
        "notes": row.notes,
        "window_start": row.window_start.isoformat() + "Z" if row.window_start else None,
        "window_end": row.window_end.isoformat() + "Z" if row.window_end else None,
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
    }


def _match_target(kpi_id: str, value: float | None) -> bool | None:
    if value is None:
        return None
    target = KPI_TARGETS.get(kpi_id)
    if not target:
        return None
    op = target["op"]
    threshold = float(target["target"])
    if op == ">=":
        return value >= threshold
    return value <= threshold


def _hash_snapshot(metrics: dict) -> str:
    raw = json.dumps(metrics, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def record_kpi_measurement(payload: dict) -> dict:
    kpi_id = str(payload.get("kpi_id") or "").strip().upper()
    if kpi_id not in KPI_TARGETS:
        raise ValueError("kpi_id must be one of K1~K7")

    value = _safe_float(payload.get("value"))
    if value is None:
        raise ValueError("value is required")

    row = KpiMeasurement(
        kpi_id=kpi_id,
        value=value,
        sample_size=max(0, _safe_int(payload.get("sample_size"), 0)),
        unit=str(payload.get("unit") or ""),
        window_start=_parse_datetime(payload.get("window_start")),
        window_end=_parse_datetime(payload.get("window_end")),
        source=str(payload.get("source") or "manual"),
        notes=str(payload.get("notes") or ""),
        meta_json=payload.get("meta_json") or {},
    )
    db.session.add(row)
    db.session.commit()
    return _serialize_kpi(row)


def import_kpi_measurements(payload: dict) -> dict:
    source = str(payload.get("source") or "").strip().lower()
    items = payload.get("items")
    if not source:
        raise ValueError("source is required")
    if source not in REAL_SYSTEM_SOURCES:
        raise ValueError("source must be one of task_system/review_system/project_system")
    if not isinstance(items, list) or not items:
        raise ValueError("items must be a non-empty list")

    imported = []
    failures = []
    for idx, raw in enumerate(items):
        if not isinstance(raw, dict):
            failures.append({"index": idx, "error": "item must be object"})
            continue
        kpi_payload = dict(raw)
        kpi_payload["source"] = source
        try:
            row = record_kpi_measurement(kpi_payload)
            imported.append(row)
        except Exception as exc:
            failures.append({"index": idx, "error": str(exc)})
    return {
        "source": source,
        "total": len(items),
        "imported": len(imported),
        "failed": len(failures),
        "items": imported,
        "errors": failures,
    }


def _latest_measurements(window_days: int = 90) -> dict[str, dict]:
    lower = datetime.now() - timedelta(days=max(1, int(window_days)))
    rows = (
        KpiMeasurement.query.filter(KpiMeasurement.created_at >= lower)
        .order_by(KpiMeasurement.created_at.desc())
        .all()
    )
    preferred: dict[str, dict] = {}
    fallback: dict[str, dict] = {}
    proxy: dict[str, dict] = {}
    for row in rows:
        item = _serialize_kpi(row)
        source = str(row.source or "").strip().lower()
        if source in EPHEMERAL_SOURCES:
            if row.kpi_id not in fallback:
                fallback[row.kpi_id] = item
            continue
        if source in PROXY_SOURCES:
            if row.kpi_id not in proxy:
                proxy[row.kpi_id] = item
            continue
        if row.kpi_id not in preferred:
            preferred[row.kpi_id] = item
    result = dict(fallback)
    result.update(proxy)
    result.update(preferred)
    return result


def _derived_k5_from_acceptance() -> dict | None:
    latest = AcceptanceReport.query.order_by(AcceptanceReport.created_at.desc()).first()
    if not latest:
        return None
    report = latest.report_json or {}
    coverage = (
        (report.get("report") or {})
        .get("summary", {})
        .get("citation_coverage_avg")
    )
    val = _safe_float(coverage)
    if val is None:
        return None
    return {
        "kpi_id": "K5",
        "value": val,
        "sample_size": int(
            ((report.get("report") or {}).get("summary", {}) or {}).get("citation_sample_count")
            or ((report.get("report") or {}).get("summary", {}) or {}).get("queries_total")
            or 0
        ),
        "source": "acceptance_report",
        "notes": f"derived from acceptance_report={latest.report_id}",
    }


def _derived_k7_from_feedback(window_days: int = 90) -> dict | None:
    lower = datetime.now() - timedelta(days=max(1, int(window_days)))
    rows = FeedbackRecord.query.filter(FeedbackRecord.created_at >= lower).all()
    if not rows:
        return None
    adopted = sum(1 for row in rows if bool(row.adopted))
    total = len(rows)
    return {
        "kpi_id": "K7",
        "value": round(adopted / max(1, total), 4),
        "sample_size": total,
        "source": "feedback_records",
        "notes": f"window_days={window_days}",
    }


def _derived_k2_from_proposals(window_days: int = 90) -> dict | None:
    lower = datetime.now() - timedelta(days=max(1, int(window_days)))
    rows = Proposal.query.filter(Proposal.created_at >= lower).all()
    if not rows:
        return None
    # MVP proxy: created_at -> updated_at as proposal prep span.
    durations = []
    for row in rows:
        if row.created_at and row.updated_at:
            durations.append((row.updated_at - row.created_at).total_seconds() / 86400.0)
    if not durations:
        return None
    return {
        "kpi_id": "K2",
        "value": round(sum(durations) / len(durations), 4),
        "sample_size": len(durations),
        "source": "proposal_records",
        "notes": "proxy from proposal lifecycle span",
    }


def _feedback_rows(window_days: int = 90) -> list[FeedbackRecord]:
    lower = datetime.now() - timedelta(days=max(1, int(window_days)))
    return FeedbackRecord.query.filter(FeedbackRecord.created_at >= lower).all()


def _derived_k1_from_feedback_cycle(window_days: int = 90) -> dict | None:
    rows = _feedback_rows(window_days)
    if not rows:
        return None
    proposal_map = {row.id: row for row in Proposal.query.all()}
    durations = []
    for feedback in rows:
        proposal = proposal_map.get(int(feedback.proposal_id))
        if not proposal or not proposal.created_at or not feedback.created_at:
            continue
        durations.append((feedback.created_at - proposal.created_at).total_seconds() / 86400.0)
    if not durations:
        return None
    return {
        "kpi_id": "K1",
        "value": round(sum(durations) / len(durations), 4),
        "sample_size": len(durations),
        "source": "proposal_feedback_cycle",
        "notes": "proxy from proposal creation to first feedback",
    }


def _derived_k3_from_feedback(window_days: int = 90) -> dict | None:
    rows = _feedback_rows(window_days)
    if not rows:
        return None
    approved = sum(1 for row in rows if bool(row.adopted))
    total = len(rows)
    return {
        "kpi_id": "K3",
        "value": round(approved / max(1, total), 4),
        "sample_size": total,
        "source": "feedback_records",
        "notes": f"window_days={window_days}",
    }


def _derived_k4_from_feedback(window_days: int = 90) -> dict | None:
    rows = _feedback_rows(window_days)
    if not rows:
        return None
    change_tokens = {"pivot", "changed", "change", "rework", "方向调整", "转向"}
    changed = 0
    for row in rows:
        stage = str(row.stage_result or "").strip().lower()
        if any(token in stage for token in change_tokens):
            changed += 1
    total = len(rows)
    return {
        "kpi_id": "K4",
        "value": round(changed / max(1, total), 4),
        "sample_size": total,
        "source": "feedback_records",
        "notes": "proxy from feedback stage_result direction-change tokens",
    }


def _derived_k6_from_feedback(window_days: int = 90) -> dict | None:
    rows = _feedback_rows(window_days)
    if not rows:
        return None
    scores = []
    for row in rows:
        snapshot = row.metric_snapshot or {}
        score = _safe_float(snapshot.get("expert_score"))
        if score is not None:
            scores.append(score)
    if not scores:
        return None
    return {
        "kpi_id": "K6",
        "value": round(sum(scores) / len(scores), 4),
        "sample_size": len(scores),
        "source": "feedback_records",
        "notes": "expert_score from feedback metric_snapshot",
    }


def get_current_kpi_summary(window_days: int = 90) -> dict:
    latest = _latest_measurements(window_days=window_days)

    # Fill derived metrics when manual measurements are missing.
    for derived in (
        _derived_k1_from_feedback_cycle(window_days),
        _derived_k2_from_proposals(window_days),
        _derived_k3_from_feedback(window_days),
        _derived_k4_from_feedback(window_days),
        _derived_k5_from_acceptance(),
        _derived_k6_from_feedback(window_days),
        _derived_k7_from_feedback(window_days),
    ):
        if not derived:
            continue
        existing = latest.get(derived["kpi_id"])
        existing_source = str((existing or {}).get("source") or "").strip().lower()
        if existing is None or existing_source in EPHEMERAL_SOURCES:
            latest[derived["kpi_id"]] = {
                "kpi_id": derived["kpi_id"],
                "value": float(derived["value"]),
                "sample_size": int(derived["sample_size"]),
                "unit": "",
                "source": derived["source"],
                "notes": derived["notes"],
                "window_start": None,
                "window_end": None,
                "created_at": datetime.now().isoformat() + "Z",
            }

    items = []
    for kpi_id in sorted(KPI_TARGETS.keys()):
        item = latest.get(kpi_id) or {
            "kpi_id": kpi_id,
            "value": None,
            "sample_size": 0,
            "unit": "",
            "source": "missing",
            "notes": "",
            "window_start": None,
            "window_end": None,
            "created_at": None,
        }
        value = _safe_float(item.get("value"))
        target_met = _match_target(kpi_id, value)
        sample_ok = int(item.get("sample_size") or 0) >= KPI_SAMPLE_MIN[kpi_id]
        items.append(
            {
                **item,
                "target": KPI_TARGETS[kpi_id]["target"],
                "operator": KPI_TARGETS[kpi_id]["op"],
                "target_met": target_met,
                "sample_min": KPI_SAMPLE_MIN[kpi_id],
                "sample_ok": sample_ok,
            }
        )
    return {
        "window_days": window_days,
        "items": items,
        "count": len(items),
    }


def get_kpi_source_coverage(window_days: int = 90) -> dict:
    summary = get_current_kpi_summary(window_days=window_days)
    items = list(summary.get("items") or [])
    if not items:
        return {
            "window_days": window_days,
            "kpi_count": 0,
            "real_source_count": 0,
            "proxy_source_count": 0,
            "missing_source_count": 0,
            "real_source_ratio": 0.0,
            "proxy_source_ratio": 0.0,
            "by_source": {},
            "items": [],
        }

    by_source: dict[str, int] = {}
    real_count = 0
    proxy_count = 0
    missing_count = 0
    normalized_items = []
    for item in items:
        source = str(item.get("source") or "missing").strip().lower() or "missing"
        by_source[source] = by_source.get(source, 0) + 1
        if source in REAL_SYSTEM_SOURCES:
            source_group = "real_system"
            real_count += 1
        elif source in PROXY_SOURCES or source in EPHEMERAL_SOURCES:
            source_group = "proxy_or_ephemeral"
            proxy_count += 1
        elif source == "missing":
            source_group = "missing"
            missing_count += 1
        else:
            source_group = "other"
        normalized_items.append(
            {
                "kpi_id": item.get("kpi_id"),
                "source": source,
                "source_group": source_group,
                "value": item.get("value"),
                "sample_size": item.get("sample_size"),
            }
        )

    total = len(items)
    return {
        "window_days": window_days,
        "kpi_count": total,
        "real_source_count": real_count,
        "proxy_source_count": proxy_count,
        "missing_source_count": missing_count,
        "real_source_ratio": round(real_count / max(1, total), 4),
        "proxy_source_ratio": round(proxy_count / max(1, total), 4),
        "by_source": by_source,
        "items": normalized_items,
    }


def freeze_baseline_snapshot(payload: dict) -> dict:
    summary = get_current_kpi_summary(window_days=max(1, _safe_int(payload.get("window_days"), 90)))
    explicit = payload.get("metrics")
    if isinstance(explicit, dict) and explicit:
        metrics = explicit
    else:
        metrics = {
            item["kpi_id"]: {
                "value": item.get("value"),
                "sample_size": item.get("sample_size"),
                "source": item.get("source"),
            }
            for item in summary["items"]
        }

    snapshot_id = str(payload.get("snapshot_id") or f"baseline-{uuid4().hex[:10]}")
    approved_by = payload.get("approved_by") or []
    checksum = _hash_snapshot(metrics)
    row = BaselineSnapshot.query.filter_by(snapshot_id=snapshot_id).first()
    if not row:
        row = BaselineSnapshot(snapshot_id=snapshot_id)
        db.session.add(row)
    row.name = str(payload.get("name") or "mvp-baseline")
    row.freeze_date = _parse_datetime(payload.get("freeze_date")) or datetime.now()
    row.window_start = _parse_datetime(payload.get("window_start"))
    row.window_end = _parse_datetime(payload.get("window_end"))
    row.metrics_json = metrics
    row.formula_json = {"targets": KPI_TARGETS, "sample_mins": KPI_SAMPLE_MIN}
    row.approved_by = approved_by if isinstance(approved_by, list) else []
    row.status = str(payload.get("status") or "frozen")
    row.checksum = checksum
    db.session.commit()
    return {
        "snapshot_id": row.snapshot_id,
        "name": row.name,
        "status": row.status,
        "freeze_date": row.freeze_date.isoformat() + "Z" if row.freeze_date else None,
        "window_start": row.window_start.isoformat() + "Z" if row.window_start else None,
        "window_end": row.window_end.isoformat() + "Z" if row.window_end else None,
        "metrics": row.metrics_json,
        "approved_by": row.approved_by,
        "checksum": row.checksum,
    }


def get_latest_baseline_snapshot() -> dict | None:
    row = BaselineSnapshot.query.order_by(BaselineSnapshot.created_at.desc()).first()
    if not row:
        return None
    return {
        "snapshot_id": row.snapshot_id,
        "name": row.name,
        "status": row.status,
        "freeze_date": row.freeze_date.isoformat() + "Z" if row.freeze_date else None,
        "window_start": row.window_start.isoformat() + "Z" if row.window_start else None,
        "window_end": row.window_end.isoformat() + "Z" if row.window_end else None,
        "metrics": row.metrics_json,
        "approved_by": row.approved_by,
        "checksum": row.checksum,
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
    }


def evaluate_go_no_go(payload: dict) -> dict:
    report_id = str(payload.get("report_id") or f"gonogo-{uuid4().hex[:10]}")
    kpi_summary = get_current_kpi_summary(window_days=max(1, _safe_int(payload.get("window_days"), 90)))

    signoff = payload.get("signoff") or {}
    signoff_result = {
        "business_owner": bool(signoff.get("business_owner")),
        "rnd_owner": bool(signoff.get("rnd_owner")),
        "process_owner": bool(signoff.get("process_owner")),
    }
    signoff_ok = all(signoff_result.values())

    latest_acceptance = AcceptanceReport.query.order_by(AcceptanceReport.created_at.desc()).first()
    hard_gate_ok = bool(payload.get("hard_gate_ok", True))
    if latest_acceptance:
        hard_gate_ok = hard_gate_ok and (latest_acceptance.overall_status != "fail")

    kpi_result_map = {item["kpi_id"]: item for item in kpi_summary["items"]}
    k1_to_k6_met = 0
    for kpi_id in ["K1", "K2", "K3", "K4", "K5", "K6"]:
        item = kpi_result_map[kpi_id]
        if bool(item.get("target_met")) and bool(item.get("sample_ok")):
            k1_to_k6_met += 1
    k5_met = bool(kpi_result_map["K5"].get("target_met")) and bool(kpi_result_map["K5"].get("sample_ok"))
    k6_met = bool(kpi_result_map["K6"].get("target_met")) and bool(kpi_result_map["K6"].get("sample_ok"))
    current_k7_value = _safe_float(kpi_result_map.get("K7", {}).get("value"))

    previous_reports = (
        GoNoGoReport.query.filter(GoNoGoReport.report_id != report_id)
        .order_by(GoNoGoReport.created_at.desc())
        .limit(1)
        .all()
    )
    previous_k1_to_k6 = []
    previous_k7_values = []
    for row in previous_reports:
        stats = row.stats_json or {}
        prev_count = _safe_int(stats.get("k1_to_k6_met_count"), -1)
        if prev_count >= 0:
            previous_k1_to_k6.append(prev_count)
        items = ((row.kpi_results or {}).get("items") or [])
        for item in items:
            if str(item.get("kpi_id") or "") == "K7":
                val = _safe_float(item.get("value"))
                if val is not None:
                    previous_k7_values.append(val)
                break

    k1_to_k6_series = [k1_to_k6_met] + previous_k1_to_k6
    k7_series = ([current_k7_value] if current_k7_value is not None else []) + previous_k7_values

    rule_5_consecutive_k1_to_k6_low = (
        len(k1_to_k6_series) >= 2 and all(int(v) <= 2 for v in k1_to_k6_series[:2])
    )
    rule_6_consecutive_k7_low = (
        len(k7_series) >= 2 and all(float(v) < 0.4 for v in k7_series[:2])
    )

    rules = {
        "rule_1_hard_gate_ok": hard_gate_ok,
        "rule_2_k1_to_k6_met_ge_4": k1_to_k6_met >= 4,
        "rule_3_k5_or_k6_met": k5_met or k6_met,
        "rule_4_all_signoff": signoff_ok,
        "rule_5_no_consecutive_k1_to_k6_low": not rule_5_consecutive_k1_to_k6_low,
        "rule_6_no_consecutive_k7_low": not rule_6_consecutive_k7_low,
    }

    status = "go" if all(rules.values()) else "no-go"
    report_payload = {
        "report_id": report_id,
        "status": status,
        "generated_at": datetime.now().isoformat() + "Z",
        "rules": rules,
        "kpi_summary": kpi_summary,
        "stats": {
            "k1_to_k6_met_count": k1_to_k6_met,
            "k5_met": k5_met,
            "k6_met": k6_met,
            "k1_to_k6_series_last2": k1_to_k6_series[:2],
            "k7_series_last2": k7_series[:2],
            "consecutive_low_signals": {
                "k1_to_k6_low": rule_5_consecutive_k1_to_k6_low,
                "k7_low": rule_6_consecutive_k7_low,
            },
        },
        "signoff": signoff_result,
        "acceptance_ref": latest_acceptance.report_id if latest_acceptance else None,
    }

    row = GoNoGoReport.query.filter_by(report_id=report_id).first()
    if not row:
        row = GoNoGoReport(report_id=report_id)
        db.session.add(row)
    row.status = status
    row.rule_results = rules
    row.kpi_results = kpi_summary
    row.signoff_json = signoff_result
    row.stats_json = report_payload["stats"]
    row.report_json = report_payload
    db.session.commit()
    return report_payload


def list_go_no_go_history(limit: int = 20) -> list[dict]:
    rows = (
        GoNoGoReport.query.order_by(GoNoGoReport.created_at.desc())
        .limit(max(1, min(limit, 200)))
        .all()
    )
    return [
        {
            "report_id": row.report_id,
            "status": row.status,
            "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
            "rules": row.rule_results or {},
            "stats": row.stats_json or {},
            "signoff": row.signoff_json or {},
        }
        for row in rows
    ]
