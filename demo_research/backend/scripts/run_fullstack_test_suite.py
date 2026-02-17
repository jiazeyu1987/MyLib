from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_ROOT.parent
FRONTEND_ROOT = REPO_ROOT / "frontend"
REPORT_DIR = BACKEND_ROOT / "data" / "reports"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _timestamp() -> str:
    return datetime.now().strftime("%Y%m%d_%H%M%S")


def _run_command(name: str, cmd: list[str], cwd: Path, log_path: Path) -> dict[str, Any]:
    started_at = _utc_now_iso()
    completed = subprocess.run(
        cmd,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    ended_at = _utc_now_iso()

    log_path.parent.mkdir(parents=True, exist_ok=True)
    body = [
        f"# step={name}",
        f"# cwd={cwd}",
        f"# command={' '.join(cmd)}",
        f"# started_at={started_at}",
        f"# ended_at={ended_at}",
        f"# exit_code={completed.returncode}",
        "",
        "## stdout",
        completed.stdout or "",
        "",
        "## stderr",
        completed.stderr or "",
        "",
    ]
    log_path.write_text("\n".join(body), encoding="utf-8")

    return {
        "name": name,
        "command": cmd,
        "cwd": str(cwd),
        "started_at": started_at,
        "ended_at": ended_at,
        "exit_code": completed.returncode,
        "log_path": str(log_path),
    }


def _parse_junit(junit_path: Path) -> dict[str, Any]:
    if not junit_path.exists():
        return {
            "path": str(junit_path),
            "exists": False,
            "tests": 0,
            "failures": 0,
            "errors": 0,
            "skipped": 0,
            "time_seconds": 0.0,
            "failed_cases": [],
        }

    try:
        root = ET.fromstring(junit_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return {
            "path": str(junit_path),
            "exists": True,
            "tests": 0,
            "failures": 1,
            "errors": 1,
            "skipped": 0,
            "time_seconds": 0.0,
            "failed_cases": [
                {
                    "name": "junit_parse_error",
                    "classname": "",
                    "file": str(junit_path),
                    "message": f"unable to parse junit xml: {exc}",
                }
            ],
        }

    suites = [root] if root.tag == "testsuite" else list(root.findall("testsuite"))
    tests = failures = errors = skipped = 0
    time_seconds = 0.0
    failed_cases: list[dict[str, Any]] = []
    for suite in suites:
        tests += int(suite.attrib.get("tests") or 0)
        failures += int(suite.attrib.get("failures") or 0)
        errors += int(suite.attrib.get("errors") or 0)
        skipped += int(suite.attrib.get("skipped") or 0)
        try:
            time_seconds += float(suite.attrib.get("time") or 0.0)
        except Exception:
            time_seconds += 0.0

        for testcase in suite.findall("testcase"):
            failure_nodes = testcase.findall("failure") + testcase.findall("error")
            if not failure_nodes:
                continue
            node = failure_nodes[0]
            text = (node.text or "").strip()
            message = node.attrib.get("message") or text
            failed_cases.append(
                {
                    "name": testcase.attrib.get("name") or "",
                    "classname": testcase.attrib.get("classname") or "",
                    "file": testcase.attrib.get("file") or "",
                    "message": (message or "")[:1200],
                }
            )

    return {
        "path": str(junit_path),
        "exists": True,
        "tests": tests,
        "failures": failures,
        "errors": errors,
        "skipped": skipped,
        "time_seconds": round(time_seconds, 3),
        "failed_cases": failed_cases,
    }


def _extract_candidate_files(case: dict[str, Any]) -> list[str]:
    candidates: list[str] = []
    for key in ["file", "classname"]:
        value = str(case.get(key) or "").strip()
        if value and value not in candidates:
            candidates.append(value)
    message = str(case.get("message") or "")
    pattern = re.compile(r"([A-Za-z0-9_./\\-]+\.(?:py|js|jsx|ts|tsx))")
    for item in pattern.findall(message):
        norm = item.replace("\\", "/")
        if norm not in candidates:
            candidates.append(norm)
    return candidates[:4]


def _diagnose_failed_case(suite_name: str, case: dict[str, Any]) -> dict[str, Any]:
    message = str(case.get("message") or "")
    message_lower = message.lower()
    probable_cause = "通用失败（需结合日志定位）"
    suggested_actions = [
        "先打开对应 suite 的 log 文件，定位首个错误栈而不是末尾汇总。",
        "修复后仅重跑失败用例，再执行一键回归确认无连锁回归。",
    ]

    if re.search(r"modulenotfounderror|cannot find module|importerror", message_lower):
        probable_cause = "依赖或导入路径错误"
        suggested_actions = [
            "检查依赖是否已安装、版本是否匹配（Python requirements 或 npm lock）。",
            "检查 import 路径大小写和相对路径是否正确，尤其在 CI/Linux 环境下。",
        ]
    elif re.search(r"assertionerror|expected .* to|assert .*==", message_lower):
        probable_cause = "断言不匹配（业务逻辑或预期数据变更）"
        suggested_actions = [
            "核对用例 expected 与当前实现是否一致，优先判断是代码回归还是测试基线过期。",
            "如果是需求变更导致，更新测试数据与断言并补充变更说明。",
        ]
    elif re.search(r"typeerror|attributeerror|cannot read properties of undefined|null", message_lower):
        probable_cause = "空值/类型处理不完整"
        suggested_actions = [
            "在失败路径补充空值保护与类型校验，避免直接访问空对象字段。",
            "为该空值分支补充回归测试，防止再次回归。",
        ]
    elif re.search(r"operationalerror|connection refused|could not connect|timeout|timed out", message_lower):
        probable_cause = "外部依赖不可用或超时配置不足"
        suggested_actions = [
            "确认数据库/缓存/向量库/对象存储连接参数和服务状态。",
            "增加重试或超时容忍，并在测试前做依赖健康检查。",
        ]
    elif re.search(r"403|401|forbidden|unauthorized|permission", message_lower):
        probable_cause = "权限模型或角色头注入不符合预期"
        suggested_actions = [
            "核对测试中角色设置（如 X-User-Role）与服务端 RBAC 规则。",
            "确认未授权场景与授权场景的断言分别正确。",
        ]
    elif re.search(r"validationerror|missing|required|keyerror", message_lower):
        probable_cause = "请求/响应字段契约不一致"
        suggested_actions = [
            "对照 OpenAPI 或接口文档核对字段名、类型、必填约束。",
            "优先修复字段兼容，必要时补充兼容层与契约测试。",
        ]

    return {
        "suite": suite_name,
        "test_name": case.get("name") or "",
        "classname": case.get("classname") or "",
        "probable_cause": probable_cause,
        "candidate_files": _extract_candidate_files(case),
        "message_excerpt": (message or "")[:360],
        "suggested_actions": suggested_actions,
    }


def _build_markdown_report(report: dict[str, Any]) -> str:
    lines: list[str] = []
    lines.append(f"# Fullstack Test Report `{report['run_id']}`")
    lines.append("")
    lines.append(f"- generated_at: `{report['generated_at']}`")
    lines.append(f"- overall_status: `{report['overall_status']}`")
    lines.append(f"- total_tests: `{report['totals']['tests']}`")
    lines.append(f"- total_failures: `{report['totals']['failures']}`")
    lines.append(f"- total_errors: `{report['totals']['errors']}`")
    lines.append("")
    lines.append("## Suite Summary")
    lines.append("")
    lines.append("| suite | status | tests | failures | errors | skipped | exit_code | log |")
    lines.append("|---|---:|---:|---:|---:|---:|---:|---|")
    for item in report["suites"]:
        lines.append(
            "| {suite} | {status} | {tests} | {failures} | {errors} | {skipped} | {exit_code} | `{log}` |".format(
                suite=item["suite"],
                status=item["status"],
                tests=item["tests"],
                failures=item["failures"],
                errors=item["errors"],
                skipped=item["skipped"],
                exit_code=item["exit_code"],
                log=item["log_path"],
            )
        )

    lines.append("")
    lines.append("## Failure Diagnosis")
    lines.append("")
    if not report["failure_diagnosis"]:
        lines.append("- 无失败用例。")
    else:
        for idx, issue in enumerate(report["failure_diagnosis"], start=1):
            lines.append(
                f"{idx}. `{issue['suite']}` / `{issue['test_name']}` -> {issue['probable_cause']}"
            )
            if issue["candidate_files"]:
                lines.append(f"   candidate_files: `{', '.join(issue['candidate_files'])}`")
            lines.append(f"   message: `{issue['message_excerpt']}`")
            lines.append(f"   action_1: {issue['suggested_actions'][0]}")
            lines.append(f"   action_2: {issue['suggested_actions'][1]}")

    lines.append("")
    lines.append("## Artifacts")
    lines.append("")
    lines.append(f"- json_report: `{report['artifacts']['json_report']}`")
    lines.append(f"- backend_junit: `{report['artifacts']['backend_junit']}`")
    lines.append(f"- frontend_junit: `{report['artifacts']['frontend_junit']}`")
    lines.append(f"- frontend_build_log: `{report['artifacts']['frontend_build_log']}`")

    return "\n".join(lines) + "\n"


def _resolve_npm_cmd() -> str:
    return "npm.cmd" if sys.platform.startswith("win") else "npm"


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run one-click fullstack tests with continue-on-error and unified report."
    )
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--md-output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    parser.add_argument(
        "--frontend-install",
        choices=["auto", "always", "never"],
        default="auto",
        help="whether to run npm ci before frontend tests",
    )
    args = parser.parse_args()

    ts = _timestamp()
    REPORT_DIR.mkdir(parents=True, exist_ok=True)

    backend_junit = REPORT_DIR / f"backend_junit_{ts}.xml"
    frontend_junit = REPORT_DIR / f"frontend_junit_{ts}.xml"

    # Vitest default output is configured in package.json test:ci. Keep a stable file
    # for compatibility and copy it to timestamped artifact after execution.
    frontend_junit_default = REPORT_DIR / "frontend_junit.xml"
    if frontend_junit_default.exists():
        frontend_junit_default.unlink()

    steps: list[dict[str, Any]] = []
    npm_cmd = _resolve_npm_cmd()

    if args.frontend_install == "always" or (
        args.frontend_install == "auto" and not (FRONTEND_ROOT / "node_modules").exists()
    ):
        steps.append(
            _run_command(
                name="frontend_install",
                cmd=[npm_cmd, "ci"],
                cwd=FRONTEND_ROOT,
                log_path=REPORT_DIR / f"frontend_install_{ts}.log",
            )
        )

    steps.append(
        _run_command(
            name="backend_pytest",
            cmd=[sys.executable, "-m", "pytest", "-q", "--maxfail=0", "--junitxml", str(backend_junit)],
            cwd=BACKEND_ROOT,
            log_path=REPORT_DIR / f"backend_pytest_{ts}.log",
        )
    )

    steps.append(
        _run_command(
            name="frontend_vitest",
            cmd=[npm_cmd, "run", "test:ci"],
            cwd=FRONTEND_ROOT,
            log_path=REPORT_DIR / f"frontend_vitest_{ts}.log",
        )
    )

    steps.append(
        _run_command(
            name="frontend_build",
            cmd=[npm_cmd, "run", "build"],
            cwd=FRONTEND_ROOT,
            log_path=REPORT_DIR / f"frontend_build_{ts}.log",
        )
    )

    if frontend_junit_default.exists():
        frontend_junit_default.replace(frontend_junit)

    backend_junit_metrics = _parse_junit(backend_junit)
    frontend_junit_metrics = _parse_junit(frontend_junit)

    suite_rows = []
    for suite_name, junit_metrics in [
        ("backend_pytest", backend_junit_metrics),
        ("frontend_vitest", frontend_junit_metrics),
    ]:
        step = next((item for item in steps if item["name"] == suite_name), None)
        exit_code = int(step["exit_code"]) if step else 1
        fail_count = int(junit_metrics["failures"]) + int(junit_metrics["errors"])
        status = "pass" if exit_code == 0 and fail_count == 0 else "fail"
        suite_rows.append(
            {
                "suite": suite_name,
                "status": status,
                "tests": int(junit_metrics["tests"]),
                "failures": int(junit_metrics["failures"]),
                "errors": int(junit_metrics["errors"]),
                "skipped": int(junit_metrics["skipped"]),
                "time_seconds": float(junit_metrics["time_seconds"]),
                "exit_code": exit_code,
                "log_path": step["log_path"] if step else "",
                "junit_path": junit_metrics["path"],
                "failed_cases": junit_metrics["failed_cases"],
            }
        )

    build_step = next(item for item in steps if item["name"] == "frontend_build")
    suite_rows.append(
        {
            "suite": "frontend_build",
            "status": "pass" if int(build_step["exit_code"]) == 0 else "fail",
            "tests": 0,
            "failures": 0,
            "errors": 0,
            "skipped": 0,
            "time_seconds": 0.0,
            "exit_code": int(build_step["exit_code"]),
            "log_path": build_step["log_path"],
            "junit_path": "",
            "failed_cases": [],
        }
    )

    failure_diagnosis: list[dict[str, Any]] = []
    for row in suite_rows:
        for case in row.get("failed_cases", []):
            failure_diagnosis.append(_diagnose_failed_case(row["suite"], case))

    totals = {
        "tests": sum(int(row["tests"]) for row in suite_rows),
        "failures": sum(int(row["failures"]) for row in suite_rows),
        "errors": sum(int(row["errors"]) for row in suite_rows),
        "skipped": sum(int(row["skipped"]) for row in suite_rows),
    }

    overall_status = "pass" if all(row["status"] == "pass" for row in suite_rows) else "fail"
    run_id = f"fullstack-{ts}"
    json_output = Path(args.output) if args.output else REPORT_DIR / f"fullstack_test_report_{ts}.json"
    md_output = Path(args.md_output) if args.md_output else REPORT_DIR / f"fullstack_test_report_{ts}.md"

    report = {
        "run_id": run_id,
        "generated_at": _utc_now_iso(),
        "overall_status": overall_status,
        "execution_policy": {
            "continue_on_failure": True,
            "strict": bool(args.strict),
        },
        "steps": steps,
        "suites": suite_rows,
        "totals": totals,
        "failure_diagnosis": failure_diagnosis,
        "artifacts": {
            "json_report": str(json_output),
            "markdown_report": str(md_output),
            "backend_junit": str(backend_junit),
            "frontend_junit": str(frontend_junit),
            "frontend_build_log": str(build_step["log_path"]),
        },
    }

    json_output.parent.mkdir(parents=True, exist_ok=True)
    md_output.parent.mkdir(parents=True, exist_ok=True)
    json_text = json.dumps(report, ensure_ascii=False, indent=2)
    json_output.write_text(json_text + "\n", encoding="utf-8")
    md_output.write_text(_build_markdown_report(report), encoding="utf-8")
    print(json_text)

    if args.strict and overall_status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
