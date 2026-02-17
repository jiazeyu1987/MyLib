def test_ingest_requires_idempotency_key(client):
    response = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "paper",
            "documents": [{"source_format": "text", "title": "a", "content": "b"}],
        },
    )
    assert response.status_code == 400
    body = response.get_json()
    assert body["error"]["code"] == "E0001"


def test_ingest_replay_and_conflict(client):
    headers = {"Idempotency-Key": "idem-test-1"}
    payload = {
        "source_type": "paper",
        "documents": [{"source_format": "text", "title": "a", "content": "b"}],
    }
    first = client.post("/api/v1/ingest/jobs", json=payload, headers=headers)
    assert first.status_code == 200
    body1 = first.get_json()

    replay = client.post("/api/v1/ingest/jobs", json=payload, headers=headers)
    assert replay.status_code == 200
    body2 = replay.get_json()
    assert body1["job_id"] == body2["job_id"]

    conflict_payload = {
        "source_type": "paper",
        "documents": [{"source_format": "text", "title": "changed", "content": "b"}],
    }
    conflict = client.post("/api/v1/ingest/jobs", json=conflict_payload, headers=headers)
    assert conflict.status_code == 409
    assert conflict.get_json()["error"]["code"] == "E0003"
