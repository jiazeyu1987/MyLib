from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.external_ingest_service import run_external_ingest_job
from app.services.task_queue_service import enqueue_task, get_task, run_worker_cycle


def _parse_sources(raw: str) -> list[str]:
    return [item.strip() for item in str(raw or "").split(",") if item.strip()]


def main() -> int:
    parser = argparse.ArgumentParser(description="Run scheduled external ingest job.")
    parser.add_argument(
        "--sources",
        type=str,
        default="paper,patent,competitor,peer,supply_chain,standard,market",
        help="Comma-separated source types.",
    )
    parser.add_argument("--time-window", type=str, default="24m")
    parser.add_argument("--trigger-source", type=str, default="scheduler")
    parser.add_argument(
        "--connector-mode",
        type=str,
        default="",
        help="Connector mode: mock/live/hybrid. Empty means service default.",
    )
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--via-queue", action="store_true", default=False)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    app = create_app()
    with app.app_context():
        if args.via_queue:
            task = enqueue_task(
                task_type="external_ingest",
                payload={
                    "sources": _parse_sources(args.sources),
                    "time_window": args.time_window,
                    "trigger_source": args.trigger_source,
                    "connector_mode": args.connector_mode.strip() or None,
                },
                max_retries=2,
            )
            run_worker_cycle(limit=10)
            final_task = get_task(task["task_id"]) or {}
            result = final_task.get("result") or {}
            output_payload = {"task": final_task, "report": result}
        else:
            report = run_external_ingest_job(
                sources=_parse_sources(args.sources),
                time_window=args.time_window,
                trigger_source=args.trigger_source,
                connector_mode=args.connector_mode.strip() or None,
            )
            output_payload = {"report": report}

    text = json.dumps(output_payload, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        path = Path(args.output)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text + "\n", encoding="utf-8")

    status = str((output_payload.get("report") or {}).get("status") or "")
    if args.strict and status not in {"success", "partial"}:
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
