from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path


DEFAULT_CONFIG = {
    "version": "score-config-v1",
    "section_weights": {
        "technical_feasibility": 0.30,
        "manufacturability": 0.25,
        "cost_feasibility": 0.20,
        "differentiation": 0.15,
        "strategic_fit": 0.10,
    },
    "metric_weights": {
        "technical_feasibility": {
            "reproducibility_score": 0.40,
            "trl_score": 0.35,
            "technical_risk_score": 0.25,
        },
        "manufacturability": {
            "process_window_stability": 0.35,
            "equipment_compatibility": 0.25,
            "yield_forecast": 0.25,
            "ramp_up_risk": 0.15,
        },
        "cost_feasibility": {
            "cost_target_achievement": 0.50,
            "capex_fit": 0.30,
            "supply_stability": 0.20,
        },
        "differentiation": {
            "performance_advantage": 0.40,
            "ip_barrier": 0.30,
            "substitutability_risk": 0.30,
        },
        "strategic_fit": {
            "strategy_alignment": 0.50,
            "market_priority": 0.30,
            "resource_fit": 0.20,
        },
    },
}


@lru_cache(maxsize=1)
def load_scoring_config() -> dict:
    config_file = Path(__file__).resolve().parents[1] / "configs" / "scoring_weights.json"
    if not config_file.exists():
        return DEFAULT_CONFIG
    try:
        with config_file.open("r", encoding="utf-8") as f:
            user_conf = json.load(f)
        merged = dict(DEFAULT_CONFIG)
        merged.update(user_conf or {})
        merged["section_weights"] = {
            **DEFAULT_CONFIG["section_weights"],
            **(user_conf or {}).get("section_weights", {}),
        }
        merged["metric_weights"] = dict(DEFAULT_CONFIG["metric_weights"])
        for section, weights in (user_conf or {}).get("metric_weights", {}).items():
            if section in merged["metric_weights"]:
                merged["metric_weights"][section] = {
                    **merged["metric_weights"][section],
                    **weights,
                }
        return merged
    except Exception:
        return DEFAULT_CONFIG
