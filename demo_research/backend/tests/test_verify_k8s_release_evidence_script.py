from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def test_verify_k8s_release_evidence_script_pass(tmp_path: Path):
    backend_root = Path(__file__).resolve().parents[1]
    deploy = tmp_path / "deploy.json"
    rollback = tmp_path / "rollback.json"
    out = tmp_path / "verify.json"
    deploy.write_text(
        json.dumps({"status": "success", "mode": "k8s", "k8s_dry_run": False}, ensure_ascii=False),
        encoding="utf-8",
    )
    rollback.write_text(
        json.dumps({"status": "success", "mode": "k8s", "k8s_dry_run": False}, ensure_ascii=False),
        encoding="utf-8",
    )

    cmd = [
        sys.executable,
        "scripts/verify_k8s_release_evidence.py",
        "--deploy-report",
        str(deploy),
        "--rollback-report",
        str(rollback),
        "--strict",
        "--output",
        str(out),
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 0
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert payload["status"] == "pass"
