from uuid import uuid4


def test_end_to_end_pipeline(client):
    proposal_id = f"P-e2e-{uuid4().hex[:8]}"

    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "external_intel",
            "documents": [
                {
                    "source_format": "text",
                    "title": "E2E thermal process paper",
                    "content": "thermal performance with line compatibility and cost considerations",
                }
            ],
        },
        headers={"Idempotency-Key": f"e2e-ingest-{uuid4().hex[:6]}"},
    )
    assert ingest_resp.status_code == 200

    query_resp = client.post(
        "/api/v1/query",
        json={
            "query_text": "thermal process cost",
            "expected_source_refs": ["PAPER-001"],
            "top_k": 10,
            "page_size": 5,
        },
    )
    assert query_resp.status_code == 200
    query_results = query_resp.get_json()["results"]

    evidence_resp = client.post("/api/v1/evidence", json={"claim_text": "route is manufacturable"})
    assert evidence_resp.status_code == 200
    evidence_bundle = evidence_resp.get_json()["evidence_bundle"]

    routes_resp = client.post(
        "/api/v1/routes/generate",
        json={"objective": "improve thermal and manufacturability", "min_routes": 3},
    )
    assert routes_resp.status_code == 200
    routes = routes_resp.get_json()["route_candidates"]

    score_resp = client.post(
        "/api/v1/score",
        json={
            "route_candidates": routes,
            "constraints": {"target_unit_cost": 1.2},
            "evidence_bundle": evidence_bundle,
            "expected_total": 70.0,
            "tolerance": 50.0,
        },
    )
    assert score_resp.status_code == 200
    score_body = score_resp.get_json()
    assert score_body["decision"] in {"recommend", "supplementary_validation", "not_recommended"}

    proposal_resp = client.post(
        "/api/v1/proposals",
        json={
            "proposal_id": proposal_id,
            "objective": "improve thermal and manufacturability",
            "score_result": score_body,
            "evidence_bundle": evidence_bundle,
        },
        headers={"Idempotency-Key": f"e2e-proposal-{uuid4().hex[:6]}"},
    )
    assert proposal_resp.status_code == 200

    feedback_resp = client.post(
        "/api/v1/feedback",
        json={
            "proposal_id": proposal_id,
            "review_id": f"R-e2e-{uuid4().hex[:6]}",
            "adopted": False,
            "reason": "need more validation on manufacturing risk",
            "stage_result": "hold",
        },
        headers={"Idempotency-Key": f"e2e-feedback-{uuid4().hex[:6]}"},
    )
    assert feedback_resp.status_code == 200

    acceptance_run_resp = client.post("/api/v1/metrics/acceptance/run", json={"days": 30})
    assert acceptance_run_resp.status_code == 200
    report = acceptance_run_resp.get_json()["report"]
    assert "checks" in report
