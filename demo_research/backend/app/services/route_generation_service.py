from __future__ import annotations

import hashlib


def _stable_metric(seed: str, key: str, minimum: int = 45, maximum: int = 92) -> float:
    digest = hashlib.sha256(f"{seed}:{key}".encode("utf-8")).hexdigest()
    raw = int(digest[:8], 16) % 1000 / 1000
    return round(minimum + (maximum - minimum) * raw, 2)


def _build_route(seed: str, route_code: str, route_name: str, route_desc: str, objective: str) -> dict:
    metrics = {
        "reproducibility_score": _stable_metric(seed, "reproducibility_score"),
        "trl_score": _stable_metric(seed, "trl_score"),
        "technical_risk_score": _stable_metric(seed, "technical_risk_score", 8, 45),
        "process_window_stability": _stable_metric(seed, "process_window_stability"),
        "equipment_compatibility": _stable_metric(seed, "equipment_compatibility"),
        "yield_forecast": _stable_metric(seed, "yield_forecast"),
        "ramp_up_risk": _stable_metric(seed, "ramp_up_risk", 10, 55),
        "capex_fit": _stable_metric(seed, "capex_fit"),
        "supply_stability": _stable_metric(seed, "supply_stability"),
        "performance_advantage": _stable_metric(seed, "performance_advantage"),
        "ip_barrier": _stable_metric(seed, "ip_barrier"),
        "substitutability_risk": _stable_metric(seed, "substitutability_risk", 15, 55),
        "strategy_alignment": _stable_metric(seed, "strategy_alignment"),
        "market_priority": _stable_metric(seed, "market_priority"),
        "resource_fit": _stable_metric(seed, "resource_fit"),
        "estimated_unit_cost": round(_stable_metric(seed, "estimated_unit_cost", 70, 135) / 100, 2),
    }
    return {
        "route_code": route_code,
        "route_name": route_name,
        "route_desc": route_desc,
        "comparison": {
            "technical_dimension": f"{route_name} emphasizes thermal performance for {objective[:50] or 'target objective'}.",
            "manufacturing_dimension": f"{route_name} focuses on process-window stability on existing lines.",
            "cost_dimension": f"{route_name} balances capex and recurring unit cost with staged ramp-up.",
        },
        "key_experiments": [
            f"{route_name}: DOE on filler ratio and curing profile",
            f"{route_name}: pilot-line manufacturability validation",
            f"{route_name}: cost sensitivity and supply stress test",
        ],
        "metrics": metrics,
    }


def generate_route_candidates(
    objective: str,
    constraints: dict | None = None,
    evidence_bundle: list | None = None,
    *,
    min_routes: int = 3,
) -> list[dict]:
    constraints = constraints or {}
    evidence_bundle = evidence_bundle or []
    target_cost = constraints.get("target_unit_cost")
    suffix = f"target_cost={target_cost}" if target_cost else "target_cost=NA"
    seed_prefix = f"{objective}|{suffix}|evidence={len(evidence_bundle)}"

    templates = [
        ("R1", "Hybrid Filler Optimization", "Use mixed high-conductivity filler and interface treatment."),
        ("R2", "Process Window Strengthening", "Prioritize process robustness and existing line compatibility."),
        ("R3", "Low-Cost Scalable Variant", "Trade partial performance for cost and supply-chain resilience."),
        ("R4", "High Barrier Patent Route", "Focus on IP differentiators with targeted manufacturability backfill."),
    ]

    candidates = []
    for route_code, route_name, route_desc in templates[: max(2, min_routes)]:
        seed = f"{seed_prefix}:{route_code}:{route_name}"
        candidates.append(_build_route(seed, route_code, route_name, route_desc, objective))
    return candidates
