from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPORT_DIR = BACKEND_ROOT / "data" / "reports"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _find_latest_report() -> Path | None:
    files = sorted(REPORT_DIR.glob("fullstack_test_report_*.json"), reverse=True)
    if not files:
        return None
    return files[0]


def _load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _build_markdown(report: dict[str, Any], report_path: Path) -> str:
    lines: list[str] = []
    lines.append(f"# Test Failure Diagnosis `{report.get('run_id', '')}`")
    lines.append("")
    lines.append(f"- generated_at: `{_utc_now_iso()}`")
    lines.append(f"- source_report: `{report_path}`")
    lines.append(f"- overall_status: `{report.get('overall_status', 'unknown')}`")
    lines.append("")

    suites = report.get("suites") or []
    lines.append("## Suite Status")
    lines.append("")
    lines.append("| suite | status | failures | errors | log |")
    lines.append("|---|---:|---:|---:|---|")
    for suite in suites:
        lines.append(
            "| {suite} | {status} | {failures} | {errors} | `{log}` |".format(
                suite=suite.get("suite", ""),
                status=suite.get("status", ""),
                failures=suite.get("failures", 0),
                errors=suite.get("errors", 0),
                log=suite.get("log_path", ""),
            )
        )

    issues = report.get("failure_diagnosis") or []
    lines.append("")
    lines.append("## Actionable Fix Guidance")
    lines.append("")
    if not issues:
        lines.append("1. 当前无失败用例，不需要修复。")
        lines.append("2. 如需发布，请保留本次报告与对应 JUnit/日志作为证据。")
        return "\n".join(lines) + "\n"

    for idx, issue in enumerate(issues, start=1):
        lines.append(f"{idx}. `{issue.get('suite', '')}` / `{issue.get('test_name', '')}`")
        lines.append(f"- probable_cause: {issue.get('probable_cause', '')}")
        candidate_files = issue.get("candidate_files") or []
        if candidate_files:
            lines.append(f"- candidate_files: `{', '.join(candidate_files)}`")
        lines.append(f"- message_excerpt: `{issue.get('message_excerpt', '')}`")
        actions = issue.get("suggested_actions") or []
        if actions:
            lines.append(f"- action_1: {actions[0]}")
        if len(actions) > 1:
            lines.append(f"- action_2: {actions[1]}")

    lines.append("")
    lines.append("## Recommended Next Commands")
    lines.append("")
    lines.append("1. 仅复跑失败项：")
    lines.append("```bash")
    lines.append("cd backend && python -m pytest -q")
    lines.append("cd frontend && npm run test:ci")
    lines.append("```")
    lines.append("2. 修复后执行全量一键回归：")
    lines.append("```bash")
    lines.append("python backend/scripts/run_fullstack_test_suite.py --strict")
    lines.append("```")
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate actionable diagnosis from fullstack test report.")
    parser.add_argument("--report", type=str, default="")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    report_path = Path(args.report) if args.report else _find_latest_report()
    if report_path is None or not report_path.exists():
        print("No fullstack test report found.")
        return 2

    report = _load_json(report_path)
    output_path = Path(args.output) if args.output else report_path.with_name(
        report_path.stem.replace("fullstack_test_report_", "test_failure_diagnosis_") + ".md"
    )
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(_build_markdown(report, report_path), encoding="utf-8")
    print(json.dumps({"source_report": str(report_path), "diagnosis_report": str(output_path)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
