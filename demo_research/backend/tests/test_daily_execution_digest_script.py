from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def test_generate_daily_execution_digest_pass_strict(tmp_path: Path):
    backend_root = Path(__file__).resolve().parents[1]
    fullstack = tmp_path / "fullstack.json"
    acceptance = tmp_path / "acceptance.json"
    nfr = tmp_path / "nfr.json"
    coverage = tmp_path / "coverage-summary.json"
    out = tmp_path / "daily_digest.json"
    md = tmp_path / "daily_digest.md"

    fullstack.write_text(
        json.dumps(
            {
                "run_id": "fullstack-1",
                "overall_status": "pass",
                "totals": {"tests": 10, "failures": 0, "errors": 0},
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    acceptance.write_text(
        json.dumps({"report": {"report_id": "acc-1", "overall_status": "pass"}}, ensure_ascii=False),
        encoding="utf-8",
    )
    nfr.write_text(
        json.dumps(
            {
                "report_id": "nfr-1",
                "overall_status": "pass",
                "summary": {"query_p95_seconds": 1.2, "proposal_p95_seconds": 2.4},
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    coverage.write_text(
        json.dumps(
            {
                "total": {
                    "lines": {"pct": 35.0},
                    "statements": {"pct": 35.0},
                    "branches": {"pct": 30.0},
                    "functions": {"pct": 25.0},
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    cmd = [
        sys.executable,
        "scripts/generate_daily_execution_digest.py",
        "--date",
        "2026-02-18",
        "--fullstack-report",
        str(fullstack),
        "--acceptance-report",
        str(acceptance),
        "--nfr-report",
        str(nfr),
        "--coverage-summary",
        str(coverage),
        "--require-acceptance",
        "--require-nfr",
        "--require-coverage",
        "--strict",
        "--output",
        str(out),
        "--md-output",
        str(md),
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 0
    assert out.exists()
    assert md.exists()
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert payload["overall_status"] == "pass"
    assert payload["checks"]["fullstack"]["status"] == "pass"
    assert payload["checks"]["acceptance"]["status"] == "pass"
    assert payload["checks"]["nfr"]["status"] == "pass"
    assert payload["checks"]["coverage"]["status"] == "pass"


def test_generate_daily_execution_digest_fail_on_required_fullstack(tmp_path: Path):
    backend_root = Path(__file__).resolve().parents[1]
    fullstack = tmp_path / "fullstack_fail.json"
    out = tmp_path / "daily_digest_fail.json"

    fullstack.write_text(
        json.dumps(
            {
                "run_id": "fullstack-fail",
                "overall_status": "fail",
                "totals": {"tests": 10, "failures": 1, "errors": 0},
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    cmd = [
        sys.executable,
        "scripts/generate_daily_execution_digest.py",
        "--date",
        "2026-02-18",
        "--fullstack-report",
        str(fullstack),
        "--strict",
        "--output",
        str(out),
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 2
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert payload["overall_status"] == "fail"
    assert payload["checks"]["fullstack"]["status"] == "fail"
