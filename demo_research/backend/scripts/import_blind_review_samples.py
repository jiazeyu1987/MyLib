from __future__ import annotations

import argparse
import csv
import json
from datetime import datetime
from pathlib import Path


def _load_rows(path: Path) -> list[dict]:
    if not path.exists():
        raise FileNotFoundError(f"input file not found: {path}")
    if path.suffix.lower() == ".json":
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, list):
            return [item for item in data if isinstance(item, dict)]
        if isinstance(data, dict):
            rows = data.get("rows")
            if isinstance(rows, list):
                return [item for item in rows if isinstance(item, dict)]
        return []
    rows = []
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            rows.append(dict(row))
    return rows


def _to_float(value: object, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def main() -> int:
    parser = argparse.ArgumentParser(description="Import blind-review samples from business exports.")
    parser.add_argument("--input", type=str, required=True, help="CSV/JSON input file")
    parser.add_argument("--output", type=str, default="", help="Output report json")
    args = parser.parse_args()

    input_path = Path(args.input).resolve()
    rows = _load_rows(input_path)
    normalized = []
    for idx, row in enumerate(rows):
        normalized.append(
            {
                "row_no": idx + 1,
                "proposal_id": str(row.get("proposal_id") or row.get("proposal") or ""),
                "reviewer_id": str(row.get("reviewer_id") or row.get("expert_id") or ""),
                "blind_score": _to_float(row.get("blind_score") or row.get("score"), 0.0),
                "decision": str(row.get("decision") or row.get("result") or "").strip().lower(),
                "comment": str(row.get("comment") or row.get("notes") or ""),
                "review_date": str(row.get("review_date") or row.get("date") or ""),
            }
        )

    valid_scores = [item["blind_score"] for item in normalized if item["blind_score"] > 0]
    approved_count = sum(1 for item in normalized if item["decision"] in {"approve", "adopt", "pass", "accepted"})
    report = {
        "import_id": f"blind-{datetime.now().strftime('%Y%m%d_%H%M%S')}",
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "input_file": str(input_path),
        "rows_total": len(rows),
        "rows_normalized": len(normalized),
        "blind_score_avg": round(sum(valid_scores) / len(valid_scores), 4) if valid_scores else None,
        "approved_ratio": round(approved_count / len(normalized), 4) if normalized else None,
        "rows": normalized[:500],
    }
    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)

    out = (
        Path(args.output).resolve()
        if args.output
        else Path(__file__).resolve().parents[1] / "data" / "reports" / f"blind_review_import_{datetime.now().strftime('%Y%m%d_%H%M%S')}.json"
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
