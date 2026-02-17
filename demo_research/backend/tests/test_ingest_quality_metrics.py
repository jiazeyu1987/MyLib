from app.models import IngestJob


def test_ingest_quality_metrics_reflect_in_summary(client):
    ingest_payload = {
        "source_type": "paper",
        "documents": [
            {"source_format": "text", "title": "dup-doc", "summary": "same", "content": "same"},
            {"source_format": "text", "title": "dup-doc", "summary": "same", "content": "same"},
        ],
    }
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json=ingest_payload,
        headers={"Idempotency-Key": "ingest-quality-1"},
    )
    assert ingest_resp.status_code == 200
    body = ingest_resp.get_json()
    assert "dedupe_accuracy" in body
    assert body["completeness_rate"] >= 0.0

    metrics_resp = client.get("/api/v1/metrics/summary?days=30")
    assert metrics_resp.status_code == 200
    summary = metrics_resp.get_json()["summary"]
    assert summary["ingest_completeness_rate_avg"] is not None
    assert summary["ingest_dedupe_accuracy_avg"] is not None


def test_ingest_job_latency_within_target(client):
    ingest_resp = client.post(
        "/api/v1/ingest/jobs",
        json={
            "source_type": "paper",
            "documents": [
                {"source_format": "text", "title": "latency-doc-1", "summary": "a", "content": "a"},
                {"source_format": "text", "title": "latency-doc-2", "summary": "b", "content": "b"},
            ],
        },
        headers={"Idempotency-Key": "ingest-latency-1"},
    )
    assert ingest_resp.status_code == 200
    job_id = ingest_resp.get_json()["job_id"]
    with client.application.app_context():
        row = IngestJob.query.filter_by(job_id=job_id).first()
        assert row is not None
        assert row.started_at is not None
        assert row.finished_at is not None
        latency_seconds = (row.finished_at - row.started_at).total_seconds()
        # FR-1 target is P95 <= 30 minutes; single case should be well below this bound.
        assert latency_seconds <= 30 * 60
