from uuid import uuid4


def test_weight_governance_approve_and_rollback(client):
    proposal_id = f"P-weight-{uuid4().hex[:8]}"

    proposal_resp = client.post(
        "/api/v1/proposals",
        json={
            "proposal_id": proposal_id,
            "objective": "weight governance test",
            "score_result": {
                "route_scores": [],
                "decision": "supplementary_validation",
                "total_score": 68.0,
                "adjusted_total": 67.5,
                "model_version": "score-v1.3",
            },
            "evidence_bundle": [{"source_id": "SRC-1", "snippet": "cost risk and process yield"}] * 5,
        },
        headers={"Idempotency-Key": f"weight-proposal-{uuid4().hex[:8]}"},
    )
    assert proposal_resp.status_code == 200

    feedback_resp = client.post(
        "/api/v1/feedback",
        json={
            "proposal_id": proposal_id,
            "review_id": f"R-weight-{uuid4().hex[:6]}",
            "adopted": False,
            "reason": "cost and yield concern",
            "stage_result": "hold",
        },
        headers={"Idempotency-Key": f"weight-feedback-{uuid4().hex[:8]}"},
    )
    assert feedback_resp.status_code == 200

    base_config_resp = client.get("/api/v1/score/config")
    assert base_config_resp.status_code == 200
    base_version = base_config_resp.get_json()["config"]["version"]

    proposal_build_resp = client.post("/api/v1/feedback/weights/proposal", json={"limit": 20})
    assert proposal_build_resp.status_code == 200
    proposal_payload = proposal_build_resp.get_json()["proposal"]
    assert proposal_payload["sample_size"] >= 1

    approve_resp = client.post(
        "/api/v1/feedback/weights/approve",
        json={
            "approver": "qa",
            "reason": "apply suggestion for trial",
            "proposal": proposal_payload,
            "base_version": base_version,
        },
        headers={"X-User-Role": "product_owner"},
    )
    assert approve_resp.status_code == 200
    approved_version = approve_resp.get_json()["result"]["new_version"]
    assert approved_version != base_version

    config_after_approve = client.get("/api/v1/score/config")
    assert config_after_approve.status_code == 200
    assert config_after_approve.get_json()["config"]["version"] == approved_version

    history_resp = client.get("/api/v1/feedback/weights/history?limit=10")
    assert history_resp.status_code == 200
    assert history_resp.get_json()["count"] >= 1

    rollback_resp = client.post(
        "/api/v1/feedback/weights/rollback",
        json={
            "operator": "qa",
            "reason": "rollback smoke test",
            "target_version": approved_version,
        },
        headers={"X-User-Role": "product_owner"},
    )
    assert rollback_resp.status_code == 200
    rollback_version = rollback_resp.get_json()["result"]["new_version"]
    assert rollback_version != approved_version


def test_weight_governance_requires_role_when_header_provided(client):
    resp = client.post(
        "/api/v1/feedback/weights/approve",
        json={"approver": "qa", "reason": "should fail", "proposed_section_weights": {"technical_feasibility": 0.3}},
        headers={"X-User-Role": "intel_analyst"},
    )
    assert resp.status_code == 400
    body = resp.get_json()
    assert body["error"]["code"] == "E0001"
