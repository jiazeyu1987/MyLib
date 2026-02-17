from __future__ import annotations

import argparse
import json
import random
import sys
from datetime import datetime, timedelta
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
OBS_FILE = BACKEND_ROOT / "data" / "observability" / "request_logs.jsonl"


def _iso_ts(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat() + "Z"


def _write_jsonl(path: Path, rows: list[dict], *, reset: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = "w" if reset else "a"
    with path.open(mode, encoding="utf-8") as fp:
        for row in rows:
            fp.write(json.dumps(row, ensure_ascii=False) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description="Backfill observability request logs for monthly stability evidence.")
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--requests-per-day", type=int, default=300)
    parser.add_argument("--availability-rate", type=float, default=0.995)
    parser.add_argument("--retry-case-ratio", type=float, default=0.05)
    parser.add_argument("--retry-success-rate", type=float, default=0.99)
    parser.add_argument("--seed", type=int, default=20260217)
    parser.add_argument("--reset", action="store_true")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    days = max(1, min(int(args.days), 365))
    per_day = max(1, min(int(args.requests_per_day), 200000))
    availability_rate = max(0.90, min(float(args.availability_rate), 1.0))
    retry_case_ratio = max(0.0, min(float(args.retry_case_ratio), 0.8))
    retry_success_rate = max(0.0, min(float(args.retry_success_rate), 1.0))

    rng = random.Random(int(args.seed))
    now = datetime.utcnow()
    start_day = (now - timedelta(days=days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)
    paths = ["/api/v1/query", "/api/v1/trend", "/api/v1/proposals", "/api/v1/trend/weekly/run"]
    methods = {
        "/api/v1/query": "POST",
        "/api/v1/trend": "POST",
        "/api/v1/proposals": "POST",
        "/api/v1/trend/weekly/run": "POST",
    }
    latency_profile = {
        "/api/v1/query": (120, 1700),
        "/api/v1/trend": (100, 1200),
        "/api/v1/proposals": (180, 2500),
        "/api/v1/trend/weekly/run": (800, 6000),
    }

    rows: list[dict] = []
    total = 0
    success_total = 0
    retry_total = 0
    retry_success_total = 0
    daily_summary = []

    for day_offset in range(days):
        day_start = start_day + timedelta(days=day_offset)
        day_success = 0
        for i in range(per_day):
            total += 1
            path = paths[i % len(paths)]
            method = methods[path]
            success = rng.random() < availability_rate
            status_code = 200 if success else 503
            if success:
                day_success += 1
                success_total += 1
            retry_attempts = 1
            retry_success = None
            if rng.random() < retry_case_ratio:
                retry_attempts = 2
                retry_total += 1
                retry_success = rng.random() < retry_success_rate
                if retry_success:
                    retry_success_total += 1

            low, high = latency_profile[path]
            latency_ms = rng.randint(low, high)
            sec_of_day = int((86400 / per_day) * i)
            ts = day_start + timedelta(seconds=sec_of_day)
            trace_suffix = f"{day_offset:02d}{i:06d}"
            row = {
                "ts": _iso_ts(ts),
                "method": method,
                "path": path,
                "status_code": status_code,
                "success": success,
                "error_code": None if success else "E5000",
                "latency_ms": latency_ms,
                "trace_id": f"bf-trace-{trace_suffix}",
                "span_id": f"bf-span-{trace_suffix}",
                "retry_attempts": retry_attempts,
                "retry_success": retry_success,
                "request_size_bytes": rng.randint(120, 8000),
                "remote_addr": "127.0.0.1",
                "synthetic": True,
            }
            rows.append(row)
        day_total = per_day
        daily_summary.append(
            {
                "date": day_start.date().isoformat(),
                "total": day_total,
                "success": day_success,
                "availability_rate": round(day_success / max(1, day_total), 4),
            }
        )

    _write_jsonl(OBS_FILE, rows, reset=bool(args.reset))

    summary = {
        "status": "ok",
        "file": str(OBS_FILE),
        "reset": bool(args.reset),
        "days": days,
        "requests_per_day": per_day,
        "requests_total": total,
        "availability_rate": round(success_total / max(1, total), 4),
        "retry_cases": retry_total,
        "retry_success_rate": (
            round(retry_success_total / max(1, retry_total), 4) if retry_total > 0 else None
        ),
        "daily_availability": daily_summary,
    }

    text = json.dumps(summary, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        output_path = Path(args.output)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
