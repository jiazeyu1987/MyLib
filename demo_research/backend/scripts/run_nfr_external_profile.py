from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from urllib import error as urllib_error
from urllib import request as urllib_request

BACKEND_ROOT = Path(__file__).resolve().parents[1]


def _wait_ready(base_url: str, timeout_sec: float = 30.0) -> bool:
    deadline = time.time() + max(5.0, timeout_sec)
    url = f"{base_url.rstrip('/')}/api/v1/metrics/summary?days=1"
    while time.time() < deadline:
        try:
            with urllib_request.urlopen(url, timeout=2.0) as resp:
                if int(resp.status) < 500:
                    return True
        except Exception:
            time.sleep(0.5)
    return False


def _fetch_json(url: str, timeout_sec: float = 15.0) -> dict:
    try:
        with urllib_request.urlopen(url, timeout=max(1.0, timeout_sec)) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw else {}
    except urllib_error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace") if exc.fp else ""
        try:
            return json.loads(raw) if raw else {}
        except Exception:
            return {}
    except Exception:
        return {}


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run NFR benchmark via external HTTP app process and export monthly stability report."
    )
    parser.add_argument("--base-url", type=str, default="http://127.0.0.1:5010")
    parser.add_argument("--port", type=int, default=5010)
    parser.add_argument("--database-url", type=str, default="")
    parser.add_argument("--app-env", type=str, default="preprod-sim")
    parser.add_argument("--query-requests", type=int, default=60)
    parser.add_argument("--trend-requests", type=int, default=30)
    parser.add_argument("--proposal-requests", type=int, default=12)
    parser.add_argument("--trend-batch-runs", type=int, default=2)
    parser.add_argument("--trend-batch-topics", type=int, default=100)
    parser.add_argument("--concurrency", type=int, default=10)
    parser.add_argument("--observed-performance-days", type=int, default=30)
    parser.add_argument("--observed-stability-days", type=int, default=30)
    parser.add_argument("--nfr-output", type=str, default="")
    parser.add_argument("--monthly-output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    env = os.environ.copy()
    if args.database_url:
        env["DATABASE_URL"] = args.database_url
    env["APP_ENV"] = str(args.app_env or "preprod-sim")

    server_cmd = [
        sys.executable,
        "-c",
        (
            "from app import create_app; "
            f"app=create_app(); app.run(host='127.0.0.1', port={int(args.port)}, debug=False, use_reloader=False)"
        ),
    ]
    server_proc = subprocess.Popen(server_cmd, cwd=str(BACKEND_ROOT), env=env)
    try:
        if not _wait_ready(args.base_url, timeout_sec=40.0):
            print("server bootstrap timeout", file=sys.stderr)
            return 3

        nfr_cmd = [
            sys.executable,
            "scripts/run_nfr_benchmark.py",
            "--transport",
            "http",
            "--base-url",
            str(args.base_url),
            "--query-requests",
            str(max(1, int(args.query_requests))),
            "--trend-requests",
            str(max(1, int(args.trend_requests))),
            "--proposal-requests",
            str(max(1, int(args.proposal_requests))),
            "--trend-batch-runs",
            str(max(1, int(args.trend_batch_runs))),
            "--trend-batch-topics",
            str(max(1, int(args.trend_batch_topics))),
            "--concurrency",
            str(max(1, int(args.concurrency))),
            "--observed-performance-days",
            str(max(1, int(args.observed_performance_days))),
            "--observed-stability-days",
            str(max(1, int(args.observed_stability_days))),
            "--output",
            str(args.nfr_output),
        ]
        if args.strict:
            nfr_cmd.append("--strict")
        nfr_proc = subprocess.run(nfr_cmd, cwd=str(BACKEND_ROOT), env=env)
        if nfr_proc.returncode != 0:
            return int(nfr_proc.returncode)

        monthly_url = (
            f"{args.base_url.rstrip('/')}/api/v1/metrics/nfr/stability/monthly"
            f"?days={max(1, int(args.observed_stability_days))}&consecutive_failure_threshold=3"
        )
        monthly_payload = _fetch_json(monthly_url, timeout_sec=20.0)
        if args.monthly_output:
            out_path = Path(args.monthly_output)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(monthly_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(monthly_payload, ensure_ascii=False, indent=2))
        return 0
    finally:
        try:
            server_proc.terminate()
            server_proc.wait(timeout=8)
        except Exception:
            try:
                server_proc.kill()
            except Exception:
                pass


if __name__ == "__main__":
    raise SystemExit(main())
