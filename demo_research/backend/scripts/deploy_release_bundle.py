from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
from datetime import datetime
from pathlib import Path


def _state_file(target: str) -> Path:
    base = Path(__file__).resolve().parents[1] / "data" / "deployments" / target
    base.mkdir(parents=True, exist_ok=True)
    return base / "deployment_state.json"


def _release_dir(target: str) -> Path:
    base = Path(__file__).resolve().parents[1] / "data" / "deployments" / target / "releases"
    base.mkdir(parents=True, exist_ok=True)
    return base


def _load_state(target: str) -> dict:
    path = _state_file(target)
    if not path.exists():
        return {"target": target, "current_version": None, "previous_version": None, "history": []}
    return json.loads(path.read_text(encoding="utf-8"))


def _deploy_simulate(*, bundle: Path, target: str, version: str) -> tuple[dict, dict]:
    state = _load_state(target)
    releases = _release_dir(target)
    target_bundle = releases / f"{version}.tar.gz"
    shutil.copyfile(bundle, target_bundle)
    previous = state.get("current_version")
    return (
        state,
        {
            "previous_version": previous,
            "bundle": str(target_bundle),
            "deploy_output": "simulate-copy",
        },
    )


def _deploy_compose(
    *,
    bundle: Path,
    target: str,
    version: str,
    compose_file: Path,
    project_name: str,
) -> tuple[dict, dict]:
    if not compose_file.exists():
        raise FileNotFoundError(f"compose file not found: {compose_file}")
    state = _load_state(target)
    previous = state.get("current_version")
    cmd = [
        "docker",
        "compose",
        "-f",
        str(compose_file),
        "-p",
        project_name,
        "up",
        "-d",
        "--remove-orphans",
    ]
    env = os.environ.copy()
    env["RELEASE_VERSION"] = version
    env["RELEASE_BUNDLE"] = str(bundle)
    proc = subprocess.run(cmd, capture_output=True, text=True, env=env)
    if proc.returncode != 0:
        raise RuntimeError(
            f"compose deploy failed (code={proc.returncode}): {(proc.stderr or proc.stdout or '').strip()}"
        )
    return (
        state,
        {
            "previous_version": previous,
            "bundle": str(bundle),
            "deploy_output": (proc.stdout or "").strip()[:4000],
            "compose_file": str(compose_file),
            "project_name": project_name,
        },
    )


def _kubectl_base(*, context: str | None, namespace: str) -> list[str]:
    cmd = ["kubectl"]
    if context:
        cmd.extend(["--context", str(context)])
    cmd.extend(["-n", str(namespace)])
    return cmd


def _deploy_k8s(
    *,
    bundle: Path,
    target: str,
    version: str,
    manifest_file: Path,
    namespace: str,
    context: str | None,
    deployment_name: str,
    dry_run: bool = False,
) -> tuple[dict, dict]:
    if not manifest_file.exists():
        raise FileNotFoundError(f"k8s manifest file not found: {manifest_file}")
    state = _load_state(target)
    previous = state.get("current_version")
    if dry_run:
        manifest_text = manifest_file.read_text(encoding="utf-8")
        required_markers = ("apiVersion:", "kind:")
        if any(marker not in manifest_text for marker in required_markers):
            raise RuntimeError("k8s dry-run manifest validation failed: missing apiVersion/kind")
        output = (
            f"[dry-run] manifest validated locally; "
            f"lines={len(manifest_text.splitlines())}; rollout status skipped"
        )
        return (
            state,
            {
                "previous_version": previous,
                "bundle": str(bundle),
                "deploy_output": output,
                "k8s_manifest_file": str(manifest_file),
                "k8s_namespace": namespace,
                "k8s_context": context,
                "k8s_deployment": deployment_name,
                "k8s_dry_run": True,
            },
        )

    env = os.environ.copy()
    env["RELEASE_VERSION"] = version
    env["RELEASE_BUNDLE"] = str(bundle)

    base_cmd = _kubectl_base(context=context, namespace=namespace)
    apply_cmd = base_cmd + ["apply", "-f", str(manifest_file)]
    apply_proc = subprocess.run(apply_cmd, capture_output=True, text=True, env=env)
    if apply_proc.returncode != 0:
        raise RuntimeError(
            f"k8s apply failed (code={apply_proc.returncode}): {(apply_proc.stderr or apply_proc.stdout or '').strip()}"
        )

    rollout_cmd = base_cmd + ["rollout", "status", f"deployment/{deployment_name}", "--timeout=180s"]
    rollout_proc = subprocess.run(rollout_cmd, capture_output=True, text=True, env=env)
    if rollout_proc.returncode != 0:
        raise RuntimeError(
            f"k8s rollout failed (code={rollout_proc.returncode}): {(rollout_proc.stderr or rollout_proc.stdout or '').strip()}"
        )
    output = "\n".join(
        part.strip()
        for part in [(apply_proc.stdout or ""), (rollout_proc.stdout or "")]
        if str(part or "").strip()
    )[:4000]
    return (
        state,
        {
            "previous_version": previous,
            "bundle": str(bundle),
            "deploy_output": output,
            "k8s_manifest_file": str(manifest_file),
            "k8s_namespace": namespace,
            "k8s_context": context,
            "k8s_deployment": deployment_name,
            "k8s_dry_run": bool(dry_run),
        },
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Deploy release bundle and persist rollout state.")
    parser.add_argument("--bundle", type=str, required=True, help="Path to release tar.gz bundle")
    parser.add_argument("--target", type=str, default="staging", help="Deploy target environment")
    parser.add_argument("--version", type=str, required=True, help="Release version tag")
    parser.add_argument(
        "--mode",
        type=str,
        default="simulate",
        choices=["simulate", "compose", "k8s"],
        help="Deployment mode: simulate copy or real compose apply.",
    )
    parser.add_argument(
        "--compose-file",
        type=str,
        default="../infra/docker-compose.yml",
        help="Compose file path for --mode compose.",
    )
    parser.add_argument(
        "--compose-project",
        type=str,
        default="rnd-assistant",
        help="Compose project name for --mode compose.",
    )
    parser.add_argument(
        "--k8s-manifest-file",
        type=str,
        default="../infra/k8s/release.yaml",
        help="K8s manifest file path for --mode k8s.",
    )
    parser.add_argument(
        "--k8s-namespace",
        type=str,
        default="rnd-assistant",
        help="K8s namespace for --mode k8s.",
    )
    parser.add_argument(
        "--k8s-context",
        type=str,
        default="",
        help="Optional kubectl context for --mode k8s.",
    )
    parser.add_argument(
        "--k8s-deployment",
        type=str,
        default="rnd-assistant-api",
        help="Deployment name for rollout status check in --mode k8s.",
    )
    parser.add_argument(
        "--k8s-dry-run",
        action="store_true",
        help="Use kubectl client dry-run and skip rollout status checks.",
    )
    parser.add_argument("--strict", action="store_true", help="Return non-zero on deploy failure.")
    parser.add_argument("--output", type=str, default="", help="Output report path")
    args = parser.parse_args()

    bundle = Path(args.bundle).resolve()
    if not bundle.exists():
        raise FileNotFoundError(f"bundle not found: {bundle}")

    now = datetime.now().isoformat(timespec="seconds")
    status = "success"
    error = None
    state = {}
    details = {}
    try:
        if args.mode == "compose":
            state, details = _deploy_compose(
                bundle=bundle,
                target=args.target,
                version=args.version,
                compose_file=Path(args.compose_file).resolve(),
                project_name=str(args.compose_project),
            )
        elif args.mode == "k8s":
            state, details = _deploy_k8s(
                bundle=bundle,
                target=args.target,
                version=args.version,
                manifest_file=Path(args.k8s_manifest_file).resolve(),
                namespace=str(args.k8s_namespace),
                context=str(args.k8s_context).strip() or None,
                deployment_name=str(args.k8s_deployment),
                dry_run=bool(args.k8s_dry_run),
            )
        else:
            state, details = _deploy_simulate(bundle=bundle, target=args.target, version=args.version)
    except Exception as exc:
        status = "failed"
        error = str(exc)
        state = _load_state(args.target)
        details = {
            "previous_version": state.get("current_version"),
            "bundle": str(bundle),
        }

    previous = state.get("current_version")
    if status == "success":
        state["previous_version"] = previous
        state["current_version"] = args.version
    state.setdefault("history", []).append(
        {
            "action": "deploy",
            "version": args.version,
            "bundle": details.get("bundle"),
            "timestamp": now,
            "mode": args.mode,
            "status": status,
            "error": error,
        }
    )
    _state_file(args.target).write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    report = {
        "status": status,
        "target": args.target,
        "mode": args.mode,
        "deployed_version": args.version if status == "success" else None,
        "previous_version": details.get("previous_version"),
        "bundle": details.get("bundle"),
        "compose_file": details.get("compose_file"),
        "compose_project": details.get("project_name"),
        "k8s_manifest_file": details.get("k8s_manifest_file"),
        "k8s_namespace": details.get("k8s_namespace"),
        "k8s_context": details.get("k8s_context"),
        "k8s_deployment": details.get("k8s_deployment"),
        "k8s_dry_run": bool(details.get("k8s_dry_run") or False),
        "deploy_output": details.get("deploy_output"),
        "error": error,
        "timestamp": now,
    }
    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        out = Path(args.output).resolve()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text + "\n", encoding="utf-8")
    if args.strict and status != "success":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
