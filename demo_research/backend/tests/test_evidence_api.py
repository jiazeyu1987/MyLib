def test_evidence_strict_mode_returns_422_when_coverage_low(client):
    response = client.post(
        "/api/v1/evidence",
        json={
            "claim_text": "this phrase should not match seeded docs xyzxyzxyz",
            "source_types": ["not_exists_type"],
            "strict_mode": True,
            "min_coverage": 0.8,
        },
    )
    assert response.status_code == 422
    body = response.get_json()
    assert body["error"]["code"] == "E3001"
