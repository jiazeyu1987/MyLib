from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def test_object_store_integration_script(tmp_path: Path):
    backend_root = Path(__file__).resolve().parents[1]
    out = tmp_path / "object_store_integration.json"
    cmd = [
        sys.executable,
        "scripts/run_object_store_integration.py",
        "--strict",
        "--output",
        str(out),
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 0
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert payload["status"] == "pass"
    assert payload["checks"]["manifest_records"] is True
