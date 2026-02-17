def test_task_queue_submit_and_worker_run(client):
    submit_resp = client.post(
        "/api/v1/tasks/submit",
        json={
            "task_type": "trend_weekly",
            "payload": {"topics": ["thermal"], "time_window": "12m"},
            "max_retries": 1,
        },
    )
    assert submit_resp.status_code == 200
    task_id = submit_resp.get_json()["task"]["task_id"]

    run_resp = client.post("/api/v1/tasks/worker/run", json={"limit": 10}, headers={"X-User-Role": "product_owner"})
    assert run_resp.status_code == 200
    stats = run_resp.get_json()["stats"]
    assert stats["picked"] >= 1

    task_resp = client.get(f"/api/v1/tasks/{task_id}")
    assert task_resp.status_code == 200
    status = task_resp.get_json()["task"]["status"]
    assert status in {"success", "failed", "retrying"}


def test_task_queue_acceptance_pipeline_task(client):
    submit_resp = client.post(
        "/api/v1/tasks/submit",
        json={
            "task_type": "acceptance_pipeline",
            "payload": {"days": 30, "triggered_by": "pytest-queue"},
            "max_retries": 1,
        },
    )
    assert submit_resp.status_code == 200
    task_id = submit_resp.get_json()["task"]["task_id"]

    client.post("/api/v1/tasks/worker/run", json={"limit": 10}, headers={"X-User-Role": "product_owner"})
    task_resp = client.get(f"/api/v1/tasks/{task_id}")
    assert task_resp.status_code == 200
    task = task_resp.get_json()["task"]
    assert task["task_type"] == "acceptance_pipeline"
    assert task["status"] in {"success", "failed", "retrying"}
