from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.task_queue_service import run_worker_cycle


def main() -> int:
    parser = argparse.ArgumentParser(description="Run async task worker cycle.")
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--loops", type=int, default=1)
    parser.add_argument("--sleep-seconds", type=float, default=0.2)
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    app = create_app()
    records = []
    with app.app_context():
        for _ in range(max(1, args.loops)):
            stats = run_worker_cycle(limit=max(1, min(args.limit, 200)))
            records.append(stats)
            time.sleep(max(0.0, args.sleep_seconds))

    summary = {
        "loops": max(1, args.loops),
        "records": records,
        "picked": sum(int(x.get("picked", 0)) for x in records),
        "success": sum(int(x.get("success", 0)) for x in records),
        "failed": sum(int(x.get("failed", 0)) for x in records),
    }
    text = json.dumps(summary, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        path = Path(args.output)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
