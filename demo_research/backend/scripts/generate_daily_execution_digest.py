from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_ROOT.parent
REPORT_DIR = BACKEND_ROOT / "data" / "reports"
DAILY_DIR = REPORT_DIR / "daily"
FRONTEND_ROOT = REPO_ROOT / "frontend"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _today_str() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def _load_json(path: Path | None) -> dict[str, Any]:
    if path is None or not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    if not isinstance(payload, dict):
        return {}
    return payload


def _find_latest(pattern: str, root: Path, *, exclude_keywords: list[str] | None = None) -> Path | None:
    files = sorted(root.glob(pattern), reverse=True)
    excludes = [item.lower() for item in list(exclude_keywords or []) if item]
    if excludes:
        filtered = []
        for path in files:
            name_lower = path.name.lower()
            if any(keyword in name_lower for keyword in excludes):
                continue
            filtered.append(path)
        files = filtered or files
    if not files:
        return None
    return files[0]


def _resolve_path(explicit: str, candidates: list[Path | None]) -> Path | None:
    if explicit.strip():
        path = Path(explicit.strip())
        return path if path.exists() else path
    for item in candidates:
        if item is not None and item.exists():
            return item
    return None


def _check_fullstack(payload: dict[str, Any]) -> dict[str, Any]:
    if not payload:
        return {"status": "not_found", "pass": False, "summary": {}}
    status = str(payload.get("overall_status") or "").strip().lower()
    totals = payload.get("totals") or {}
    summary = {
        "run_id": payload.get("run_id"),
        "overall_status": status or "unknown",
        "tests": int(totals.get("tests") or 0),
        "failures": int(totals.get("failures") or 0),
        "errors": int(totals.get("errors") or 0),
    }
    ok = status == "pass"
    return {"status": "pass" if ok else "fail", "pass": ok, "summary": summary}


def _check_acceptance(payload: dict[str, Any]) -> dict[str, Any]:
    if not payload:
        return {"status": "not_found", "pass": False, "summary": {}}
    report = payload.get("report") if isinstance(payload.get("report"), dict) else payload
    overall = str(report.get("overall_status") or "").strip().lower()
    summary = {
        "report_id": report.get("report_id"),
        "overall_status": overall or "unknown",
    }
    ok = overall == "pass"
    return {"status": "pass" if ok else "fail", "pass": ok, "summary": summary}


def _check_nfr(payload: dict[str, Any]) -> dict[str, Any]:
    if not payload:
        return {"status": "not_found", "pass": False, "summary": {}}
    overall = str(payload.get("overall_status") or "").strip().lower()
    summary = {
        "report_id": payload.get("report_id"),
        "overall_status": overall or "unknown",
        "query_p95_seconds": (payload.get("summary") or {}).get("query_p95_seconds"),
        "proposal_p95_seconds": (payload.get("summary") or {}).get("proposal_p95_seconds"),
    }
    ok = overall == "pass"
    return {"status": "pass" if ok else "fail", "pass": ok, "summary": summary}


def _check_coverage(payload: dict[str, Any]) -> dict[str, Any]:
    if not payload:
        return {"status": "not_found", "pass": False, "summary": {}}
    total = payload.get("total") if isinstance(payload.get("total"), dict) else {}
    lines = ((total.get("lines") or {}).get("pct")) if isinstance(total, dict) else None
    statements = ((total.get("statements") or {}).get("pct")) if isinstance(total, dict) else None
    branches = ((total.get("branches") or {}).get("pct")) if isinstance(total, dict) else None
    functions = ((total.get("functions") or {}).get("pct")) if isinstance(total, dict) else None
    summary = {
        "lines_pct": lines,
        "statements_pct": statements,
        "branches_pct": branches,
        "functions_pct": functions,
    }
    thresholds = {"lines": 30.0, "statements": 30.0, "branches": 25.0, "functions": 20.0}
    ok = True
    for key, threshold in thresholds.items():
        value = summary.get(f"{key}_pct")
        try:
            numeric = float(value)
        except Exception:
            ok = False
            continue
        if numeric < threshold:
            ok = False
    return {"status": "pass" if ok else "fail", "pass": ok, "summary": summary}


def _render_markdown(report: dict[str, Any]) -> str:
    checks = report["checks"]
    lines: list[str] = []
    lines.append(f"# Daily Execution Digest `{report['report_id']}`")
    lines.append("")
    lines.append(f"- date: `{report['date']}`")
    lines.append(f"- generated_at: `{report['generated_at']}`")
    lines.append(f"- overall_status: `{report['overall_status']}`")
    lines.append("")
    lines.append("## Check Summary")
    lines.append("")
    lines.append("| check | required | status | detail |")
    lines.append("|---|---:|---|---|")
    for key in ["fullstack", "acceptance", "nfr", "coverage"]:
        item = checks[key]
        detail = json.dumps(item.get("summary") or {}, ensure_ascii=False)
        lines.append(
            f"| {key} | {str(bool(item.get('required'))).lower()} | {item.get('status')} | `{detail}` |"
        )
    lines.append("")
    lines.append("## Sources")
    lines.append("")
    for key, path in report["sources"].items():
        lines.append(f"- {key}: `{path or 'not_found'}`")
    lines.append("")
    lines.append("## Next Action")
    lines.append("")
    if report["overall_status"] == "pass":
        lines.append("1. Daily checks are healthy. Continue with planned Sprint tasks.")
    else:
        lines.append("1. Fix failed required checks first.")
        lines.append("2. Re-run fullstack and regenerate this digest.")
        lines.append("3. If blocked, create a postmortem using `doc/spec_test/19_阻塞与故障复盘模板.md`.")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate daily execution digest (JSON + Markdown).")
    parser.add_argument("--date", type=str, default="")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--md-output", type=str, default="")
    parser.add_argument("--fullstack-report", type=str, default="")
    parser.add_argument("--acceptance-report", type=str, default="")
    parser.add_argument("--nfr-report", type=str, default="")
    parser.add_argument("--coverage-summary", type=str, default="")
    parser.add_argument("--require-fullstack", dest="require_fullstack", action="store_true")
    parser.add_argument("--no-require-fullstack", dest="require_fullstack", action="store_false")
    parser.add_argument("--require-acceptance", action="store_true")
    parser.add_argument("--require-nfr", action="store_true")
    parser.add_argument("--require-coverage", action="store_true")
    parser.add_argument("--strict", action="store_true")
    parser.set_defaults(require_fullstack=True)
    args = parser.parse_args()

    date_text = args.date.strip() or _today_str()
    report_id = f"daily-digest-{date_text.replace('-', '')}"

    fullstack_path = _resolve_path(
        args.fullstack_report,
        [_find_latest("fullstack_test_report_*.json", REPORT_DIR, exclude_keywords=["drill"])],
    )
    acceptance_path = _resolve_path(
        args.acceptance_report,
        [
            REPORT_DIR / "acceptance_local_latest.json",
            _find_latest("acceptance_*.json", REPORT_DIR),
        ],
    )
    nfr_path = _resolve_path(
        args.nfr_report,
        [
            REPORT_DIR / "nfr_local_latest.json",
            _find_latest("nfr_*.json", REPORT_DIR),
        ],
    )
    coverage_path = _resolve_path(
        args.coverage_summary,
        [
            _find_latest("frontend_coverage_summary_*.json", REPORT_DIR),
            FRONTEND_ROOT / "coverage" / "coverage-summary.json",
        ],
    )

    fullstack_payload = _load_json(fullstack_path)
    acceptance_payload = _load_json(acceptance_path)
    nfr_payload = _load_json(nfr_path)
    coverage_payload = _load_json(coverage_path)

    checks = {
        "fullstack": _check_fullstack(fullstack_payload),
        "acceptance": _check_acceptance(acceptance_payload),
        "nfr": _check_nfr(nfr_payload),
        "coverage": _check_coverage(coverage_payload),
    }
    checks["fullstack"]["required"] = bool(args.require_fullstack)
    checks["acceptance"]["required"] = bool(args.require_acceptance)
    checks["nfr"]["required"] = bool(args.require_nfr)
    checks["coverage"]["required"] = bool(args.require_coverage)

    overall_ok = True
    for item in checks.values():
        if bool(item.get("required")) and not bool(item.get("pass")):
            overall_ok = False

    overall_status = "pass" if overall_ok else "fail"
    report = {
        "report_id": report_id,
        "date": date_text,
        "generated_at": _utc_now_iso(),
        "overall_status": overall_status,
        "checks": checks,
        "sources": {
            "fullstack": str(fullstack_path) if fullstack_path else "",
            "acceptance": str(acceptance_path) if acceptance_path else "",
            "nfr": str(nfr_path) if nfr_path else "",
            "coverage": str(coverage_path) if coverage_path else "",
        },
    }

    DAILY_DIR.mkdir(parents=True, exist_ok=True)
    json_output = Path(args.output) if args.output.strip() else DAILY_DIR / f"daily_execution_digest_{date_text}.json"
    md_output = Path(args.md_output) if args.md_output.strip() else DAILY_DIR / f"daily_execution_digest_{date_text}.md"
    json_output.parent.mkdir(parents=True, exist_ok=True)
    md_output.parent.mkdir(parents=True, exist_ok=True)
    json_text = json.dumps(report, ensure_ascii=False, indent=2)
    json_output.write_text(json_text + "\n", encoding="utf-8")
    md_output.write_text(_render_markdown(report), encoding="utf-8")

    print(json_text)
    if args.strict and overall_status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
