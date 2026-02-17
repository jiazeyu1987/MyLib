from __future__ import annotations

import argparse
import json
import statistics
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from urllib import error as urllib_error
from urllib import request as urllib_request
from uuid import uuid4

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.observability_service import get_performance_summary, get_stability_summary
from app.services.time_utils import utc_iso
from werkzeug.serving import make_server


def _p95(values: list[int]) -> int:
    if not values:
        return 0
    sorted_values = sorted(values)
    idx = max(0, int(len(sorted_values) * 0.95) - 1)
    return int(sorted_values[idx])


def _http_request_json(
    *,
    method: str,
    base_url: str,
    path: str,
    payload: dict | None = None,
    timeout_sec: float = 15.0,
    headers: dict | None = None,
) -> tuple[int, dict]:
    url = f"{base_url.rstrip('/')}{path}"
    body = None
    req_headers = {"Content-Type": "application/json"}
    if isinstance(headers, dict):
        for key, value in headers.items():
            if key and value is not None:
                req_headers[str(key)] = str(value)
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
    req = urllib_request.Request(url=url, data=body, method=method.upper(), headers=req_headers)
    try:
        with urllib_request.urlopen(req, timeout=max(1.0, timeout_sec)) as resp:
            status = int(resp.status)
            raw = resp.read().decode("utf-8", errors="replace")
            data = json.loads(raw) if raw else {}
            return status, data if isinstance(data, dict) else {}
    except urllib_error.HTTPError as exc:
        status = int(exc.code or 500)
        raw = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        try:
            data = json.loads(raw) if raw else {}
        except Exception:
            data = {}
        return status, data if isinstance(data, dict) else {}
    except Exception:
        return 500, {}


def _run_query_once_test_client(app, idx: int) -> tuple[int, int]:
    started = time.perf_counter()
    with app.test_client() as client:
        resp = client.post(
            "/api/v1/query",
            json={
                "query_text": f"thermal benchmark {idx}",
                "top_k": 20,
                "page_size": 10,
            },
        )
        status = int(resp.status_code)
    latency = int((time.perf_counter() - started) * 1000)
    return latency, status


def _run_query_once_http(base_url: str, idx: int, timeout_sec: float) -> tuple[int, int]:
    started = time.perf_counter()
    status, _ = _http_request_json(
        method="POST",
        base_url=base_url,
        path="/api/v1/query",
        payload={
            "query_text": f"thermal benchmark {idx}",
            "top_k": 20,
            "page_size": 10,
        },
        timeout_sec=timeout_sec,
    )
    latency = int((time.perf_counter() - started) * 1000)
    return latency, int(status)


def _run_trend_once_test_client(app, idx: int) -> tuple[int, int]:
    started = time.perf_counter()
    with app.test_client() as client:
        resp = client.post(
            "/api/v1/trend",
            json={"topic": "thermal", "time_window": "12m"},
        )
        status = int(resp.status_code)
    latency = int((time.perf_counter() - started) * 1000)
    return latency, status


def _run_trend_once_http(base_url: str, idx: int, timeout_sec: float) -> tuple[int, int]:
    started = time.perf_counter()
    status, _ = _http_request_json(
        method="POST",
        base_url=base_url,
        path="/api/v1/trend",
        payload={"topic": "thermal", "time_window": "12m"},
        timeout_sec=timeout_sec,
    )
    latency = int((time.perf_counter() - started) * 1000)
    return latency, int(status)


def _run_proposal_once_test_client(app, idx: int) -> tuple[int, int]:
    started = time.perf_counter()
    with app.test_client() as client:
        resp = client.post(
            "/api/v1/proposals",
            json={
                "proposal_id": f"P-NFR-{idx}",
                "objective": "nfr benchmark",
                "score_result": {
                    "decision": "supplementary_validation",
                    "total_score": 68.5,
                    "adjusted_total": 67.2,
                    "route_scores": [],
                },
                "evidence_bundle": [{"source_id": f"SRC-{i}", "snippet": "evidence"} for i in range(20)],
            },
            headers={"Idempotency-Key": f"nfr-proposal-{idx}"},
        )
        status = int(resp.status_code)
    latency = int((time.perf_counter() - started) * 1000)
    return latency, status


def _run_proposal_once_http(base_url: str, idx: int, timeout_sec: float) -> tuple[int, int]:
    started = time.perf_counter()
    status, _ = _http_request_json(
        method="POST",
        base_url=base_url,
        path="/api/v1/proposals",
        payload={
            "proposal_id": f"P-NFR-{idx}",
            "objective": "nfr benchmark",
            "score_result": {
                "decision": "supplementary_validation",
                "total_score": 68.5,
                "adjusted_total": 67.2,
                "route_scores": [],
            },
            "evidence_bundle": [{"source_id": f"SRC-{i}", "snippet": "evidence"} for i in range(20)],
        },
        timeout_sec=timeout_sec,
        headers={"Idempotency-Key": f"nfr-proposal-http-{idx}"},
    )
    latency = int((time.perf_counter() - started) * 1000)
    return latency, int(status)


def _run_trend_batch_once_test_client(app, idx: int, topic_count: int) -> tuple[int, int]:
    topics = [f"topic-{i}" for i in range(max(1, topic_count))]
    started = time.perf_counter()
    with app.test_client() as client:
        resp = client.post(
            "/api/v1/trend/weekly/run",
            json={"topics": topics, "time_window": "12m", "allow_fallback": True},
        )
        status = int(resp.status_code)
    latency = int((time.perf_counter() - started) * 1000)
    return latency, status


def _run_trend_batch_once_http(base_url: str, idx: int, topic_count: int, timeout_sec: float) -> tuple[int, int]:
    topics = [f"topic-{i}" for i in range(max(1, topic_count))]
    started = time.perf_counter()
    status, _ = _http_request_json(
        method="POST",
        base_url=base_url,
        path="/api/v1/trend/weekly/run",
        payload={"topics": topics, "time_window": "12m", "allow_fallback": True},
        timeout_sec=timeout_sec,
    )
    latency = int((time.perf_counter() - started) * 1000)
    return latency, int(status)


def _run_parallel(target, total: int, concurrency: int, worker):
    latencies: list[int] = []
    statuses: list[int] = []
    with ThreadPoolExecutor(max_workers=max(1, concurrency)) as executor:
        futures = [executor.submit(worker, target, idx) for idx in range(total)]
        for future in as_completed(futures):
            latency, status = future.result()
            latencies.append(latency)
            statuses.append(status)
    return latencies, statuses


def _fetch_observed_summary_http(
    base_url: str,
    *,
    timeout_sec: float = 15.0,
    performance_days: int = 1,
    stability_days: int = 1,
) -> tuple[dict, dict]:
    _, perf_payload = _http_request_json(
        method="GET",
        base_url=base_url,
        path=f"/api/v1/metrics/nfr/performance?days={max(1, int(performance_days))}",
        payload=None,
        timeout_sec=timeout_sec,
    )
    _, stability_payload = _http_request_json(
        method="GET",
        base_url=base_url,
        path=f"/api/v1/metrics/nfr/stability?days={max(1, int(stability_days))}",
        payload=None,
        timeout_sec=timeout_sec,
    )
    return dict(perf_payload.get("summary") or {}), dict(stability_payload.get("summary") or {})


class _LoopbackHttpServer:
    def __init__(self):
        self._app = create_app()
        self._httpd = make_server("127.0.0.1", 0, self._app)
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{int(self._httpd.server_port)}"

    def start(self) -> None:
        self._thread.start()
        time.sleep(0.2)

    def stop(self) -> None:
        try:
            self._httpd.shutdown()
        except Exception:
            pass
        try:
            self._httpd.server_close()
        except Exception:
            pass


def main() -> int:
    parser = argparse.ArgumentParser(description="Run NFR benchmark and emit JSON report.")
    parser.add_argument("--query-requests", type=int, default=120)
    parser.add_argument("--trend-requests", type=int, default=60)
    parser.add_argument("--proposal-requests", type=int, default=20)
    parser.add_argument("--trend-batch-runs", type=int, default=3)
    parser.add_argument("--trend-batch-topics", type=int, default=100)
    parser.add_argument("--concurrency", type=int, default=20)
    parser.add_argument(
        "--transport",
        type=str,
        default="test_client",
        choices=["test_client", "http_loopback", "http"],
        help="Benchmark transport mode.",
    )
    parser.add_argument(
        "--base-url",
        type=str,
        default="",
        help="Optional external service base URL, for example http://127.0.0.1:5000",
    )
    parser.add_argument("--http-timeout-sec", type=float, default=15.0)
    parser.add_argument(
        "--observed-performance-days",
        type=int,
        default=1,
        help="Window days for observed performance summary in report.",
    )
    parser.add_argument(
        "--observed-stability-days",
        type=int,
        default=1,
        help="Window days for observed stability summary in report.",
    )
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--query-p95-threshold-ms", type=int, default=5000)
    parser.add_argument("--proposal-p95-threshold-ms", type=int, default=600000)
    parser.add_argument("--trend-batch-p95-threshold-ms", type=int, default=1800000)
    parser.add_argument("--availability-threshold", type=float, default=0.99)
    parser.add_argument("--retry-success-threshold", type=float, default=0.98)
    args = parser.parse_args()

    transport = str(args.transport or "test_client")
    use_http = transport in {"http", "http_loopback"}
    loopback_server: _LoopbackHttpServer | None = None
    if use_http:
        try:
            if transport == "http":
                base_url = str(args.base_url).strip().rstrip("/")
                if not base_url:
                    raise SystemExit("--base-url is required when --transport=http")
            else:
                loopback_server = _LoopbackHttpServer()
                loopback_server.start()
                base_url = loopback_server.base_url
            q_lats, q_status = _run_parallel(
                target=base_url,
                total=max(1, args.query_requests),
                concurrency=max(1, args.concurrency),
                worker=lambda b, i: _run_query_once_http(b, i, args.http_timeout_sec),
            )
            t_lats, t_status = _run_parallel(
                target=base_url,
                total=max(1, args.trend_requests),
                concurrency=max(1, args.concurrency),
                worker=lambda b, i: _run_trend_once_http(b, i, args.http_timeout_sec),
            )
            p_lats, p_status = _run_parallel(
                target=base_url,
                total=max(1, args.proposal_requests),
                concurrency=max(1, args.concurrency),
                worker=lambda b, i: _run_proposal_once_http(b, i, args.http_timeout_sec),
            )
            b_lats, b_status = _run_parallel(
                target=base_url,
                total=max(1, args.trend_batch_runs),
                concurrency=1,
                worker=lambda b, i: _run_trend_batch_once_http(
                    b, i, max(1, args.trend_batch_topics), args.http_timeout_sec
                ),
            )
            perf, stability = _fetch_observed_summary_http(
                base_url,
                timeout_sec=args.http_timeout_sec,
                performance_days=max(1, int(args.observed_performance_days)),
                stability_days=max(1, int(args.observed_stability_days)),
            )
        finally:
            if loopback_server is not None:
                loopback_server.stop()
    else:
        app = create_app()
        with app.app_context():
            q_lats, q_status = _run_parallel(
                target=app,
                total=max(1, args.query_requests),
                concurrency=max(1, args.concurrency),
                worker=_run_query_once_test_client,
            )
            t_lats, t_status = _run_parallel(
                target=app,
                total=max(1, args.trend_requests),
                concurrency=max(1, args.concurrency),
                worker=_run_trend_once_test_client,
            )
            p_lats, p_status = _run_parallel(
                target=app,
                total=max(1, args.proposal_requests),
                concurrency=max(1, args.concurrency),
                worker=_run_proposal_once_test_client,
            )
            b_lats, b_status = _run_parallel(
                target=app,
                total=max(1, args.trend_batch_runs),
                concurrency=1,
                worker=lambda a, i: _run_trend_batch_once_test_client(a, i, max(1, args.trend_batch_topics)),
            )

            perf = get_performance_summary(window_days=max(1, int(args.observed_performance_days)))
            stability = get_stability_summary(window_days=max(1, int(args.observed_stability_days)))

    run_id = f"nfr-{uuid4().hex[:10]}"
    query_success = sum(1 for code in q_status if code < 500)
    trend_success = sum(1 for code in t_status if code < 500)
    proposal_success = sum(1 for code in p_status if code < 500)
    trend_batch_success = sum(1 for code in b_status if code < 500)
    query_success_rate = round(query_success / max(1, len(q_status)), 4)
    trend_success_rate = round(trend_success / max(1, len(t_status)), 4)
    proposal_success_rate = round(proposal_success / max(1, len(p_status)), 4)
    trend_batch_success_rate = round(trend_batch_success / max(1, len(b_status)), 4)

    report = {
        "run_id": run_id,
        "generated_at": utc_iso(),
        "config": {
            "transport": transport,
            "base_url": str(args.base_url or ""),
            "query_requests": args.query_requests,
            "trend_requests": args.trend_requests,
            "proposal_requests": args.proposal_requests,
            "trend_batch_runs": args.trend_batch_runs,
            "trend_batch_topics": args.trend_batch_topics,
            "concurrency": args.concurrency,
            "observed_performance_days": int(args.observed_performance_days),
            "observed_stability_days": int(args.observed_stability_days),
            "query_p95_threshold_ms": args.query_p95_threshold_ms,
            "proposal_p95_threshold_ms": args.proposal_p95_threshold_ms,
            "trend_batch_p95_threshold_ms": args.trend_batch_p95_threshold_ms,
            "availability_threshold": args.availability_threshold,
            "retry_success_threshold": args.retry_success_threshold,
        },
        "benchmark": {
            "query": {
                "samples": len(q_lats),
                "p95_ms": _p95(q_lats),
                "avg_ms": round(statistics.fmean(q_lats), 2) if q_lats else 0.0,
                "success_rate": query_success_rate,
            },
            "trend": {
                "samples": len(t_lats),
                "p95_ms": _p95(t_lats),
                "avg_ms": round(statistics.fmean(t_lats), 2) if t_lats else 0.0,
                "success_rate": trend_success_rate,
            },
            "proposal": {
                "samples": len(p_lats),
                "p95_ms": _p95(p_lats),
                "avg_ms": round(statistics.fmean(p_lats), 2) if p_lats else 0.0,
                "success_rate": proposal_success_rate,
            },
            "trend_batch": {
                "samples": len(b_lats),
                "p95_ms": _p95(b_lats),
                "avg_ms": round(statistics.fmean(b_lats), 2) if b_lats else 0.0,
                "success_rate": trend_batch_success_rate,
                "topics_per_run": max(1, args.trend_batch_topics),
            },
        },
        "observed_summary": {
            "performance": perf,
            "stability": stability,
        },
    }

    checks = {
        "query_p95_ok": report["benchmark"]["query"]["p95_ms"] < args.query_p95_threshold_ms,
        "proposal_p95_ok": report["benchmark"]["proposal"]["p95_ms"] < args.proposal_p95_threshold_ms,
        "trend_batch_p95_ok": report["benchmark"]["trend_batch"]["p95_ms"] < args.trend_batch_p95_threshold_ms,
        "availability_ok": (stability.get("availability_rate") or 0.0) >= args.availability_threshold,
        "retry_success_ok": (
            (stability.get("retry_success_rate") if stability.get("retry_success_rate") is not None else 1.0)
            >= args.retry_success_threshold
        ),
    }
    report["checks"] = checks
    report["overall_status"] = "pass" if all(checks.values()) else "fail"

    default_output = BACKEND_ROOT / "data" / "reports" / f"nfr_benchmark_{run_id}.json"
    output_path = Path(args.output) if args.output else default_output
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))

    if args.strict and report["overall_status"] != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
