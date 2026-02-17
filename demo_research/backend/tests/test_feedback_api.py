def test_feedback_returns_weight_suggestion(client):
    proposal_payload = {
        "proposal_id": "P-test-feedback-1",
        "objective": "test objective",
        "score_result": {
            "decision": "supplementary_validation",
            "total_score": 70,
            "adjusted_total": 68,
            "route_scores": [],
        },
        "evidence_bundle": [{"source_id": "SRC-1", "snippet": "cost issue"}],
    }
    create_resp = client.post(
        "/api/v1/proposals",
        json=proposal_payload,
        headers={"Idempotency-Key": "proposal-key-1"},
    )
    assert create_resp.status_code == 200

    feedback_resp = client.post(
        "/api/v1/feedback",
        json={
            "proposal_id": "P-test-feedback-1",
            "review_id": "R-test-1",
            "adopted": False,
            "reason": "成本风险较高，建议先补充验证",
            "stage_result": "hold",
        },
        headers={"Idempotency-Key": "feedback-key-1"},
    )
    assert feedback_resp.status_code == 200
    body = feedback_resp.get_json()
    assert body["status"] == "success"
    assert "weight_adjustment_suggestion" in body
