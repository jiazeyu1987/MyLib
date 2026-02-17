from __future__ import annotations


def test_patent_intel_extraction_and_query(client):
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "patent",
            "documents": [
                {
                    "source_id": "PATENT-INTEL-001",
                    "source_type": "patent",
                    "source_format": "text",
                    "title": "US2026123456A1 Thermal Interface Material Patent",
                    "summary": "Granted patent with broad claim scope and potential infringement risk for mass production.",
                    "content": "Assignee: Demo Materials Inc. granted claim coverage on hybrid filler architecture.",
                    "url_or_ref": "https://patents.example.com/US2026123456A1",
                    "patent_family_id": "FAM-2026123",
                    "legal_events": [
                        {
                            "event_type": "application",
                            "event_date": "2025-04-01",
                            "status": "pending",
                            "detail": "application filed",
                            "event_source": "mock_upstream",
                        },
                        {
                            "event_type": "grant",
                            "event_date": "2026-01-20",
                            "status": "granted",
                            "detail": "granted with 18 claims",
                            "event_source": "mock_upstream",
                        },
                    ],
                }
            ],
        },
        headers={"Idempotency-Key": "patent-intel-ingest-001"},
    )
    assert ingest_resp.status_code == 200

    intel_resp = client.get(
        "/api/v1/external/patent/intel?limit=20",
        headers={"X-User-Role": "intel_analyst"},
    )
    assert intel_resp.status_code == 200
    body = intel_resp.get_json()
    assert body["count"] >= 1
    hit = next((item for item in body["items"] if item.get("source_id") == "PATENT-INTEL-001"), None)
    assert hit is not None
    assert hit["patent_number"] is not None
    assert hit["patent_family_id"] == "FAM-2026123"
    assert hit["family_id_source"] == "explicit"
    assert hit["legal_events_count"] >= 2
    assert hit["legal_status"] in {"granted", "pending", "expired", "withdrawn", "unknown"}
    assert hit["fto_risk_level"] in {"low", "medium", "high"}

    events_resp = client.get(
        "/api/v1/external/patent/intel/events?source_id=PATENT-INTEL-001&limit=20",
        headers={"X-User-Role": "intel_analyst"},
    )
    assert events_resp.status_code == 200
    events_body = events_resp.get_json()
    assert events_body["count"] >= 2
    assert any(item["event_type"] == "grant" for item in events_body["items"])

    summary_resp = client.get(
        "/api/v1/external/patent/intel/summary?days=365",
        headers={"X-User-Role": "intel_analyst"},
    )
    assert summary_resp.status_code == 200
    summary = summary_resp.get_json()["summary"]
    assert summary["records"] >= 1
    assert "family_coverage_rate" in summary
    assert "explicit_family_coverage_rate" in summary
    assert "legal_event_coverage_rate" in summary
    assert "legal_status_distribution" in summary

    metrics_summary_resp = client.get("/api/v1/metrics/external/patent/summary?days=365")
    assert metrics_summary_resp.status_code == 200
    metrics_summary = metrics_summary_resp.get_json()["summary"]
    assert metrics_summary["records"] >= 1
