from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.task_queue_service import enqueue_task, get_task, run_worker_cycle
from app.services.acceptance_pipeline_service import run_acceptance_pipeline


def main() -> int:
    parser = argparse.ArgumentParser(description="Run MVP acceptance pipeline and archive report.")
    parser.add_argument("--days", type=int, default=30, help="Window days for metrics aggregation.")
    parser.add_argument(
        "--dataset",
        type=str,
        default="",
        help="Optional dataset file path, default uses doc/spec/assets/acceptance_dataset.json",
    )
    parser.add_argument(
        "--app-version",
        type=str,
        default=os.getenv("APP_VERSION", "dev"),
        help="Application version for report archive metadata.",
    )
    parser.add_argument(
        "--environment",
        type=str,
        default=os.getenv("APP_ENV", "local"),
        help="Execution environment for report archive metadata.",
    )
    parser.add_argument(
        "--dataset-snapshot-id",
        type=str,
        default="",
        help="Dataset snapshot ID to make acceptance runs reproducible.",
    )
    parser.add_argument(
        "--triggered-by",
        type=str,
        default="cli",
        help="Trigger source, for example: cli/ci/schedule/manual.",
    )
    parser.add_argument(
        "--output",
        type=str,
        default="",
        help="Optional output json file path for CI artifact collection.",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Return non-zero when overall_status is not pass.",
    )
    parser.add_argument(
        "--via-queue",
        action="store_true",
        default=False,
        help="Execute through async task queue worker instead of direct call.",
    )
    args = parser.parse_args()

    app = create_app()
    with app.app_context():
        if args.via_queue:
            task = enqueue_task(
                task_type="acceptance_pipeline",
                payload={
                    "days": max(1, min(args.days, 365)),
                    "app_version": args.app_version.strip() or "dev",
                    "environment": args.environment.strip() or "local",
                    "dataset_snapshot_id": args.dataset_snapshot_id.strip(),
                    "triggered_by": args.triggered_by.strip() or "cli",
                },
                max_retries=2,
            )
            run_worker_cycle(limit=10)
            final_task = get_task(task["task_id"]) or {}
            result = final_task.get("result") or {"report": {"overall_status": "fail"}, "task": final_task}
            result["task"] = final_task
        else:
            result = run_acceptance_pipeline(
                dataset_path=Path(args.dataset) if args.dataset else None,
                window_days=max(1, min(args.days, 365)),
                app_version=args.app_version.strip() or "dev",
                environment=args.environment.strip() or "local",
                dataset_snapshot_id=args.dataset_snapshot_id.strip(),
                triggered_by=args.triggered_by.strip() or "cli",
            )
    output = json.dumps(result, ensure_ascii=False, indent=2)
    print(output)

    if args.output:
        output_path = Path(args.output)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(output + "\n", encoding="utf-8")

    if args.strict and (result.get("report", {}).get("overall_status") != "pass"):
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
