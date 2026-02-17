def test_external_ingest_run_and_metrics(client):
    run_resp = client.post(
        "/api/v1/external/ingest/run",
        json={
            "sources": [
                "paper",
                "patent",
                "competitor",
                "peer",
                "supply_chain",
                "standard",
                "market",
            ],
            "time_window": "24m",
            "trigger_source": "pytest",
        },
        headers={"X-User-Role": "intel_analyst"},
    )
    assert run_resp.status_code == 200
    body = run_resp.get_json()
    report = body["report"]
    assert report["status"] in {"success", "partial"}
    assert len(report["source_reports"]) >= 1

    runs_resp = client.get("/api/v1/external/ingest/runs?limit=5")
    assert runs_resp.status_code == 200
    runs_body = runs_resp.get_json()
    assert runs_body["count"] >= 1

    metrics_resp = client.get("/api/v1/metrics/external/ingest/summary?days=30")
    assert metrics_resp.status_code == 200
    summary = metrics_resp.get_json()["summary"]
    assert summary["runs_total"] >= 1
    assert "volume_by_source" in summary
    for source_type in ["paper", "patent", "competitor", "peer", "supply_chain", "standard", "market"]:
        assert source_type in summary["volume_by_source"]


def test_external_ingest_task_queue_path(client):
    submit_resp = client.post(
        "/api/v1/tasks/submit",
        json={
            "task_type": "external_ingest",
            "payload": {
                "sources": ["paper", "patent"],
                "time_window": "12m",
                "trigger_source": "pytest-queue",
            },
            "max_retries": 1,
        },
    )
    assert submit_resp.status_code == 200
    task_id = submit_resp.get_json()["task"]["task_id"]

    run_resp = client.post("/api/v1/tasks/worker/run", json={"limit": 10}, headers={"X-User-Role": "product_owner"})
    assert run_resp.status_code == 200

    task_resp = client.get(f"/api/v1/tasks/{task_id}")
    assert task_resp.status_code == 200
    task = task_resp.get_json()["task"]
    assert task["task_type"] == "external_ingest"
    assert task["status"] in {"success", "failed", "retrying"}
