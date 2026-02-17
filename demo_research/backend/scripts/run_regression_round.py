from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from uuid import uuid4

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.services.time_utils import utc_iso


def _parse_pytest_summary(text: str) -> dict:
    passed = 0
    failed = 0
    skipped = 0
    duration_sec = None

    passed_match = re.search(r"(\d+)\s+passed", text)
    failed_match = re.search(r"(\d+)\s+failed", text)
    skipped_match = re.search(r"(\d+)\s+skipped", text)
    duration_match = re.search(r"in\s+([0-9.]+)s", text)
    if passed_match:
        passed = int(passed_match.group(1))
    if failed_match:
        failed = int(failed_match.group(1))
    if skipped_match:
        skipped = int(skipped_match.group(1))
    if duration_match:
        duration_sec = float(duration_match.group(1))

    return {
        "passed": passed,
        "failed": failed,
        "skipped": skipped,
        "duration_sec": duration_sec,
    }


def _parse_junit_xml(path: Path) -> dict:
    if not path.exists():
        return {"tests": [], "counts": {"passed": 0, "failed": 0, "skipped": 0}}
    tree = ET.parse(str(path))
    root = tree.getroot()
    tests = []
    counts = {"passed": 0, "failed": 0, "skipped": 0}
    for testcase in root.iter("testcase"):
        classname = str(testcase.attrib.get("classname") or "")
        name = str(testcase.attrib.get("name") or "")
        nodeid = f"{classname.replace('.', '/')}.py::{name}" if classname else name
        status = "passed"
        if testcase.find("failure") is not None or testcase.find("error") is not None:
            status = "failed"
        elif testcase.find("skipped") is not None:
            status = "skipped"
        counts[status] += 1
        tests.append({"nodeid": nodeid, "status": status})
    return {"tests": tests, "counts": counts}


def main() -> int:
    parser = argparse.ArgumentParser(description="Run regression round and archive summary report.")
    parser.add_argument("--round-id", type=str, default="")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    round_id = args.round_id.strip() or f"reg-{uuid4().hex[:10]}"
    junit_xml = BACKEND_ROOT / "data" / "reports" / f"junit_{round_id}.xml"
    junit_xml.parent.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "--junitxml", str(junit_xml)],
        cwd=str(BACKEND_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    output_text = (proc.stdout or "") + "\n" + (proc.stderr or "")
    summary = _parse_pytest_summary(output_text)
    status = "pass" if proc.returncode == 0 and summary["failed"] == 0 else "fail"

    junit = _parse_junit_xml(junit_xml)
    report = {
        "round_id": round_id,
        "generated_at": utc_iso(),
        "status": status,
        "return_code": int(proc.returncode),
        "summary": summary,
        "junit_xml": str(junit_xml),
        "junit_counts": junit["counts"],
        "testcases": junit["tests"],
        "raw_output_tail": output_text.splitlines()[-60:],
    }

    default_output = BACKEND_ROOT / "data" / "reports" / f"regression_round_{round_id}.json"
    output_path = Path(args.output) if args.output else default_output
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))

    if args.strict and status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
