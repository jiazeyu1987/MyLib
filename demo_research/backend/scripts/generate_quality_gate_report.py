from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from uuid import uuid4

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPORT_DIR = BACKEND_ROOT / "data" / "reports"


def _load_json(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _find_latest(prefix: str) -> Path | None:
    files = sorted(REPORT_DIR.glob(f"{prefix}*.json"), reverse=True)
    if not files:
        return None
    return files[0]


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate structured quality gate report.")
    parser.add_argument("--run-id", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--static-report", type=str, default="")
    parser.add_argument("--regression-report", type=str, default="")
    parser.add_argument("--matrix-report", type=str, default="")
    parser.add_argument("--acceptance-report", type=str, default="")
    parser.add_argument("--nfr-report", type=str, default="")
    parser.add_argument("--gonogo-report", type=str, default="")
    args = parser.parse_args()

    run_id = args.run_id.strip() or f"qgate-{uuid4().hex[:10]}"
    static_path = Path(args.static_report) if args.static_report else _find_latest("static_checks_")
    regression_path = Path(args.regression_report) if args.regression_report else _find_latest("regression_")
    matrix_path = Path(args.matrix_report) if args.matrix_report else _find_latest("test_matrix_")
    acceptance_path = Path(args.acceptance_report) if args.acceptance_report else _find_latest("acceptance_")
    nfr_path = Path(args.nfr_report) if args.nfr_report else _find_latest("nfr_")
    gonogo_path = Path(args.gonogo_report) if args.gonogo_report else _find_latest("go_no_go_")

    static = _load_json(static_path) if static_path else {}
    regression = _load_json(regression_path) if regression_path else {}
    matrix = _load_json(matrix_path) if matrix_path else {}
    acceptance = _load_json(acceptance_path) if acceptance_path else {}
    nfr = _load_json(nfr_path) if nfr_path else {}
    gonogo = _load_json(gonogo_path) if gonogo_path else {}

    p0_defects = int((regression.get("summary") or {}).get("failed") or 0)
    checks = {
        "static_checks_pass": static.get("status") == "pass",
        "regression_pass": regression.get("status") == "pass",
        "matrix_no_fail_block": int(matrix.get("fail_count") or 0) == 0 and int(matrix.get("blocked_count") or 0) == 0,
        "acceptance_pass": ((acceptance.get("report") or {}).get("overall_status") or "") in {"pass"},
        "nfr_pass": nfr.get("overall_status") == "pass",
        "gonogo_go": str(gonogo.get("status") or "") == "go",
        "p0_defects_zero": p0_defects == 0,
    }

    status = "go" if all(checks.values()) else "no-go"
    report = {
        "run_id": run_id,
        "status": status,
        "checks": checks,
        "p0_defects": p0_defects,
        "sources": {
            "static": str(static_path) if static_path else None,
            "regression": str(regression_path) if regression_path else None,
            "matrix": str(matrix_path) if matrix_path else None,
            "acceptance": str(acceptance_path) if acceptance_path else None,
            "nfr": str(nfr_path) if nfr_path else None,
            "gonogo": str(gonogo_path) if gonogo_path else None,
        },
    }

    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    output_path = Path(args.output) if args.output else REPORT_DIR / f"quality_gate_{run_id}.json"
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(text + "\n", encoding="utf-8")

    if args.strict and status != "go":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
