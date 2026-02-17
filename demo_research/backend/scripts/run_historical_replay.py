from __future__ import annotations

import argparse
import csv
import json
import sys
from datetime import datetime
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app import create_app
from app.services.acceptance_pipeline_service import run_acceptance_pipeline


def _load_rows(path: Path) -> list[dict]:
    if not path.exists():
        raise FileNotFoundError(f"source file not found: {path}")
    if path.suffix.lower() == ".json":
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return [item for item in data if isinstance(item, dict)]
        if isinstance(data, dict):
            rows = data.get("rows")
            if isinstance(rows, list):
                return [item for item in rows if isinstance(item, dict)]
        return []
    rows: list[dict] = []
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            rows.append(dict(row))
    return rows


def _split_list(value: str | list | None) -> list[str]:
    if isinstance(value, list):
        return [str(x).strip() for x in value if str(x).strip()]
    raw = str(value or "")
    if not raw:
        return []
    parts = [part.strip() for part in raw.replace(";", ",").split(",")]
    return [part for part in parts if part]


def _build_dataset(rows: list[dict]) -> dict:
    query_cases = []
    for idx, row in enumerate(rows):
        query_text = str(row.get("query_text") or row.get("query") or "").strip()
        if not query_text:
            continue
        query_cases.append(
            {
                "query_text": query_text,
                "source_types": _split_list(row.get("source_types")),
                "time_window": str(row.get("time_window") or "24m"),
                "top_k": int(row.get("top_k") or 20),
                "page_size": int(row.get("page_size") or 5),
                "expected_source_refs": _split_list(row.get("expected_source_refs")),
                "filters": {},
                "meta": {
                    "replay_row": idx + 1,
                    "origin_case_id": str(row.get("case_id") or f"REPLAY-{idx + 1}"),
                },
            }
        )
    return {
        "ingest_cases": [],
        "query_cases": query_cases,
        "score_cases": [],
        "kpi_measurements": [],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run historical replay against exported business samples.")
    parser.add_argument("--source-file", type=str, required=True, help="CSV/JSON replay source file")
    parser.add_argument("--dataset-output", type=str, default="", help="Generated acceptance dataset json path")
    parser.add_argument("--output", type=str, default="", help="Replay report output path")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    source_path = Path(args.source_file).resolve()
    rows = _load_rows(source_path)
    dataset = _build_dataset(rows)

    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    dataset_out = (
        Path(args.dataset_output).resolve()
        if args.dataset_output
        else BACKEND_ROOT / "data" / "reports" / f"historical_replay_dataset_{timestamp}.json"
    )
    dataset_out.parent.mkdir(parents=True, exist_ok=True)
    dataset_out.write_text(json.dumps(dataset, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    app = create_app()
    with app.app_context():
        result = run_acceptance_pipeline(
            dataset_path=dataset_out,
            window_days=90,
            app_version="historical-replay-v1",
            environment="historical-replay",
            dataset_snapshot_id=f"replay-{timestamp}",
            triggered_by="historical_replay_script",
        )

    replay_report = {
        "replay_id": f"replay-{timestamp}",
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "source_file": str(source_path),
        "source_rows": len(rows),
        "query_cases": len(dataset.get("query_cases") or []),
        "acceptance_result": result,
    }
    text = json.dumps(replay_report, ensure_ascii=False, indent=2)
    print(text)

    report_out = (
        Path(args.output).resolve()
        if args.output
        else BACKEND_ROOT / "data" / "reports" / f"historical_replay_report_{timestamp}.json"
    )
    report_out.parent.mkdir(parents=True, exist_ok=True)
    report_out.write_text(text + "\n", encoding="utf-8")

    overall = str((result.get("report") or {}).get("overall_status") or "fail")
    # Historical replay focuses on trend/quality drift and allows partial when optional
    # ingest/score subcases are intentionally omitted in source exports.
    if args.strict and overall == "fail":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
