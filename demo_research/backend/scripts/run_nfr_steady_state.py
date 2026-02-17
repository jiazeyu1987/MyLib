from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]


def _run_one_round(
    *,
    round_id: int,
    transport: str,
    base_url: str,
    concurrency: int,
    query_requests: int,
    trend_requests: int,
    proposal_requests: int,
    trend_batch_runs: int,
    trend_batch_topics: int,
    observed_days: int,
) -> dict:
    output_path = BACKEND_ROOT / "data" / "reports" / f"nfr_steady_round_{round_id}.json"
    cmd = [
        sys.executable,
        "scripts/run_nfr_benchmark.py",
        "--transport",
        transport,
        "--concurrency",
        str(max(1, int(concurrency))),
        "--query-requests",
        str(max(1, int(query_requests))),
        "--trend-requests",
        str(max(1, int(trend_requests))),
        "--proposal-requests",
        str(max(1, int(proposal_requests))),
        "--trend-batch-runs",
        str(max(1, int(trend_batch_runs))),
        "--trend-batch-topics",
        str(max(1, int(trend_batch_topics))),
        "--observed-performance-days",
        str(max(1, int(observed_days))),
        "--observed-stability-days",
        str(max(1, int(observed_days))),
        "--output",
        str(output_path),
    ]
    if transport == "http":
        if not str(base_url or "").strip():
            raise RuntimeError("--base-url is required when transport=http")
        cmd.extend(["--base-url", str(base_url).strip()])

    proc = subprocess.run(cmd, cwd=str(BACKEND_ROOT), capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(
            f"nfr benchmark round failed (round={round_id}, code={proc.returncode}): {(proc.stderr or proc.stdout or '').strip()}"
        )
    payload = json.loads(output_path.read_text(encoding="utf-8"))
    payload["round_id"] = round_id
    payload["report_file"] = str(output_path)
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(description="Run long steady-state NFR benchmark rounds and aggregate evidence.")
    parser.add_argument("--duration-minutes", type=float, default=30.0)
    parser.add_argument("--round-interval-sec", type=float, default=0.0)
    parser.add_argument(
        "--transport",
        type=str,
        default="http_loopback",
        choices=["test_client", "http_loopback", "http"],
    )
    parser.add_argument("--base-url", type=str, default="")
    parser.add_argument("--concurrency", type=int, default=20)
    parser.add_argument("--query-requests-per-round", type=int, default=120)
    parser.add_argument("--trend-requests-per-round", type=int, default=60)
    parser.add_argument("--proposal-requests-per-round", type=int, default=20)
    parser.add_argument("--trend-batch-runs-per-round", type=int, default=2)
    parser.add_argument("--trend-batch-topics", type=int, default=100)
    parser.add_argument("--observed-days", type=int, default=1)
    parser.add_argument(
        "--deployment-profile",
        type=str,
        default="local",
        choices=["local", "preprod"],
        help="NFR environment profile used for this run.",
    )
    parser.add_argument("--app-instances", type=int, default=1)
    parser.add_argument("--retrieval-instances", type=int, default=1)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    started = time.perf_counter()
    deadline = started + max(0.1, float(args.duration_minutes)) * 60.0
    rounds = []
    round_idx = 0
    while True:
        round_idx += 1
        rounds.append(
            _run_one_round(
                round_id=round_idx,
                transport=str(args.transport),
                base_url=str(args.base_url or ""),
                concurrency=int(args.concurrency),
                query_requests=int(args.query_requests_per_round),
                trend_requests=int(args.trend_requests_per_round),
                proposal_requests=int(args.proposal_requests_per_round),
                trend_batch_runs=int(args.trend_batch_runs_per_round),
                trend_batch_topics=int(args.trend_batch_topics),
                observed_days=int(args.observed_days),
            )
        )
        now = time.perf_counter()
        if now >= deadline:
            break
        sleep_sec = max(0.0, float(args.round_interval_sec))
        if sleep_sec > 0:
            time.sleep(sleep_sec)

    elapsed_sec = max(0.0, time.perf_counter() - started)
    elapsed_min = round(elapsed_sec / 60.0, 3)
    all_round_pass = all(str(item.get("overall_status")) == "pass" for item in rounds)
    min_availability = min(
        float(((item.get("observed_summary") or {}).get("stability") or {}).get("availability_rate") or 0.0)
        for item in rounds
    ) if rounds else 0.0

    aggregate = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "target_duration_minutes": float(args.duration_minutes),
        "actual_duration_minutes": elapsed_min,
        "deployment_profile": str(args.deployment_profile),
        "transport": str(args.transport),
        "app_instances": max(1, int(args.app_instances)),
        "retrieval_instances": max(1, int(args.retrieval_instances)),
        "concurrency": int(args.concurrency),
        "rounds_total": len(rounds),
        "round_reports": [
            {
                "round_id": item.get("round_id"),
                "overall_status": item.get("overall_status"),
                "query_p95_ms": (((item.get("benchmark") or {}).get("query") or {}).get("p95_ms")),
                "trend_p95_ms": (((item.get("benchmark") or {}).get("trend") or {}).get("p95_ms")),
                "proposal_p95_ms": (((item.get("benchmark") or {}).get("proposal") or {}).get("p95_ms")),
                "trend_batch_p95_ms": (((item.get("benchmark") or {}).get("trend_batch") or {}).get("p95_ms")),
                "availability_rate": (((item.get("observed_summary") or {}).get("stability") or {}).get("availability_rate")),
                "report_file": item.get("report_file"),
            }
            for item in rounds
        ],
        "summary": {
            "all_rounds_pass": all_round_pass,
            "min_availability_rate": round(float(min_availability), 4),
            "duration_target_met": elapsed_min >= float(args.duration_minutes),
            "preprod_profile_ok": (
                str(args.deployment_profile) != "preprod"
                or (
                    str(args.transport) == "http"
                    and bool(str(args.base_url or "").strip())
                    and int(args.app_instances) >= 2
                    and int(args.retrieval_instances) >= 2
                )
            ),
        },
    }
    aggregate["overall_status"] = (
        "pass"
        if (
            aggregate["summary"]["all_rounds_pass"]
            and aggregate["summary"]["duration_target_met"]
            and aggregate["summary"]["preprod_profile_ok"]
        )
        else "fail"
    )

    text = json.dumps(aggregate, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        output_path = Path(args.output).resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text + "\n", encoding="utf-8")

    if args.strict and aggregate["overall_status"] != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
