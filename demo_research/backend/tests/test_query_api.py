def test_query_supports_pagination_and_cursor(client):
    first = client.post(
        "/api/v1/query",
        json={
            "query_text": "thermal",
            "page": 1,
            "page_size": 2,
            "top_k": 20,
        },
    )
    assert first.status_code == 200
    body1 = first.get_json()
    assert body1["page_size"] == 2
    assert len(body1["results"]) <= 2
    assert "retrieval_mode" in body1
    if body1["results"]:
        first = body1["results"][0]
        assert "author" in first
        assert "freshness_days" in first
        assert isinstance(first["freshness_days"], int)

    if body1.get("next_cursor"):
        second = client.post(
            "/api/v1/query",
            json={
                "query_text": "thermal",
                "cursor": body1["next_cursor"],
                "page_size": 2,
                "top_k": 20,
            },
        )
        assert second.status_code == 200
        body2 = second.get_json()
        assert body2["page_size"] == 2


def test_query_can_fallback_to_keyword_mode(client):
    response = client.post(
        "/api/v1/query",
        json={
            "query_text": "thermal",
            "force_keyword_fallback": True,
        },
    )
    assert response.status_code == 200
    body = response.get_json()
    assert body["retrieval_mode"] == "keyword_fallback"


def test_query_top5_relevance_with_expected_refs(client):
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "paper",
            "documents": [
                {
                    "source_id": "PAPER-FR2-TOP5-001",
                    "source_type": "paper",
                    "source_format": "text",
                    "title": "FR2 top5 thermal marker paper",
                    "summary": "fr2hitmarker2026 thermal route manufacturability evidence",
                    "content": "fr2hitmarker2026 thermal route manufacturability evidence",
                    "url_or_ref": "kb://paper/fr2/top5/1",
                },
                {
                    "source_id": "PATENT-FR2-TOP5-001",
                    "source_type": "patent",
                    "source_format": "text",
                    "title": "FR2 top5 patent marker",
                    "summary": "fr2hitmarker2026 patent claim and process window details",
                    "content": "fr2hitmarker2026 patent claim and process window details",
                    "url_or_ref": "kb://patent/fr2/top5/1",
                },
            ],
        },
        headers={"Idempotency-Key": "fr2-top5-ingest-001"},
    )
    assert ingest_resp.status_code == 200

    paper_query_resp = client.post(
        "/api/v1/query",
        json={
            "query_text": "fr2hitmarker2026 thermal manufacturability",
            "source_types": ["paper"],
            "top_k": 10,
            "page_size": 5,
            "expected_source_refs": ["PAPER-FR2-TOP5-001"],
        },
    )
    assert paper_query_resp.status_code == 200
    paper_body = paper_query_resp.get_json()
    paper_top_refs = [item.get("source_ref") for item in paper_body.get("results", [])[:5]]
    assert "PAPER-FR2-TOP5-001" in paper_top_refs

    patent_query_resp = client.post(
        "/api/v1/query",
        json={
            "query_text": "fr2hitmarker2026 patent claim process window",
            "source_types": ["patent"],
            "top_k": 10,
            "page_size": 5,
            "expected_source_refs": ["PATENT-FR2-TOP5-001"],
        },
    )
    assert patent_query_resp.status_code == 200
    patent_body = patent_query_resp.get_json()
    patent_top_refs = [item.get("source_ref") for item in patent_body.get("results", [])[:5]]
    assert "PATENT-FR2-TOP5-001" in patent_top_refs


def test_query_result_contains_author_and_freshness_days(client):
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "paper",
            "documents": [
                {
                    "source_id": "PAPER-AUTHOR-001",
                    "source_type": "paper",
                    "source_format": "text",
                    "title": "author metadata paper",
                    "summary": "author metadata and freshness days should be visible",
                    "content": "author metadata and freshness days should be visible",
                    "author": "Alice Researcher",
                    "url_or_ref": "kb://paper/author/001",
                    "published_at": "2026-02-01",
                }
            ],
        },
        headers={"Idempotency-Key": "query-author-ingest-001"},
    )
    assert ingest_resp.status_code == 200

    query_resp = client.post(
        "/api/v1/query",
        json={
            "query_text": "author metadata paper",
            "source_types": ["paper"],
            "top_k": 10,
            "page_size": 5,
        },
    )
    assert query_resp.status_code == 200
    items = query_resp.get_json()["results"]
    target = next((item for item in items if item.get("source_ref") == "PAPER-AUTHOR-001"), None)
    assert target is not None
    assert target.get("author") == "Alice Researcher"
    assert isinstance(target.get("freshness_days"), int)
