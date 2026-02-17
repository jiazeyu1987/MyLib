def test_nfr5_new_source_type_adapter_compatibility(client):
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "new_source_adapter",
            "documents": [
                {
                    "source_format": "text",
                    "title": "adapter doc",
                    "content": "new source payload for extensibility test",
                    "url_or_ref": "adapter://doc-1",
                }
            ],
        },
        headers={"Idempotency-Key": "nfr5-ext-1"},
    )
    assert ingest_resp.status_code == 200

    query_resp = client.post("/api/v1/query", json={"query_text": "adapter extensibility", "top_k": 5})
    assert query_resp.status_code == 200
    body = query_resp.get_json()
    assert "results" in body
    assert "retrieval_mode" in body
