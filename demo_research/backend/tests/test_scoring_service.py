from app.services.scoring_service import score_routes


def test_score_routes_has_best_route():
    result = score_routes(
        route_candidates=["Route A", "Route B"],
        constraints={"target_unit_cost": 1.1},
        evidence_bundle=[{"source_id": "A"}] * 5,
    )
    assert "best_route" in result
    assert result["decision"] in {"recommend", "supplementary_validation", "not_recommended"}
    assert len(result["route_scores"]) == 2


def test_gate_g3_trigger_when_evidence_insufficient():
    result = score_routes(
        route_candidates=[{"route_code": "R1", "route_name": "Route 1"}],
        constraints={"target_unit_cost": 1.0},
        evidence_bundle=[],
    )
    assert "G3" in result["route_scores"][0]["gate_hits"]


def test_gate_g4_trigger_when_no_key_experiments():
    result = score_routes(
        route_candidates=[
            {
                "route_code": "R1",
                "route_name": "Route 1",
                "key_experiments": [],
                "metrics": {
                    "reproducibility_score": 90,
                    "trl_score": 90,
                    "technical_risk_score": 10,
                    "process_window_stability": 90,
                    "equipment_compatibility": 90,
                    "yield_forecast": 90,
                    "ramp_up_risk": 10,
                    "capex_fit": 90,
                    "supply_stability": 90,
                    "performance_advantage": 90,
                    "ip_barrier": 90,
                    "substitutability_risk": 10,
                    "strategy_alignment": 90,
                    "market_priority": 90,
                    "resource_fit": 90,
                    "estimated_unit_cost": 0.9,
                },
            }
        ],
        constraints={"target_unit_cost": 1.0},
        evidence_bundle=[{"source_id": "ok"}] * 5,
    )
    assert "G4" in result["route_scores"][0]["gate_hits"]


def test_gate_g1_trigger_when_manufacturability_too_low():
    result = score_routes(
        route_candidates=[
            {
                "route_code": "R1",
                "route_name": "Route 1",
                "key_experiments": ["exp-1"],
                "metrics": {
                    "reproducibility_score": 90,
                    "trl_score": 90,
                    "technical_risk_score": 20,
                    "process_window_stability": 20,
                    "equipment_compatibility": 20,
                    "yield_forecast": 20,
                    "ramp_up_risk": 90,
                    "capex_fit": 80,
                    "supply_stability": 80,
                    "performance_advantage": 80,
                    "ip_barrier": 80,
                    "substitutability_risk": 20,
                    "strategy_alignment": 80,
                    "market_priority": 80,
                    "resource_fit": 80,
                    "estimated_unit_cost": 0.8,
                },
            }
        ],
        constraints={"target_unit_cost": 1.0},
        evidence_bundle=[{"source_id": "ok"}] * 5,
    )
    route = result["route_scores"][0]
    assert "G1" in route["gate_hits"]
    assert route["decision"] != "recommend"


def test_gate_g2_trigger_when_cost_feasibility_too_low():
    result = score_routes(
        route_candidates=[
            {
                "route_code": "R1",
                "route_name": "Route 1",
                "key_experiments": ["exp-1"],
                "metrics": {
                    "reproducibility_score": 90,
                    "trl_score": 90,
                    "technical_risk_score": 20,
                    "process_window_stability": 80,
                    "equipment_compatibility": 80,
                    "yield_forecast": 80,
                    "ramp_up_risk": 20,
                    "capex_fit": 20,
                    "supply_stability": 20,
                    "performance_advantage": 80,
                    "ip_barrier": 80,
                    "substitutability_risk": 20,
                    "strategy_alignment": 80,
                    "market_priority": 80,
                    "resource_fit": 80,
                    "estimated_unit_cost": 3.2,
                },
            }
        ],
        constraints={"target_unit_cost": 1.0},
        evidence_bundle=[{"source_id": "ok"}] * 5,
    )
    route = result["route_scores"][0]
    assert "G2" in route["gate_hits"]
    assert route["decision"] != "recommend"


def test_null_section_when_missing_ratio_over_40_percent():
    result = score_routes(
        route_candidates=[
            {
                "route_code": "R1",
                "route_name": "Route 1",
                "key_experiments": ["exp-1"],
                "metrics": {
                    # technical_feasibility has 3 metrics, provide only one => missing ratio 66%
                    "reproducibility_score": 90,
                    # keep other sections complete to isolate behavior
                    "process_window_stability": 85,
                    "equipment_compatibility": 80,
                    "yield_forecast": 82,
                    "ramp_up_risk": 20,
                    "capex_fit": 70,
                    "supply_stability": 75,
                    "performance_advantage": 78,
                    "ip_barrier": 74,
                    "substitutability_risk": 20,
                    "strategy_alignment": 88,
                    "market_priority": 81,
                    "resource_fit": 79,
                    "estimated_unit_cost": 0.95,
                },
            }
        ],
        constraints={"target_unit_cost": 1.0},
        evidence_bundle=[{"source_id": "ok"}] * 5,
    )
    sub_scores = result["route_scores"][0]["sub_scores"]
    assert sub_scores["technical_feasibility"] is None
    assert result["route_scores"][0]["decision"] in {"supplementary_validation", "not_recommended"}
