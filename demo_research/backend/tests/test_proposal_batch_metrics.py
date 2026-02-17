from __future__ import annotations

from uuid import uuid4


def _score_payload() -> dict:
    return {
        "route_scores": [
            {
                "route_code": "R1",
                "route_name": "Route Alpha",
                "route_desc": "high thermal and manufacturable route",
                "sub_scores": {
                    "technical_feasibility": 82,
                    "manufacturability": 78,
                    "cost_feasibility": 74,
                    "differentiation": 71,
                    "strategic_fit": 76,
                },
                "total_score": 78.4,
                "adjusted_total": 77.9,
                "decision": "recommend",
                "gate_hits": [],
                "key_experiments": ["DOE process window validation"],
                "model_version": "score-v1.3",
            }
        ],
        "best_route": "R1",
        "decision": "recommend",
        "total_score": 78.4,
        "adjusted_total": 77.9,
        "model_version": "score-v1.3",
    }


def _evidence_bundle() -> list[dict]:
    return [
        {"source_id": "PAPER-001", "snippet": "thermal improvement evidence", "date": "2026-01-01", "confidence": 0.9, "relevance_score": 0.88},
        {"source_id": "PATENT-001", "snippet": "process window claim evidence", "date": "2026-01-02", "confidence": 0.86, "relevance_score": 0.86},
        {"source_id": "COMP-001", "snippet": "competitor benchmark evidence", "date": "2026-01-03", "confidence": 0.82, "relevance_score": 0.81},
        {"source_id": "PEER-001", "snippet": "peer roadmap evidence", "date": "2026-01-04", "confidence": 0.8, "relevance_score": 0.8},
        {"source_id": "STD-001", "snippet": "test method repeatability evidence", "date": "2026-01-05", "confidence": 0.78, "relevance_score": 0.79},
    ]


def test_proposal_batch_success_and_template_completeness(client):
    total = 20
    success = 0
    completeness_values = []
    for idx in range(total):
        proposal_id = f"P-fr6-batch-{idx}-{uuid4().hex[:6]}"
        resp = client.post(
            "/api/v1/proposals",
            json={
                "proposal_id": proposal_id,
                "objective": "batch validation for FR6",
                "constraints": {"target_unit_cost": 1.2, "timeline_month": 6},
                "score_result": _score_payload(),
                "evidence_bundle": _evidence_bundle(),
            },
            headers={"Idempotency-Key": f"fr6-batch-{idx}-{uuid4().hex[:6]}"},
        )
        if resp.status_code == 200:
            body = resp.get_json()
            if body.get("status") == "success":
                success += 1
            completeness_values.append(float(body.get("template_completeness") or 0.0))

    success_rate = success / total
    completeness_avg = sum(completeness_values) / max(1, len(completeness_values))
    assert success_rate >= 0.98
    assert completeness_avg >= 0.98
