from app.models import DocumentChunk


def test_ingest_builds_document_chunks_and_query_uses_chunk_vector_mode(client, app):
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "paper",
            "documents": [
                {
                    "source_id": "PAPER-CHUNK-001",
                    "source_type": "paper",
                    "source_format": "text",
                    "title": "chunk retrieval thermal route",
                    "content": (
                        "high thermal conductivity route with manufacturability evidence "
                        "and patent barrier notes. " * 20
                    ),
                    "url_or_ref": "manual://chunk-test",
                    "published_at": "2026-02-17",
                    "confidence": 0.9,
                }
            ],
        },
        headers={"Idempotency-Key": "chunk-ingest-test-1"},
    )
    assert ingest_resp.status_code == 200

    with app.app_context():
        assert DocumentChunk.query.count() >= 1

    query_resp = client.post(
        "/api/v1/query",
        json={"query_text": "thermal conductivity manufacturability evidence", "source_types": ["paper"], "top_k": 10, "page_size": 5},
    )
    assert query_resp.status_code == 200
    body = query_resp.get_json()
    assert body["retrieval_mode"] in {"chunk_vector_semantic", "vector_semantic"}
    assert len(body["results"]) >= 1
