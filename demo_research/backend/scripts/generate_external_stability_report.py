from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from datetime import timedelta
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.models import ExternalIngestRun
from app.services.external_ingest_service import get_external_ingest_summary
from app.services.time_utils import utc_iso, utc_now_naive


def _daily_source_success(rows: list[ExternalIngestRun]) -> list[dict]:
    matrix: dict[str, dict[str, list[bool]]] = defaultdict(lambda: defaultdict(list))
    for row in rows:
        day = (row.created_at or utc_now_naive()).date().isoformat()
        source_reports = ((row.report_json or {}).get("source_reports") or [])
        for item in source_reports:
            source_type = str(item.get("source_type") or "unknown")
            ok = str(item.get("status") or "") == "success"
            matrix[day][source_type].append(ok)

    result = []
    for day in sorted(matrix.keys()):
        source_items = []
        for source_type in sorted(matrix[day].keys()):
            statuses = matrix[day][source_type]
            source_items.append(
                {
                    "source_type": source_type,
                    "runs": len(statuses),
                    "success_rate": round(sum(1 for v in statuses if v) / max(1, len(statuses)), 4),
                }
            )
        result.append({"date": day, "sources": source_items})
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate 7-day external ingest stability report.")
    parser.add_argument("--days", type=int, default=7)
    parser.add_argument("--min-runs", type=int, default=1)
    parser.add_argument("--success-rate-threshold", type=float, default=0.95)
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    days = max(1, min(int(args.days), 30))
    lower = utc_now_naive() - timedelta(days=days)
    app = create_app()
    with app.app_context():
        rows = (
            ExternalIngestRun.query.filter(ExternalIngestRun.created_at >= lower)
            .order_by(ExternalIngestRun.created_at.asc())
            .all()
        )
        summary = get_external_ingest_summary(window_days=days)

    runs_total = int(summary.get("runs_total") or 0)
    success_rate = float(summary.get("acquisition_success_rate") or 0.0)
    volume_by_source = dict(summary.get("volume_by_source") or {})
    missing_sources = [k for k, v in volume_by_source.items() if int(v or 0) <= 0]

    checks = {
        "min_runs_ok": runs_total >= max(1, int(args.min_runs)),
        "success_rate_ok": success_rate >= float(args.success_rate_threshold),
        "source_volume_nonzero_ok": len(missing_sources) == 0 if volume_by_source else False,
    }
    status = "pass" if all(checks.values()) else "fail"

    payload = {
        "generated_at": utc_iso(),
        "window_days": days,
        "status": status,
        "checks": checks,
        "thresholds": {
            "min_runs": int(args.min_runs),
            "success_rate_threshold": float(args.success_rate_threshold),
        },
        "summary": summary,
        "daily_matrix": _daily_source_success(rows),
        "gaps": [] if status == "pass" else [
            *(["runs_total below threshold"] if not checks["min_runs_ok"] else []),
            *(["acquisition_success_rate below threshold"] if not checks["success_rate_ok"] else []),
            *(["missing source volumes: " + ",".join(missing_sources)] if not checks["source_volume_nonzero_ok"] else []),
        ],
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

