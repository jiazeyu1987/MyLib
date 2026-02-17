from __future__ import annotations


def test_qdrant_backend_unreachable_falls_back_to_local(client, monkeypatch):
    monkeypatch.setenv("VECTOR_BACKEND", "qdrant")
    monkeypatch.setenv("QDRANT_URL", "http://127.0.0.1:9")

    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "paper",
            "documents": [
                {
                    "source_id": "PAPER-QDRANT-FALLBACK-001",
                    "source_type": "paper",
                    "source_format": "text",
                    "title": "qdrant fallback document",
                    "summary": "fallback should still return semantic results",
                    "content": "fallback should still return semantic results with local chunks",
                    "url_or_ref": "kb://paper/qdrant/fallback/1",
                }
            ],
        },
        headers={"Idempotency-Key": "qdrant-fallback-ingest-001"},
    )
    assert ingest_resp.status_code == 200

    query_resp = client.post(
        "/api/v1/query",
        json={
            "query_text": "semantic fallback local chunks",
            "source_types": ["paper"],
            "top_k": 10,
            "page_size": 5,
        },
    )
    assert query_resp.status_code == 200
    body = query_resp.get_json()
    assert len(body.get("results") or []) >= 1
