import time


def test_proposal_edit_and_confirm_flow(client):
    create_resp = client.post(
        "/api/v1/proposals",
        json={
            "proposal_id": "P-workflow-1",
            "objective": "validate workflow",
            "score_result": {
                "decision": "supplementary_validation",
                "total_score": 70,
                "adjusted_total": 68,
                "route_scores": [],
            },
            "evidence_bundle": [{"source_id": "SRC-1", "snippet": "evidence"}],
        },
        headers={"Idempotency-Key": "proposal-workflow-key"},
    )
    assert create_resp.status_code == 200

    edit_resp = client.post(
        "/api/v1/proposals/edit",
        json={
            "proposal_id": "P-workflow-1",
            "edited_md": "# edited content\n\n- updated",
            "editor": "qa_user",
            "notes": "manual polish",
        },
    )
    assert edit_resp.status_code == 200
    assert edit_resp.get_json()["event"] == "edited"

    confirm_resp = client.post(
        "/api/v1/proposals/confirm",
        json={
            "proposal_id": "P-workflow-1",
            "reviewer": "lead_user",
            "approved": True,
            "notes": "looks good",
        },
        headers={"X-User-Role": "rnd_manager"},
    )
    assert confirm_resp.status_code == 200
    body = confirm_resp.get_json()
    assert body["review_status"] == "confirmed"
    assert body["approved"] is True


def test_proposal_generation_latency_under_threshold(client):
    started = time.perf_counter()
    resp = client.post(
        "/api/v1/proposals",
        json={
            "proposal_id": "P-latency-1",
            "objective": "latency verification",
            "score_result": {
                "decision": "supplementary_validation",
                "total_score": 71,
                "adjusted_total": 69,
                "route_scores": [],
            },
            "evidence_bundle": [{"source_id": f"SRC-{idx}", "snippet": "evidence"} for idx in range(20)],
        },
        headers={"Idempotency-Key": "proposal-latency-key"},
    )
    assert resp.status_code == 200
    latency_seconds = time.perf_counter() - started
    # FR-6 target: P95 < 10 minutes, single request should be well below threshold.
    assert latency_seconds < 10 * 60
