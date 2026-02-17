from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.observability_service import get_monthly_stability_report


def main() -> int:
    parser = argparse.ArgumentParser(description="Run monthly stability audit with real-only observability evidence.")
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--consecutive-failure-threshold", type=int, default=3)
    parser.add_argument("--min-real-requests", type=int, default=500)
    parser.add_argument("--availability-threshold", type=float, default=0.99)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    app = create_app()
    with app.app_context():
        report = get_monthly_stability_report(
            window_days=max(1, min(int(args.days), 365)),
            consecutive_failure_threshold=max(2, min(int(args.consecutive_failure_threshold), 20)),
            include_synthetic=False,
        )

    summary = report.get("summary") or {}
    real_requests = int(report.get("real_requests") or 0)
    availability_rate = summary.get("availability_rate")
    checks = {
        "real_only_mode": str(report.get("data_source")) == "real_only",
        "real_requests_ok": real_requests >= max(1, int(args.min_real_requests)),
        "availability_ok": (
            availability_rate is not None and float(availability_rate) >= float(args.availability_threshold)
        ),
        "manual_takeover_not_required": not bool(report.get("manual_takeover_required")),
    }
    status = "pass" if all(checks.values()) else "fail"
    payload = {
        "status": status,
        "checks": checks,
        "thresholds": {
            "min_real_requests": int(args.min_real_requests),
            "availability_threshold": float(args.availability_threshold),
        },
        "report": report,
    }

    text = json.dumps(payload, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        output_path = Path(args.output).resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text + "\n", encoding="utf-8")

    if args.strict and status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
