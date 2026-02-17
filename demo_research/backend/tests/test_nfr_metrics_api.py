import json
import subprocess
import sys
from pathlib import Path


def test_trace_and_span_headers_and_payload(client):
    resp = client.post("/api/v1/query", json={"query_text": "thermal", "top_k": 5, "page_size": 5})
    assert resp.status_code == 200
    body = resp.get_json()
    assert "trace_id" in body and body["trace_id"]
    assert "span_id" in body and body["span_id"]
    assert resp.headers.get("X-Trace-Id")
    assert resp.headers.get("X-Span-Id")


def test_nfr_metrics_endpoints(client):
    # Generate activity for summaries.
    client.post("/api/v1/query", json={"query_text": "thermal", "top_k": 10, "page_size": 5})
    client.post("/api/v1/trend", json={"topic": "thermal", "time_window": "12m"})

    perf_resp = client.get("/api/v1/metrics/nfr/performance?days=30")
    assert perf_resp.status_code == 200
    perf = perf_resp.get_json()["summary"]
    assert "query_p95_ms" in perf
    assert "trend_p95_ms" in perf

    stability_resp = client.get("/api/v1/metrics/nfr/stability?days=30")
    assert stability_resp.status_code == 200
    stability = stability_resp.get_json()["summary"]
    assert "availability_rate" in stability
    assert "retry_success_rate" in stability

    obs_resp = client.get("/api/v1/metrics/observability/summary?days=30")
    assert obs_resp.status_code == 200
    obs = obs_resp.get_json()["summary"]
    assert "trace_coverage" in obs
    assert "span_coverage" in obs
    assert "error_code_coverage" in obs

    cost_resp = client.get("/api/v1/metrics/cost/summary?days=30")
    assert cost_resp.status_code == 200
    cost = cost_resp.get_json()["summary"]
    assert "total_cost" in cost
    assert "degrade_level" in cost

    prom_resp = client.get("/api/v1/metrics/prometheus")
    assert prom_resp.status_code == 200
    assert b"rnd_api_request_total" in prom_resp.data


def test_stability_monthly_report_endpoint(client):
    client.post("/api/v1/query", json={"query_text": "stability monthly"})
    resp = client.get("/api/v1/metrics/nfr/stability/monthly?days=30&consecutive_failure_threshold=3")
    assert resp.status_code == 200
    body = resp.get_json()
    assert "report" in body
    report = body["report"]
    assert "manual_takeover_required" in report
    assert "longest_failure_streak" in report

    real_only_resp = client.get(
        "/api/v1/metrics/nfr/stability/monthly?days=30&consecutive_failure_threshold=3&real_only=1"
    )
    assert real_only_resp.status_code == 200
    real_report = real_only_resp.get_json()["report"]
    assert real_report["data_source"] == "real_only"


def test_nfr_benchmark_report_contains_required_checks():
    backend_root = Path(__file__).resolve().parents[1]
    out = backend_root / "data" / "reports" / "nfr_pytest_smoke.json"
    cmd = [
        sys.executable,
        "scripts/run_nfr_benchmark.py",
        "--query-requests",
        "6",
        "--trend-requests",
        "4",
        "--proposal-requests",
        "2",
        "--trend-batch-runs",
        "1",
        "--trend-batch-topics",
        "100",
        "--concurrency",
        "2",
        "--output",
        str(out),
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 0
    payload = json.loads(out.read_text(encoding="utf-8"))
    checks = payload.get("checks", {})
    assert "query_p95_ok" in checks
    assert "proposal_p95_ok" in checks
    assert "trend_batch_p95_ok" in checks
