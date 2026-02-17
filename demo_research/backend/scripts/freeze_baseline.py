from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.kpi_governance_service import freeze_baseline_snapshot


def main() -> int:
    parser = argparse.ArgumentParser(description="Freeze KPI baseline snapshot.")
    parser.add_argument("--snapshot-id", type=str, default="")
    parser.add_argument("--name", type=str, default="mvp-baseline")
    parser.add_argument("--window-start", type=str, default="")
    parser.add_argument("--window-end", type=str, default="")
    parser.add_argument("--freeze-date", type=str, default="")
    parser.add_argument("--window-days", type=int, default=90)
    parser.add_argument("--approved-by", type=str, default="")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    approved_by = [x.strip() for x in args.approved_by.split(",") if x.strip()]
    payload = {
        "snapshot_id": args.snapshot_id.strip(),
        "name": args.name.strip(),
        "window_start": args.window_start.strip(),
        "window_end": args.window_end.strip(),
        "freeze_date": args.freeze_date.strip(),
        "window_days": max(1, min(args.window_days, 3650)),
        "approved_by": approved_by,
        "status": "frozen",
    }

    app = create_app()
    with app.app_context():
        result = freeze_baseline_snapshot(payload)

    text = json.dumps(result, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        path = Path(args.output)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
