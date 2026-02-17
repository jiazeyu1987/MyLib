from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.task_queue_service import enqueue_task, get_task, run_worker_cycle
from app.services.trend_dashboard_service import run_weekly_trend_job


def _parse_topics(raw: str) -> list[str]:
    items = [item.strip() for item in (raw or "").split(",")]
    return [item for item in items if item]


def main() -> int:
    parser = argparse.ArgumentParser(description="Run weekly trend aggregation and snapshot persistence.")
    parser.add_argument(
        "--topics",
        type=str,
        default="all",
        help="Comma separated topics, for example: thermal,battery,packaging",
    )
    parser.add_argument("--time-window", type=str, default="12m", help="Trend time window, e.g. 12m.")
    parser.add_argument("--source", type=str, default="scheduler", help="Trigger source metadata.")
    parser.add_argument(
        "--no-fallback",
        action="store_true",
        default=False,
        help="Disable fallback mode and fail fast on refresh errors.",
    )
    parser.add_argument("--output", type=str, default="", help="Optional output json file path.")
    parser.add_argument(
        "--via-queue",
        action="store_true",
        default=False,
        help="Execute through async task queue worker instead of direct call.",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Return non-zero when summary status is not success.",
    )
    args = parser.parse_args()

    allow_fallback = not args.no_fallback

    app = create_app()
    with app.app_context():
        if args.via_queue:
            task = enqueue_task(
                task_type="trend_weekly",
                payload={
                    "topics": _parse_topics(args.topics),
                    "time_window": args.time_window,
                    "source": args.source,
                    "allow_fallback": allow_fallback,
                },
                max_retries=2,
            )
            run_worker_cycle(limit=10)
            final_task = get_task(task["task_id"]) or {}
            result = {
                "task": final_task,
                **(final_task.get("result") or {}),
            }
        else:
            result = run_weekly_trend_job(
                topics=_parse_topics(args.topics),
                time_window=args.time_window,
                source=args.source,
                allow_fallback=allow_fallback,
            )

    output = json.dumps(result, ensure_ascii=False, indent=2)
    print(output)

    if args.output:
        output_path = Path(args.output)
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(output + "\n", encoding="utf-8")

    if args.strict and result.get("status") != "success":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
