from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from ..models import WeightAdjustmentSuggestion
from .scoring_config import DEFAULT_CONFIG, load_scoring_config
from .time_utils import utc_iso, utc_now_naive


CONFIG_FILE = Path(__file__).resolve().parents[1] / "configs" / "scoring_weights.json"
HISTORY_DIR = Path(__file__).resolve().parents[2] / "data" / "scoring_config_history"


def _now_iso() -> str:
    return utc_iso()


def _safe_float(value: object) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def _normalize_section_weights(weights: dict[str, float]) -> dict[str, float]:
    keys = list(DEFAULT_CONFIG["section_weights"].keys())
    normalized = {key: max(0.01, _safe_float(weights.get(key))) for key in keys}
    total = sum(normalized.values()) or 1.0
    scaled = {key: round(value / total, 4) for key, value in normalized.items()}
    drift = round(1.0 - sum(scaled.values()), 4)
    if abs(drift) > 0:
        anchor = max(scaled, key=scaled.get)
        scaled[anchor] = round(max(0.01, scaled[anchor] + drift), 4)
    return scaled


def _next_version(prefix: str = "score-config") -> str:
    return f"{prefix}-{utc_now_naive().strftime('%Y%m%d%H%M%S')}"


def _history_files() -> list[Path]:
    if not HISTORY_DIR.exists():
        return []
    return sorted(HISTORY_DIR.glob("*.json"), reverse=True)


def _write_history_event(event: dict) -> str:
    HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    event_id = event.get("event_id") or f"evt-{uuid4().hex[:10]}"
    event["event_id"] = event_id
    file_path = HISTORY_DIR / f"{utc_now_naive().strftime('%Y%m%d%H%M%S')}-{event_id}.json"
    file_path.write_text(json.dumps(event, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return str(file_path)


def _write_active_config(config: dict) -> None:
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    load_scoring_config.cache_clear()


def get_active_score_config() -> dict:
    return load_scoring_config()


def build_weight_change_proposal(limit: int = 50) -> dict:
    records = (
        WeightAdjustmentSuggestion.query.order_by(WeightAdjustmentSuggestion.created_at.desc())
        .limit(max(1, min(limit, 500)))
        .all()
    )
    active = get_active_score_config()
    base_weights = active.get("section_weights", DEFAULT_CONFIG["section_weights"])
    section_keys = list(DEFAULT_CONFIG["section_weights"].keys())

    aggregated_delta = {key: 0.0 for key in section_keys}
    used_records = []
    for rec in records:
        delta = (rec.suggestion_json or {}).get("suggested_weight_delta") or {}
        if not isinstance(delta, dict):
            continue
        used_records.append(
            {
                "id": rec.id,
                "review_id": rec.review_id,
                "created_at": rec.created_at.isoformat() + "Z" if rec.created_at else None,
                "reason": rec.reason,
            }
        )
        for key in section_keys:
            aggregated_delta[key] += _safe_float(delta.get(key))

    n = len(used_records)
    avg_delta = {
        key: round((aggregated_delta[key] / n), 4) if n > 0 else 0.0
        for key in section_keys
    }
    proposed_raw = {key: _safe_float(base_weights.get(key)) + avg_delta[key] for key in section_keys}
    proposed_weights = _normalize_section_weights(proposed_raw)

    return {
        "proposal_id": f"wprop-{uuid4().hex[:10]}",
        "generated_at": _now_iso(),
        "base_version": active.get("version", "score-config-v1"),
        "base_section_weights": base_weights,
        "aggregated_delta": avg_delta,
        "sample_size": n,
        "used_suggestions": used_records[:50],
        "proposed_section_weights": proposed_weights,
    }


def approve_weight_change(
    *,
    proposed_section_weights: dict,
    approver: str,
    reason: str,
    base_version: str | None = None,
    proposal_id: str | None = None,
) -> dict:
    active = get_active_score_config()
    active_version = str(active.get("version", "score-config-v1"))
    if base_version and base_version != active_version:
        raise ValueError(f"base_version mismatch: expected {active_version}, got {base_version}")

    next_version = _next_version("score-config-v")
    new_config = dict(active)
    new_config["version"] = next_version
    new_config["section_weights"] = _normalize_section_weights(proposed_section_weights or {})
    _write_active_config(new_config)

    event = {
        "event_type": "approve",
        "created_at": _now_iso(),
        "operator": approver,
        "reason": reason,
        "proposal_id": proposal_id,
        "base_version": active_version,
        "new_version": next_version,
        "section_weights": new_config["section_weights"],
        "config_snapshot": new_config,
    }
    history_file = _write_history_event(event)

    return {
        "status": "success",
        "base_version": active_version,
        "new_version": next_version,
        "section_weights": new_config["section_weights"],
        "history_file": history_file,
    }


def rollback_weight_config(
    *,
    operator: str,
    reason: str,
    target_version: str | None = None,
) -> dict:
    active = get_active_score_config()
    active_version = str(active.get("version", "score-config-v1"))
    history = list_weight_change_history(limit=200)

    candidate = None
    if target_version:
        for item in history:
            snapshot = item.get("config_snapshot") or {}
            if str(snapshot.get("version")) == target_version:
                candidate = snapshot
                break
    else:
        for item in history:
            snapshot = item.get("config_snapshot") or {}
            if snapshot and str(snapshot.get("version")) != active_version:
                candidate = snapshot
                break

    if not candidate:
        raise ValueError("rollback target version not found")

    rollback_version = _next_version("score-config-rollback-v")
    rolled = dict(candidate)
    rolled["version"] = rollback_version
    _write_active_config(rolled)

    event = {
        "event_type": "rollback",
        "created_at": _now_iso(),
        "operator": operator,
        "reason": reason,
        "base_version": active_version,
        "rollback_target_version": candidate.get("version"),
        "new_version": rollback_version,
        "section_weights": rolled.get("section_weights"),
        "config_snapshot": rolled,
    }
    history_file = _write_history_event(event)

    return {
        "status": "success",
        "base_version": active_version,
        "rollback_target_version": candidate.get("version"),
        "new_version": rollback_version,
        "section_weights": rolled.get("section_weights"),
        "history_file": history_file,
    }


def list_weight_change_history(limit: int = 20) -> list[dict]:
    items: list[dict] = []
    for file_path in _history_files()[: max(1, min(limit, 500))]:
        try:
            item = json.loads(file_path.read_text(encoding="utf-8"))
            item["history_file"] = str(file_path)
            items.append(item)
        except Exception:
            continue
    return items
