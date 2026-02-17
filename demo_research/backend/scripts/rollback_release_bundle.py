from __future__ import annotations

import argparse
import json
import os
import subprocess
from datetime import datetime
from pathlib import Path


def _state_file(target: str) -> Path:
    return Path(__file__).resolve().parents[1] / "data" / "deployments" / target / "deployment_state.json"


def _load_state(target: str) -> dict:
    path = _state_file(target)
    if not path.exists():
        raise FileNotFoundError(f"deployment state not found for target={target}")
    return json.loads(path.read_text(encoding="utf-8"))


def _rollback_compose(*, previous_version: str, compose_file: Path, project_name: str) -> str:
    if not compose_file.exists():
        raise FileNotFoundError(f"compose file not found: {compose_file}")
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
    env["RELEASE_VERSION"] = previous_version
    proc = subprocess.run(cmd, capture_output=True, text=True, env=env)
    if proc.returncode != 0:
        raise RuntimeError(
            f"compose rollback failed (code={proc.returncode}): {(proc.stderr or proc.stdout or '').strip()}"
        )
    return (proc.stdout or "").strip()[:4000]


def _kubectl_base(*, context: str | None, namespace: str) -> list[str]:
    cmd = ["kubectl"]
    if context:
        cmd.extend(["--context", str(context)])
    cmd.extend(["-n", str(namespace)])
    return cmd


def _rollback_k8s(
    *,
    previous_version: str,
    namespace: str,
    context: str | None,
    deployment_name: str,
    dry_run: bool = False,
) -> str:
    if dry_run:
        return "[dry-run] rollout undo skipped; state switched locally"
    base = _kubectl_base(context=context, namespace=namespace)
    undo_cmd = base + ["rollout", "undo", f"deployment/{deployment_name}"]
    env = os.environ.copy()
    env["RELEASE_VERSION"] = previous_version
    undo_proc = subprocess.run(undo_cmd, capture_output=True, text=True, env=env)
    if undo_proc.returncode != 0:
        raise RuntimeError(
            f"k8s rollback undo failed (code={undo_proc.returncode}): {(undo_proc.stderr or undo_proc.stdout or '').strip()}"
        )
    status_cmd = base + ["rollout", "status", f"deployment/{deployment_name}", "--timeout=180s"]
    status_proc = subprocess.run(status_cmd, capture_output=True, text=True, env=env)
    if status_proc.returncode != 0:
        raise RuntimeError(
            f"k8s rollback rollout-status failed (code={status_proc.returncode}): {(status_proc.stderr or status_proc.stdout or '').strip()}"
        )
    return "\n".join(
        part.strip()
        for part in [(undo_proc.stdout or ""), (status_proc.stdout or "")]
        if str(part or "").strip()
    )[:4000]


def main() -> int:
    parser = argparse.ArgumentParser(description="Rollback deployed version to previous one.")
    parser.add_argument("--target", type=str, default="staging")
    parser.add_argument(
        "--mode",
        type=str,
        default="simulate",
        choices=["simulate", "compose", "k8s"],
        help="Rollback mode: simulate state switch or compose apply previous version.",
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
        help="Deployment name for --mode k8s.",
    )
    parser.add_argument(
        "--k8s-dry-run",
        action="store_true",
        help="Skip cluster calls and only perform local rollback rehearsal in k8s mode.",
    )
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    state = _load_state(args.target)
    current = state.get("current_version")
    previous = state.get("previous_version")
    now = datetime.now().isoformat(timespec="seconds")

    if not previous:
        report = {
            "status": "failed",
            "target": args.target,
            "current_version": current,
            "rollback_version": None,
            "reason": "no previous_version available",
            "timestamp": now,
        }
        text = json.dumps(report, ensure_ascii=False, indent=2)
        print(text)
        if args.output:
            out = Path(args.output).resolve()
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(text + "\n", encoding="utf-8")
        return 2 if args.strict else 0

    status = "success"
    error = None
    output_text = None
    try:
        if args.mode == "compose":
            output_text = _rollback_compose(
                previous_version=str(previous),
                compose_file=Path(args.compose_file).resolve(),
                project_name=str(args.compose_project),
            )
        elif args.mode == "k8s":
            output_text = _rollback_k8s(
                previous_version=str(previous),
                namespace=str(args.k8s_namespace),
                context=str(args.k8s_context).strip() or None,
                deployment_name=str(args.k8s_deployment),
                dry_run=bool(args.k8s_dry_run),
            )
    except Exception as exc:
        status = "failed"
        error = str(exc)

    if status == "success":
        state["current_version"] = previous
        state["previous_version"] = current
    state.setdefault("history", []).append(
        {
            "action": "rollback",
            "from_version": current,
            "to_version": previous,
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
        "from_version": current,
        "rollback_version": previous if status == "success" else None,
        "compose_file": str(Path(args.compose_file).resolve()) if args.mode == "compose" else None,
        "compose_project": str(args.compose_project) if args.mode == "compose" else None,
        "k8s_namespace": str(args.k8s_namespace) if args.mode == "k8s" else None,
        "k8s_context": str(args.k8s_context) if args.mode == "k8s" else None,
        "k8s_deployment": str(args.k8s_deployment) if args.mode == "k8s" else None,
        "k8s_dry_run": bool(args.k8s_dry_run) if args.mode == "k8s" else False,
        "rollback_output": output_text,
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
