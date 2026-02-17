from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.kpi_governance_service import import_kpi_measurements


def _load_items(input_path: Path) -> list[dict]:
    if not input_path.exists():
        raise FileNotFoundError(f"input file not found: {input_path}")
    suffix = input_path.suffix.lower()
    if suffix == ".json":
        payload = json.loads(input_path.read_text(encoding="utf-8"))
        if isinstance(payload, list):
            return [item for item in payload if isinstance(item, dict)]
        if isinstance(payload, dict) and isinstance(payload.get("items"), list):
            return [item for item in payload.get("items") if isinstance(item, dict)]
        raise ValueError("json input must be a list or object with items[]")

    if suffix in {".csv", ".tsv"}:
        delimiter = "\t" if suffix == ".tsv" else ","
        rows: list[dict] = []
        with input_path.open("r", encoding="utf-8") as fp:
            reader = csv.DictReader(fp, delimiter=delimiter)
            for row in reader:
                normalized = {str(k).strip(): v for k, v in row.items()}
                rows.append(normalized)
        return rows

    raise ValueError("unsupported input format: use .json/.csv/.tsv")


def main() -> int:
    parser = argparse.ArgumentParser(description="Import KPI measurements from task/review/project system exports.")
    parser.add_argument("--source", type=str, required=True, help="task_system/review_system/project_system")
    parser.add_argument("--input", type=str, required=True, help="Input file path (.json/.csv/.tsv)")
    parser.add_argument("--output", type=str, default="", help="Output report path")
    parser.add_argument("--strict", action="store_true", help="Return non-zero when failed>0")
    args = parser.parse_args()

    source = str(args.source or "").strip().lower()
    input_path = Path(args.input).resolve()
    items = _load_items(input_path)

    app = create_app()
    with app.app_context():
        report = import_kpi_measurements({"source": source, "items": items})

    payload = {
        "source": source,
        "input": str(input_path),
        "report": report,
    }
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        output_path = Path(args.output).resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text + "\n", encoding="utf-8")

    if args.strict and int(report.get("failed") or 0) > 0:
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
