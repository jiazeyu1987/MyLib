from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def test_generate_external_stability_report_script(tmp_path: Path):
    backend_root = Path(__file__).resolve().parents[1]
    out = tmp_path / "external_stability.json"
    cmd = [
        sys.executable,
        "scripts/generate_external_stability_report.py",
        "--days",
        "7",
        "--min-runs",
        "1",
        "--success-rate-threshold",
        "0.0",
        "--output",
        str(out),
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 0
    assert out.exists()
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert "status" in payload
    assert "summary" in payload
    assert "daily_matrix" in payload
