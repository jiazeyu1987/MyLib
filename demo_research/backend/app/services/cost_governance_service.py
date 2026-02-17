from __future__ import annotations

import json
import os
from collections import defaultdict
from datetime import datetime, timedelta
from pathlib import Path

from ..extensions import db
from ..models import ProposalCostRecord
from .observability_service import emit_alert
from .time_utils import utc_iso, utc_now_naive


COST_DIR = Path(__file__).resolve().parents[2] / "data" / "cost"
COST_LOG_FILE = COST_DIR / "cost_usage.jsonl"
POLICY_FILE = Path(__file__).resolve().parents[1] / "configs" / "cost_policy.json"


DEFAULT_COST_POLICY = {
    "currency": "CNY",
    "daily_budget": 80.0,
    "weekly_budget": 400.0,
    "degrade_ratio_soft": 0.85,
    "degrade_ratio_hard": 1.0,
    "unit_costs": {
        "token": 0.00002,
        "retrieval": 0.01,
        "inference": 0.02,
    },
}


def _load_policy() -> dict:
    if not POLICY_FILE.exists():
        return DEFAULT_COST_POLICY
    try:
        data = json.loads(POLICY_FILE.read_text(encoding="utf-8"))
    except Exception:
        return DEFAULT_COST_POLICY
    merged = dict(DEFAULT_COST_POLICY)
    merged.update(data or {})
    merged["unit_costs"] = {
        **DEFAULT_COST_POLICY["unit_costs"],
        **(data or {}).get("unit_costs", {}),
    }
    return merged


def _resolve_cost_log_file() -> Path:
    override = str(os.getenv("COST_LOG_FILE") or "").strip()
    if override:
        return Path(override)

    db_url = str(os.getenv("DATABASE_URL") or "").strip()
    if db_url.startswith("sqlite:///"):
        raw_path = db_url.replace("sqlite:///", "", 1).strip()
        if raw_path:
            db_path = Path(raw_path)
            return db_path.parent / "cost_usage.jsonl"
    return COST_LOG_FILE


def _append_cost_record(payload: dict) -> None:
    target_file = _resolve_cost_log_file()
    target_file.parent.mkdir(parents=True, exist_ok=True)
    with target_file.open("a", encoding="utf-8") as fp:
        fp.write(json.dumps(payload, ensure_ascii=False) + "\n")


def _iter_cost_records():
    target_file = _resolve_cost_log_file()
    if not target_file.exists():
        return
    with target_file.open("r", encoding="utf-8") as fp:
        for raw in fp:
            line = raw.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def _filter_by_days(records: list[dict], days: int) -> list[dict]:
    lower = utc_now_naive() - timedelta(days=max(1, int(days)))
    result = []
    for item in records:
        try:
            ts = datetime.fromisoformat(str(item.get("ts", "")).replace("Z", ""))
        except ValueError:
            continue
        if ts >= lower:
            result.append(item)
    return result


def _estimate_units(
    *,
    endpoint: str,
    request_size_bytes: int,
    response_size_bytes: int,
    status_code: int,
) -> dict:
    tokens = max(1, int((request_size_bytes + response_size_bytes) / 4))
    retrieval = 0.0
    inference = 0.0
    low = endpoint.lower()
    if "/query" in low or "/evidence" in low or "/trend" in low:
        retrieval = max(1.0, request_size_bytes / 2000.0)
    if "/score" in low or "/proposals" in low or "/feedback" in low:
        inference = max(1.0, response_size_bytes / 3000.0)
    if int(status_code) >= 500:
        inference *= 0.5
    return {"token": float(tokens), "retrieval": retrieval, "inference": inference}


def _current_daily_total() -> float:
    records = list(_iter_cost_records() or [])
    recent = _filter_by_days(records, 1)
    return round(sum(float(item.get("total_cost", 0.0)) for item in recent), 4)


def get_current_degrade_level() -> str:
    policy = _load_policy()
    daily = _current_daily_total()
    daily_budget = float(policy.get("daily_budget", 80.0))
    if daily_budget <= 0:
        return "none"
    ratio = daily / daily_budget
    if ratio >= float(policy.get("degrade_ratio_hard", 1.0)):
        return "hard"
    if ratio >= float(policy.get("degrade_ratio_soft", 0.85)):
        return "soft"
    return "none"


def get_current_model_strategy() -> str:
    level = get_current_degrade_level()
    if level == "hard":
        return "lite"
    if level == "soft":
        return "balanced"
    return "standard"


def maybe_apply_query_degrade(top_k: int, page_size: int) -> tuple[int, int, str]:
    level = get_current_degrade_level()
    if level == "hard":
        return min(top_k, 10), min(page_size, 5), level
    if level == "soft":
        return min(top_k, 20), min(page_size, 10), level
    return top_k, page_size, level


def record_request_cost(
    *,
    endpoint: str,
    request_size_bytes: int,
    response_size_bytes: int,
    status_code: int,
) -> dict:
    if not endpoint.startswith("/api/v1"):
        return {"recorded": False}
    policy = _load_policy()
    units = _estimate_units(
        endpoint=endpoint,
        request_size_bytes=request_size_bytes,
        response_size_bytes=response_size_bytes,
        status_code=status_code,
    )
    unit_costs = policy.get("unit_costs", {})
    token_cost = units["token"] * float(unit_costs.get("token", 0.0))
    retrieval_cost = units["retrieval"] * float(unit_costs.get("retrieval", 0.0))
    inference_cost = units["inference"] * float(unit_costs.get("inference", 0.0))
    total_cost = round(token_cost + retrieval_cost + inference_cost, 4)
    degrade_level = get_current_degrade_level()
    payload = {
        "ts": utc_iso(),
        "endpoint": endpoint,
        "status_code": int(status_code),
        "request_size_bytes": int(request_size_bytes),
        "response_size_bytes": int(response_size_bytes),
        "units": units,
        "cost_breakdown": {
            "token_cost": round(token_cost, 4),
            "retrieval_cost": round(retrieval_cost, 4),
            "inference_cost": round(inference_cost, 4),
        },
        "total_cost": total_cost,
        "currency": policy.get("currency", "CNY"),
        "degrade_level": degrade_level,
    }
    _append_cost_record(payload)

    daily_total = _current_daily_total()
    daily_budget = float(policy.get("daily_budget", 80.0))
    if daily_budget > 0 and daily_total >= daily_budget:
        emit_alert(
            category="cost",
            severity="high",
            message="Daily cost budget exceeded",
            context={"daily_total": daily_total, "daily_budget": daily_budget},
        )
    elif daily_budget > 0 and daily_total >= daily_budget * float(policy.get("degrade_ratio_soft", 0.85)):
        emit_alert(
            category="cost",
            severity="medium",
            message="Daily cost is approaching budget threshold",
            context={"daily_total": daily_total, "daily_budget": daily_budget},
        )

    return {
        "recorded": True,
        "total_cost": total_cost,
        "degrade_level": degrade_level,
        "model_strategy": get_current_model_strategy(),
    }


def record_proposal_cost(
    *,
    proposal_pk: int,
    proposal_code: str,
    markdown: str,
    evidence_count: int,
    route_count: int,
) -> dict:
    policy = _load_policy()
    unit_costs = policy.get("unit_costs", {})
    token_units = max(1.0, float(len(markdown or "")) / 4.0)
    retrieval_units = max(1.0, float(evidence_count))
    inference_units = max(1.0, float(route_count))

    token_cost = round(token_units * float(unit_costs.get("token", 0.0)), 4)
    retrieval_cost = round(retrieval_units * float(unit_costs.get("retrieval", 0.0)), 4)
    inference_cost = round(inference_units * float(unit_costs.get("inference", 0.0)), 4)
    total_cost = round(token_cost + retrieval_cost + inference_cost, 4)
    strategy = get_current_model_strategy()
    reason = "standard_generation"
    if strategy != "standard":
        reason = f"auto_degraded_to_{strategy}"

    row = ProposalCostRecord(
        proposal_id=proposal_pk,
        proposal_code=proposal_code,
        model_strategy=strategy,
        token_units=token_units,
        retrieval_units=retrieval_units,
        inference_units=inference_units,
        token_cost=token_cost,
        retrieval_cost=retrieval_cost,
        inference_cost=inference_cost,
        total_cost=total_cost,
        currency=str(policy.get("currency", "CNY")),
        reason=reason,
        meta_json={"evidence_count": evidence_count, "route_count": route_count},
    )
    db.session.add(row)
    _append_cost_record(
        {
            "ts": utc_iso(),
            "endpoint": "/api/v1/proposals",
            "status_code": 200,
            "request_size_bytes": 0,
            "response_size_bytes": len(markdown or ""),
            "units": {
                "token": token_units,
                "retrieval": retrieval_units,
                "inference": inference_units,
            },
            "cost_breakdown": {
                "token_cost": token_cost,
                "retrieval_cost": retrieval_cost,
                "inference_cost": inference_cost,
            },
            "total_cost": total_cost,
            "currency": str(policy.get("currency", "CNY")),
            "degrade_level": get_current_degrade_level(),
            "model_strategy": strategy,
            "reason": reason,
            "proposal_code": proposal_code,
        }
    )
    return {
        "proposal_code": proposal_code,
        "currency": str(policy.get("currency", "CNY")),
        "model_strategy": strategy,
        "units": {
            "token": round(token_units, 2),
            "retrieval": round(retrieval_units, 2),
            "inference": round(inference_units, 2),
        },
        "cost_breakdown": {
            "token_cost": token_cost,
            "retrieval_cost": retrieval_cost,
            "inference_cost": inference_cost,
        },
        "total_cost": total_cost,
        "reason": reason,
    }


def get_cost_summary(window_days: int = 30) -> dict:
    records = list(_iter_cost_records() or [])
    recent = _filter_by_days(records, window_days)
    total_cost = round(sum(float(item.get("total_cost", 0.0)) for item in recent), 4)
    by_endpoint = defaultdict(float)
    for item in recent:
        by_endpoint[str(item.get("endpoint", "unknown"))] += float(item.get("total_cost", 0.0))
    by_endpoint = {k: round(v, 4) for k, v in sorted(by_endpoint.items(), key=lambda x: x[1], reverse=True)}

    policy = _load_policy()
    daily_total = _current_daily_total()
    weekly_total = round(sum(float(item.get("total_cost", 0.0)) for item in _filter_by_days(records, 7)), 4)
    daily_budget = float(policy.get("daily_budget", 80.0))
    weekly_budget = float(policy.get("weekly_budget", 400.0))
    lower = utc_now_naive() - timedelta(days=max(1, int(window_days)))
    try:
        proposal_rows = ProposalCostRecord.query.filter(ProposalCostRecord.created_at >= lower).all()
    except RuntimeError:
        proposal_rows = []
    proposal_costs = [
        {
            "proposal_code": row.proposal_code,
            "total_cost": round(float(row.total_cost), 4),
            "model_strategy": row.model_strategy,
            "reason": row.reason,
            "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
        }
        for row in sorted(proposal_rows, key=lambda x: x.created_at or datetime.min, reverse=True)
    ]
    weekly_reason_counter = defaultdict(int)
    for row in proposal_rows:
        if float(row.total_cost) > float(policy.get("daily_budget", 80.0)):
            weekly_reason_counter[str(row.reason or "unknown")] += 1
    weekly_over_threshold_reasons = [
        {"reason": reason, "count": count}
        for reason, count in sorted(weekly_reason_counter.items(), key=lambda x: x[1], reverse=True)
    ]

    return {
        "window_days": window_days,
        "currency": policy.get("currency", "CNY"),
        "total_cost": total_cost,
        "daily_total": daily_total,
        "weekly_total": weekly_total,
        "daily_budget": daily_budget,
        "weekly_budget": weekly_budget,
        "daily_budget_usage_ratio": round(daily_total / daily_budget, 4) if daily_budget > 0 else None,
        "weekly_budget_usage_ratio": round(weekly_total / weekly_budget, 4) if weekly_budget > 0 else None,
        "degrade_level": get_current_degrade_level(),
        "model_strategy": get_current_model_strategy(),
        "endpoint_cost_top": by_endpoint,
        "proposal_cost_top": proposal_costs[:20],
        "proposal_cost_avg": (
            round(sum(float(x["total_cost"]) for x in proposal_costs) / len(proposal_costs), 4)
            if proposal_costs
            else None
        ),
        "weekly_over_threshold_reasons": weekly_over_threshold_reasons,
        "records_total": len(recent),
    }
