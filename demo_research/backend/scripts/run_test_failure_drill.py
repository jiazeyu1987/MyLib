from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_ROOT.parent
FRONTEND_ROOT = REPO_ROOT / "frontend"
REPORT_DIR = BACKEND_ROOT / "data" / "reports"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _timestamp() -> str:
    return datetime.now().strftime("%Y%m%d_%H%M%S")


def _write_temp_failure_test(path: Path) -> None:
    content = """
import { describe, expect, it } from "vitest";

describe("failure drill", () => {
  it("keeps one passing test", () => {
    expect(1 + 1).toBe(2);
  });

  it("injects an intentional failure", () => {
    expect("intentional-failure").toBe("should-fail");
  });
});
""".strip()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content + "\n", encoding="utf-8")


def _build_markdown(report: dict[str, Any]) -> str:
    lines: list[str] = []
    lines.append(f"# Failure Drill Report `{report['run_id']}`")
    lines.append("")
    lines.append(f"- generated_at: `{report['generated_at']}`")
    lines.append(f"- overall_status: `{report['overall_status']}`")
    lines.append(f"- expected_non_interrupt: `{report['checks']['frontend_build_executed_after_failure']}`")
    lines.append("")
    lines.append("## Checks")
    lines.append("")
    for key, value in report["checks"].items():
        lines.append(f"- {key}: `{value}`")
    lines.append("")
    lines.append("## Artifacts")
    lines.append("")
    for key, value in report["artifacts"].items():
        lines.append(f"- {key}: `{value}`")
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Inject a temporary test failure and validate fullstack resilience.")
    parser.add_argument("--strict", action="store_true")
    parser.add_argument("--frontend-install", choices=["auto", "always", "never"], default="never")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    ts = _timestamp()
    temp_fail_file = FRONTEND_ROOT / "tests" / "__failure_drill__.test.js"
    fullstack_json = REPORT_DIR / f"fullstack_test_report_drill_{ts}.json"
    fullstack_md = REPORT_DIR / f"fullstack_test_report_drill_{ts}.md"

    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    _write_temp_failure_test(temp_fail_file)

    run_cmd = [
        sys.executable,
        str(BACKEND_ROOT / "scripts" / "run_fullstack_test_suite.py"),
        "--frontend-install",
        args.frontend_install,
        "--output",
        str(fullstack_json),
        "--md-output",
        str(fullstack_md),
    ]

    started_at = _utc_now_iso()
    proc = subprocess.run(
        run_cmd,
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    ended_at = _utc_now_iso()

    try:
        if fullstack_json.exists():
            fullstack = json.loads(fullstack_json.read_text(encoding="utf-8"))
        else:
            fullstack = {}

        suites = fullstack.get("suites") or []
        steps = fullstack.get("steps") or []
        frontend_suite = next((x for x in suites if x.get("suite") == "frontend_vitest"), {})
        frontend_build = next((x for x in suites if x.get("suite") == "frontend_build"), {})

        checks = {
            "fullstack_report_generated": bool(fullstack_json.exists()),
            "frontend_test_failed": str(frontend_suite.get("status")) == "fail",
            "frontend_build_executed_after_failure": bool(frontend_build),
            "overall_status_is_fail": str(fullstack.get("overall_status")) == "fail",
            "failure_diagnosis_generated": bool(fullstack.get("failure_diagnosis")),
            "runner_exit_zero_without_strict": proc.returncode == 0,
        }
        passed = all(checks.values())
        status = "pass" if passed else "fail"

        drill_report = {
            "run_id": f"failure-drill-{ts}",
            "generated_at": _utc_now_iso(),
            "status": status,
            "overall_status": fullstack.get("overall_status", "unknown"),
            "execution": {
                "started_at": started_at,
                "ended_at": ended_at,
                "command": run_cmd,
                "runner_exit_code": proc.returncode,
            },
            "checks": checks,
            "fullstack_excerpt": {
                "steps": [item.get("name") for item in steps],
                "frontend_vitest_status": frontend_suite.get("status"),
                "frontend_build_status": frontend_build.get("status"),
                "failure_diagnosis_count": len(fullstack.get("failure_diagnosis") or []),
            },
            "artifacts": {
                "fullstack_json": str(fullstack_json),
                "fullstack_md": str(fullstack_md),
                "backend_log": next((item.get("log_path") for item in steps if item.get("name") == "backend_pytest"), ""),
                "frontend_test_log": next((item.get("log_path") for item in steps if item.get("name") == "frontend_vitest"), ""),
                "frontend_build_log": next((item.get("log_path") for item in steps if item.get("name") == "frontend_build"), ""),
            },
        }

        output_json = Path(args.output) if args.output else REPORT_DIR / f"test_failure_drill_{ts}.json"
        output_md = output_json.with_suffix(".md")
        output_json.write_text(json.dumps(drill_report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        output_md.write_text(_build_markdown(drill_report), encoding="utf-8")
        print(json.dumps(drill_report, ensure_ascii=True, indent=2))

        if args.strict and status != "pass":
            return 2
        return 0
    finally:
        if temp_fail_file.exists():
            temp_fail_file.unlink()


if __name__ == "__main__":
    raise SystemExit(main())
