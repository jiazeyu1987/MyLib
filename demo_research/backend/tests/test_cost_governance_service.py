import json

from app.services import cost_governance_service as cgs


def test_cost_governance_summary_and_degrade(monkeypatch, tmp_path):
    cost_file = tmp_path / "cost_usage.jsonl"
    policy_file = tmp_path / "cost_policy.json"
    policy_file.write_text(
        json.dumps(
            {
                "currency": "CNY",
                "daily_budget": 0.05,
                "weekly_budget": 0.2,
                "degrade_ratio_soft": 0.5,
                "degrade_ratio_hard": 1.0,
                "unit_costs": {"token": 0.0002, "retrieval": 0.02, "inference": 0.03},
            }
        ),
        encoding="utf-8",
    )

    monkeypatch.setattr(cgs, "COST_LOG_FILE", cost_file)
    monkeypatch.setattr(cgs, "POLICY_FILE", policy_file)

    cgs.record_request_cost(
        endpoint="/api/v1/query",
        request_size_bytes=4000,
        response_size_bytes=4000,
        status_code=200,
    )
    summary = cgs.get_cost_summary(window_days=30)
    assert summary["total_cost"] > 0
    assert summary["daily_budget"] == 0.05
    assert summary["daily_budget_usage_ratio"] is not None
    assert cgs.get_current_degrade_level() in {"soft", "hard"}
    assert cgs.get_current_model_strategy() in {"balanced", "lite"}
