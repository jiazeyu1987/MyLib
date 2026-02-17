def test_metrics_summary_endpoint(client):
    query_resp = client.post(
        "/api/v1/query",
        json={
            "query_text": "thermal",
            "expected_source_refs": ["PAPER-001"],
            "top_k": 10,
            "page_size": 5,
        },
    )
    assert query_resp.status_code == 200

    metrics_resp = client.get("/api/v1/metrics/summary?days=30")
    assert metrics_resp.status_code == 200
    body = metrics_resp.get_json()
    assert "summary" in body
    assert "queries_total" in body["summary"]


def test_metrics_acceptance_endpoint(client):
    metrics_resp = client.get("/api/v1/metrics/acceptance?days=30")
    assert metrics_resp.status_code == 200
    body = metrics_resp.get_json()
    report = body["report"]
    assert "overall_status" in report
    assert "checks" in report
    assert isinstance(report["checks"], list)


def test_metrics_acceptance_run_endpoint(client):
    run_resp = client.post(
        "/api/v1/metrics/acceptance/run",
        json={
            "days": 30,
            "app_version": "mvp-test-1.0.0",
            "environment": "test",
            "dataset_snapshot_id": "snapshot-001",
            "triggered_by": "pytest",
        },
    )
    assert run_resp.status_code == 200
    body = run_resp.get_json()
    assert "report_id" in body
    assert "executed_cases" in body
    assert body["executed_cases"]["query_cases"] >= 1
    assert body["run_context"]["app_version"] == "mvp-test-1.0.0"
    assert body["run_context"]["environment"] == "test"
    assert body["run_context"]["triggered_by"] == "pytest"
    assert body["dataset"]["dataset_snapshot_id"] == "snapshot-001"
    assert body["dataset"]["dataset_checksum"]


def test_metrics_acceptance_history_endpoint(client):
    first_run = client.post(
        "/api/v1/metrics/acceptance/run",
        json={"days": 30, "triggered_by": "history-test"},
    )
    assert first_run.status_code == 200
    report_id = first_run.get_json()["report_id"]

    history_resp = client.get("/api/v1/metrics/acceptance/history?limit=5")
    assert history_resp.status_code == 200
    body = history_resp.get_json()
    assert "items" in body
    assert body["count"] >= 1
    assert any(item["report_id"] == report_id for item in body["items"])


def test_metrics_nfr_and_observability_endpoints(client):
    client.post("/api/v1/query", json={"query_text": "thermal"})
    client.post("/api/v1/trend", json={"topic": "thermal", "time_window": "12m"})
    client.post(
        "/api/v1/proposals",
        json={
            "proposal_id": "P-metrics-cost-1",
            "objective": "metrics cost",
            "score_result": {
                "decision": "supplementary_validation",
                "total_score": 66.0,
                "adjusted_total": 64.0,
                "route_scores": [],
            },
            "evidence_bundle": [{"source_id": "SRC-1", "snippet": "evidence"} for _ in range(5)],
        },
        headers={"Idempotency-Key": "metrics-cost-proposal-key"},
    )

    perf_resp = client.get("/api/v1/metrics/nfr/performance?days=30")
    assert perf_resp.status_code == 200
    assert "summary" in perf_resp.get_json()

    stability_resp = client.get("/api/v1/metrics/nfr/stability?days=30")
    assert stability_resp.status_code == 200
    assert "summary" in stability_resp.get_json()

    obs_resp = client.get("/api/v1/metrics/observability/summary?days=30")
    assert obs_resp.status_code == 200
    obs = obs_resp.get_json()["summary"]
    assert obs["trace_coverage"] is not None
    assert obs["span_coverage"] is not None

    obs_alert_resp = client.get("/api/v1/metrics/observability/alerts?days=30&limit=10")
    assert obs_alert_resp.status_code == 200
    assert "items" in obs_alert_resp.get_json()

    cost_resp = client.get("/api/v1/metrics/cost/summary?days=30")
    assert cost_resp.status_code == 200
    cost = cost_resp.get_json()["summary"]
    assert "proposal_cost_top" in cost

    cost_alert_resp = client.get("/api/v1/metrics/cost/alerts?days=30&limit=10")
    assert cost_alert_resp.status_code == 200
    assert "items" in cost_alert_resp.get_json()


def test_metrics_dedupe_and_kpi_go_no_go_endpoints(client):
    dedupe_eval_resp = client.post("/api/v1/metrics/dedupe/evaluate", json={})
    assert dedupe_eval_resp.status_code == 200
    dedupe_body = dedupe_eval_resp.get_json()
    assert "run_id" in dedupe_body
    assert "metrics" in dedupe_body

    dedupe_summary_resp = client.get("/api/v1/metrics/dedupe/summary?days=30")
    assert dedupe_summary_resp.status_code == 200
    assert "summary" in dedupe_summary_resp.get_json()

    # Submit KPI measurements to satisfy sample and target checks.
    for kpi_id, value, sample in [
        ("K1", 5.5, 12),
        ("K2", 1.8, 12),
        ("K3", 0.7, 25),
        ("K4", 0.2, 12),
        ("K6", 8.5, 20),
    ]:
        row_resp = client.post(
            "/api/v1/metrics/kpi/measurements",
            json={"kpi_id": kpi_id, "value": value, "sample_size": sample, "source": "pytest"},
        )
        assert row_resp.status_code == 200

    baseline_resp = client.post(
        "/api/v1/metrics/kpi/baseline/freeze",
        json={
            "snapshot_id": "baseline-pytest-1",
            "approved_by": ["pm", "de"],
            "status": "frozen",
        },
    )
    assert baseline_resp.status_code == 200
    assert baseline_resp.get_json()["baseline"]["snapshot_id"] == "baseline-pytest-1"

    latest_baseline_resp = client.get("/api/v1/metrics/kpi/baseline/latest")
    assert latest_baseline_resp.status_code == 200
    assert latest_baseline_resp.get_json()["baseline"] is not None

    go_resp = client.post(
        "/api/v1/metrics/go-no-go/evaluate",
        json={
            "report_id": "gonogo-pytest-1",
            "hard_gate_ok": True,
            "signoff": {"business_owner": True, "rnd_owner": True, "process_owner": True},
            "window_days": 90,
        },
    )
    assert go_resp.status_code == 200
    assert go_resp.get_json()["status"] in {"go", "no-go"}

    history_resp = client.get("/api/v1/metrics/go-no-go/history?limit=5")
    assert history_resp.status_code == 200
    assert history_resp.get_json()["count"] >= 1
