from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path


def test_deploy_and_rollback_simulate_mode(tmp_path: Path):
    backend_root = Path(__file__).resolve().parents[1]
    target = f"pytest-release-{tmp_path.name}"
    bundle = tmp_path / "bundle.tar.gz"
    bundle.write_bytes(b"fake bundle content")
    deploy_report = tmp_path / "deploy.json"
    deploy_report_v2 = tmp_path / "deploy_v2.json"
    rollback_report = tmp_path / "rollback.json"

    deploy_cmd = [
        sys.executable,
        "scripts/deploy_release_bundle.py",
        "--bundle",
        str(bundle),
        "--target",
        target,
        "--version",
        "v0.0.1",
        "--mode",
        "simulate",
        "--output",
        str(deploy_report),
        "--strict",
    ]
    deploy_proc = subprocess.run(deploy_cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert deploy_proc.returncode == 0
    deploy_payload = json.loads(deploy_report.read_text(encoding="utf-8"))
    assert deploy_payload["status"] == "success"
    assert deploy_payload["mode"] == "simulate"

    deploy_cmd_v2 = [
        sys.executable,
        "scripts/deploy_release_bundle.py",
        "--bundle",
        str(bundle),
        "--target",
        target,
        "--version",
        "v0.0.2",
        "--mode",
        "simulate",
        "--output",
        str(deploy_report_v2),
        "--strict",
    ]
    deploy_proc_v2 = subprocess.run(deploy_cmd_v2, cwd=str(backend_root), capture_output=True, text=True)
    assert deploy_proc_v2.returncode == 0
    deploy_payload_v2 = json.loads(deploy_report_v2.read_text(encoding="utf-8"))
    assert deploy_payload_v2["status"] == "success"

    rollback_cmd = [
        sys.executable,
        "scripts/rollback_release_bundle.py",
        "--target",
        target,
        "--mode",
        "simulate",
        "--output",
        str(rollback_report),
        "--strict",
    ]
    rollback_proc = subprocess.run(rollback_cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert rollback_proc.returncode == 0
    rollback_payload = json.loads(rollback_report.read_text(encoding="utf-8"))
    assert rollback_payload["status"] == "success"
    assert rollback_payload["mode"] == "simulate"
    assert rollback_payload["rollback_version"] == "v0.0.1"


def test_deploy_compose_mode_strict_fails_when_compose_file_missing(tmp_path: Path):
    backend_root = Path(__file__).resolve().parents[1]
    target = f"pytest-release-compose-{tmp_path.name}"
    bundle = tmp_path / "bundle.tar.gz"
    bundle.write_bytes(b"fake bundle content")
    report_file = tmp_path / "deploy_compose_fail.json"

    cmd = [
        sys.executable,
        "scripts/deploy_release_bundle.py",
        "--bundle",
        str(bundle),
        "--target",
        target,
        "--version",
        "v0.0.2",
        "--mode",
        "compose",
        "--compose-file",
        str(tmp_path / "missing-compose.yml"),
        "--output",
        str(report_file),
        "--strict",
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 2
    payload = json.loads(report_file.read_text(encoding="utf-8"))
    assert payload["status"] == "failed"
    assert payload["mode"] == "compose"


def test_deploy_k8s_mode_strict_fails_when_manifest_missing(tmp_path: Path):
    backend_root = Path(__file__).resolve().parents[1]
    target = f"pytest-release-k8s-{tmp_path.name}"
    bundle = tmp_path / "bundle.tar.gz"
    bundle.write_bytes(b"fake bundle content")
    report_file = tmp_path / "deploy_k8s_fail.json"

    cmd = [
        sys.executable,
        "scripts/deploy_release_bundle.py",
        "--bundle",
        str(bundle),
        "--target",
        target,
        "--version",
        "v0.0.3",
        "--mode",
        "k8s",
        "--k8s-manifest-file",
        str(tmp_path / "missing-release.yaml"),
        "--output",
        str(report_file),
        "--strict",
    ]
    proc = subprocess.run(cmd, cwd=str(backend_root), capture_output=True, text=True)
    assert proc.returncode == 2
    payload = json.loads(report_file.read_text(encoding="utf-8"))
    assert payload["status"] == "failed"
    assert payload["mode"] == "k8s"
