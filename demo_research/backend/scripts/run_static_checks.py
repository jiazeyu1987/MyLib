from __future__ import annotations

import argparse
import json
import py_compile
import sys
from pathlib import Path

import yaml

BACKEND_ROOT = Path(__file__).resolve().parents[1]


def _collect_python_files() -> list[Path]:
    files = []
    for rel in ["app", "scripts", "tests"]:
        root = BACKEND_ROOT / rel
        if not root.exists():
            continue
        files.extend(root.rglob("*.py"))
    return sorted(files)


def _check_python_compile() -> tuple[list[str], list[str]]:
    passed = []
    failed = []
    for file_path in _collect_python_files():
        try:
            py_compile.compile(str(file_path), doraise=True)
            passed.append(str(file_path.relative_to(BACKEND_ROOT)))
        except Exception as exc:
            failed.append(f"{file_path.relative_to(BACKEND_ROOT)}: {exc}")
    return passed, failed


def _check_openapi() -> tuple[bool, str]:
    path = BACKEND_ROOT.parent / "doc" / "spec" / "assets" / "openapi_mvp.yaml"
    if not path.exists():
        return False, "openapi file missing"
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8"))
    except Exception as exc:
        return False, f"openapi parse failed: {exc}"
    if not isinstance(payload, dict) or "paths" not in payload:
        return False, "openapi invalid: missing paths"
    return True, "ok"


def main() -> int:
    parser = argparse.ArgumentParser(description="Run static checks for CI quality gate.")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    compiled_ok, compile_errors = _check_python_compile()
    openapi_ok, openapi_msg = _check_openapi()

    report = {
        "summary": {
            "python_files_checked": len(compiled_ok) + len(compile_errors),
            "python_compile_errors": len(compile_errors),
            "openapi_ok": openapi_ok,
        },
        "details": {
            "openapi": openapi_msg,
            "python_compile_errors": compile_errors,
        },
        "status": "pass" if not compile_errors and openapi_ok else "fail",
    }

    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        out = Path(args.output)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text + "\n", encoding="utf-8")

    if args.strict and report["status"] != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
