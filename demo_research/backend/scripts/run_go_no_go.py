from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.kpi_governance_service import evaluate_go_no_go


def _parse_signoff(raw: str) -> dict:
    # Format: business_owner=1,rnd_owner=1,process_owner=1
    result = {"business_owner": False, "rnd_owner": False, "process_owner": False}
    for token in [x.strip() for x in (raw or "").split(",") if x.strip()]:
        if "=" not in token:
            continue
        key, val = token.split("=", 1)
        key = key.strip()
        result[key] = str(val).strip().lower() in {"1", "true", "yes", "y"}
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate Go/No-Go by KPI rules.")
    parser.add_argument("--report-id", type=str, default="")
    parser.add_argument("--window-days", type=int, default=90)
    parser.add_argument(
        "--signoff",
        type=str,
        default="",
        help="Comma list: business_owner=1,rnd_owner=1,process_owner=1",
    )
    parser.add_argument("--hard-gate-ok", action="store_true", default=False)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    payload = {
        "report_id": args.report_id.strip(),
        "window_days": max(1, min(args.window_days, 3650)),
        "signoff": _parse_signoff(args.signoff),
        "hard_gate_ok": bool(args.hard_gate_ok),
    }

    app = create_app()
    with app.app_context():
        result = evaluate_go_no_go(payload)

    text = json.dumps(result, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        path = Path(args.output)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text + "\n", encoding="utf-8")
    if args.strict and result.get("status") != "go":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
