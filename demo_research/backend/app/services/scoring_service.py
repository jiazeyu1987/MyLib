from __future__ import annotations

import hashlib
from dataclasses import dataclass

from .scoring_config import load_scoring_config


MODEL_VERSION = "score-v1.3"


SECTION_METRIC_DEFINITION = {
    "technical_feasibility": [
        ("reproducibility_score", False),
        ("trl_score", False),
        ("technical_risk_score", True),
    ],
    "manufacturability": [
        ("process_window_stability", False),
        ("equipment_compatibility", False),
        ("yield_forecast", False),
        ("ramp_up_risk", True),
    ],
    "cost_feasibility": [
        ("cost_target_achievement", False),
        ("capex_fit", False),
        ("supply_stability", False),
    ],
    "differentiation": [
        ("performance_advantage", False),
        ("ip_barrier", False),
        ("substitutability_risk", True),
    ],
    "strategic_fit": [
        ("strategy_alignment", False),
        ("market_priority", False),
        ("resource_fit", False),
    ],
}


REQUIRED_RAW_METRICS = [
    "reproducibility_score",
    "trl_score",
    "technical_risk_score",
    "process_window_stability",
    "equipment_compatibility",
    "yield_forecast",
    "ramp_up_risk",
    "capex_fit",
    "supply_stability",
    "performance_advantage",
    "ip_barrier",
    "substitutability_risk",
    "strategy_alignment",
    "market_priority",
    "resource_fit",
    "estimated_unit_cost",
]


@dataclass
class RouteInput:
    route_code: str
    route_name: str
    key_experiments: list[str]
    metrics: dict


def _clamp(value: float, minimum: float = 0.0, maximum: float = 100.0) -> float:
    return max(minimum, min(maximum, value))


def _stable_metric(seed: str, key: str, minimum: int = 45, maximum: int = 90) -> int:
    digest = hashlib.sha256(f"{seed}:{key}".encode("utf-8")).hexdigest()
    ratio = int(digest[:8], 16) % 1000 / 1000
    return int(minimum + (maximum - minimum) * ratio)


def _normalize_route(route: str | dict, idx: int) -> RouteInput:
    if isinstance(route, str):
        return RouteInput(
            route_code=f"R{idx + 1}",
            route_name=route,
            key_experiments=[f"{route} key experiment"],
            metrics={},
        )
    return RouteInput(
        route_code=str(route.get("route_code") or f"R{idx + 1}"),
        route_name=str(route.get("route_name") or route.get("name") or f"Route {idx + 1}"),
        key_experiments=list(route.get("key_experiments") or []),
        metrics=dict(route.get("metrics") or {}),
    )


def _get_metric(
    metrics: dict, route_seed: str, key: str, imputed_fields: list[str], missing_fields_by_section: dict[str, int]
) -> float:
    if key in metrics and metrics[key] is not None:
        return float(metrics[key])

    imputed_fields.append(key)
    for section, metric_rules in SECTION_METRIC_DEFINITION.items():
        if any(metric_key == key for metric_key, _ in metric_rules):
            missing_fields_by_section[section] = missing_fields_by_section.get(section, 0) + 1
            break
    return float(_stable_metric(route_seed, key))


def _calculate_cost_target_achievement(estimated_unit_cost: float, target_unit_cost: float | None) -> float:
    if not target_unit_cost or target_unit_cost <= 0:
        return 70.0
    if estimated_unit_cost <= target_unit_cost:
        return 100.0
    gap_rate = (estimated_unit_cost - target_unit_cost) / target_unit_cost * 100
    return _clamp(100 - gap_rate)


def _section_score(
    section: str,
    metric_values: dict[str, float],
    metric_weights: dict[str, float],
    missing_fields_by_section: dict[str, int],
) -> tuple[float | None, float]:
    definition = SECTION_METRIC_DEFINITION[section]
    total = len(definition)
    missing_count = missing_fields_by_section.get(section, 0)
    missing_ratio = missing_count / total if total else 0.0
    if missing_ratio > 0.4:
        return None, missing_ratio

    weighted = 0.0
    for metric_key, reverse_score in definition:
        value = metric_values[metric_key]
        normalized = (100 - value) if reverse_score else value
        metric_weight = metric_weights.get(metric_key, 0.0)
        weighted += normalized * metric_weight
    return _clamp(weighted), missing_ratio


def _map_evidence(evidence_bundle: list[dict], route_name: str) -> dict:
    dimensions = {
        "technical_feasibility": [],
        "manufacturability": [],
        "cost_feasibility": [],
        "differentiation": [],
        "strategic_fit": [],
    }
    for item in evidence_bundle[:20]:
        snippet = str(item.get("snippet") or "").lower()
        source_id = str(item.get("source_id") or "unknown")
        if any(token in snippet for token in ["thermal", "performance", "trl", "实验"]):
            dimensions["technical_feasibility"].append(source_id)
        if any(token in snippet for token in ["yield", "process", "产线", "制造", "工艺"]):
            dimensions["manufacturability"].append(source_id)
        if any(token in snippet for token in ["cost", "供应", "capex", "成本"]):
            dimensions["cost_feasibility"].append(source_id)
        if any(token in snippet for token in ["patent", "ip", "壁垒", "替代"]):
            dimensions["differentiation"].append(source_id)
        if any(token in snippet for token in ["strategy", "market", "战略", "市场"]):
            dimensions["strategic_fit"].append(source_id)

    for section in dimensions:
        if not dimensions[section]:
            dimensions[section] = [f"{route_name}-evidence-missing"]
        else:
            dimensions[section] = dimensions[section][:3]
    return dimensions


def calculate_route_score(route_input: RouteInput, constraints: dict | None, evidence_bundle: list | None) -> dict:
    constraints = constraints or {}
    evidence_bundle = evidence_bundle or []
    route_seed = f"{route_input.route_code}:{route_input.route_name}"
    scoring_config = load_scoring_config()
    section_weights = scoring_config["section_weights"]
    metric_weights_conf = scoring_config["metric_weights"]

    imputed_fields: list[str] = []
    missing_fields_by_section: dict[str, int] = {}
    values = {
        key: _get_metric(route_input.metrics, route_seed, key, imputed_fields, missing_fields_by_section)
        for key in REQUIRED_RAW_METRICS
    }
    values["cost_target_achievement"] = _calculate_cost_target_achievement(
        estimated_unit_cost=values["estimated_unit_cost"],
        target_unit_cost=constraints.get("target_unit_cost"),
    )

    section_scores: dict[str, float | None] = {}
    section_missing_ratio: dict[str, float] = {}
    for section in SECTION_METRIC_DEFINITION:
        score, missing_ratio = _section_score(
            section,
            values,
            metric_weights_conf.get(section, {}),
            missing_fields_by_section,
        )
        section_scores[section] = round(score, 2) if score is not None else None
        section_missing_ratio[section] = round(missing_ratio, 3)

    total_score = 0.0
    for section, weight in section_weights.items():
        total_score += (section_scores.get(section) or 0.0) * weight
    total_score = round(total_score, 2)

    missing_ratio = round(len(imputed_fields) / len(REQUIRED_RAW_METRICS), 3)
    adjusted_total = round(total_score * (1 - 0.1 * missing_ratio), 2)
    data_integrity_risk = round(total_score - adjusted_total, 2) > 5

    coverage_rate = round(min(1.0, max(0.0, len(evidence_bundle) / 5)), 2)
    gate_hits = []
    manufacturability = section_scores.get("manufacturability")
    cost_feasibility = section_scores.get("cost_feasibility")
    if manufacturability is None or manufacturability < 60:
        gate_hits.append("G1")
    if cost_feasibility is None or cost_feasibility < 50:
        gate_hits.append("G2")
    if coverage_rate < 0.8:
        gate_hits.append("G3")
    if not route_input.key_experiments:
        gate_hits.append("G4")

    null_sections = [k for k, v in section_scores.items() if v is None]

    if gate_hits:
        decision = "supplementary_validation" if adjusted_total >= 60 else "not_recommended"
    else:
        if null_sections:
            decision = "supplementary_validation" if adjusted_total >= 60 else "not_recommended"
        elif adjusted_total >= 75:
            decision = "recommend"
        elif adjusted_total >= 60:
            decision = "supplementary_validation"
        else:
            decision = "not_recommended"

    section_action_map = {
        "technical_feasibility": "补充可复现实验与TRL验证。",
        "manufacturability": "补充工艺窗口和良率爬坡验证。",
        "cost_feasibility": "补充成本拆解与供应稳定性分析。",
        "differentiation": "补充专利壁垒和可替代性分析。",
        "strategic_fit": "补充战略匹配与资源可用性评估。",
    }
    ranked_sections = sorted(
        [item for item in section_scores.items() if item[1] is not None],
        key=lambda item: item[1],
    )
    priority_actions = [section_action_map[section] for section, _ in ranked_sections[:3]]

    return {
        "route_code": route_input.route_code,
        "route_name": route_input.route_name,
        "sub_scores": section_scores,
        "section_missing_ratio": section_missing_ratio,
        "total_score": total_score,
        "adjusted_total": adjusted_total,
        "missing_ratio": missing_ratio,
        "imputed_fields": imputed_fields,
        "coverage_rate": coverage_rate,
        "gate_hits": gate_hits,
        "decision": decision,
        "model_version": MODEL_VERSION,
        "score_config_version": scoring_config.get("version", "score-config-v1"),
        "data_integrity_risk": data_integrity_risk,
        "explain": {
            "summary": "Score computed by configurable weighted formula with gate checks.",
            "null_sections": null_sections,
            "evidence_map": _map_evidence(evidence_bundle, route_input.route_name),
            "priority_actions": priority_actions,
        },
        "key_experiments": route_input.key_experiments,
    }


def score_routes(route_candidates: list[str | dict], constraints: dict | None, evidence_bundle: list | None) -> dict:
    if not route_candidates:
        route_candidates = ["Route A", "Route B"]

    scored = []
    for idx, route in enumerate(route_candidates):
        normalized = _normalize_route(route, idx)
        scored.append(calculate_route_score(normalized, constraints, evidence_bundle))

    scored.sort(key=lambda item: item["adjusted_total"], reverse=True)
    best = scored[0]
    return {
        "route_scores": scored,
        "best_route": best["route_code"],
        "total_score": best["total_score"],
        "adjusted_total": best["adjusted_total"],
        "gate_hits": best["gate_hits"],
        "decision": best["decision"],
        "sub_scores": best["sub_scores"],
        "model_version": MODEL_VERSION,
        "score_config_version": best.get("score_config_version"),
    }
