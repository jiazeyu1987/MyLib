from app.services.query_service import _keyword_score, _term_tokens


def test_term_tokens_ignore_numeric_suffix_noise():
    tokens = _term_tokens("patent barrier and ft o risk review #19")
    assert "19" not in tokens
    assert "fto" in tokens


def test_keyword_score_uses_token_overlap_instead_of_substring():
    loose = _keyword_score("ft", "patent title", "contains fto term", 0.8, 10)
    exact = _keyword_score("fto", "patent title", "contains fto term", 0.8, 10)
    assert exact > loose


def test_query_intent_rerank_and_noise_suppression(client):
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "patent",
            "documents": [
                {
                    "source_id": "PATENT-004",
                    "source_type": "patent",
                    "source_format": "text",
                    "title": "patent sample document 4",
                    "summary": "T4_patent_fto evidence with patent barrier and fto risk controls",
                    "content": "T4_patent_fto claim scope and freedom to operate analysis",
                    "url_or_ref": "https://example.com/patent-004",
                    "published_at": "2026-02-14",
                    "language": "en",
                    "confidence": 0.84,
                },
                {
                    "source_id": "PATENT-EXT-000004",
                    "source_type": "patent",
                    "source_format": "text",
                    "title": "patent external signal 4",
                    "summary": "generic patent incremental signal with route and process",
                    "content": "external patent feed",
                    "url_or_ref": "https://external.mock/patent/4",
                    "published_at": "2026-02-14",
                    "language": "en",
                    "confidence": 0.9,
                },
                {
                    "source_id": "NOISE-PT-001",
                    "source_type": "patent",
                    "source_format": "text",
                    "title": "noise patent sample",
                    "summary": "random noise text with patent risk words",
                    "content": "noise",
                    "url_or_ref": "https://example.com/noise-pt-001",
                    "published_at": "2026-02-14",
                    "language": "en",
                    "confidence": 0.95,
                },
            ],
        },
        headers={"Idempotency-Key": "pytest-query-rerank-1"},
    )
    assert ingest_resp.status_code == 200

    query_resp = client.post(
        "/api/v1/query",
        json={
            "query_text": "patent barrier and ft o risk review #4",
            "source_types": ["patent"],
            "time_window": "24m",
            "top_k": 10,
            "page_size": 5,
        },
    )
    assert query_resp.status_code == 200
    body = query_resp.get_json()
    top5_refs = [row["source_ref"] for row in body["results"][:5]]
    assert "PATENT-004" in top5_refs
    assert "NOISE-PT-001" not in top5_refs
