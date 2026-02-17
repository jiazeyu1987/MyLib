from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.kpi_online_sync_service import sync_kpi_online


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync KPI measurements from online upstream systems.")
    parser.add_argument("--sources", type=str, default="", help="Comma-separated sources")
    parser.add_argument("--timeout-sec", type=float, default=10.0)
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    sources = [part.strip() for part in str(args.sources or "").split(",") if part.strip()]
    app = create_app()
    with app.app_context():
        report = sync_kpi_online(
            sources=sources or None,
            timeout_sec=max(1.0, min(float(args.timeout_sec), 60.0)),
            strict=bool(args.strict),
        )

    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        output_path = Path(args.output).resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text + "\n", encoding="utf-8")

    if args.strict and str(report.get("status")) == "failed":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
