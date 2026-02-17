from __future__ import annotations

import argparse
import json
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify k8s release evidence report.")
    parser.add_argument("--deploy-report", type=str, required=True)
    parser.add_argument("--rollback-report", type=str, required=True)
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    deploy = json.loads(Path(args.deploy_report).read_text(encoding="utf-8"))
    rollback = json.loads(Path(args.rollback_report).read_text(encoding="utf-8"))

    checks = {
        "deploy_success": str(deploy.get("status")) == "success",
        "rollback_success": str(rollback.get("status")) == "success",
        "deploy_mode_k8s": str(deploy.get("mode")) == "k8s",
        "rollback_mode_k8s": str(rollback.get("mode")) == "k8s",
        "not_dry_run": not bool(deploy.get("k8s_dry_run")) and not bool(rollback.get("k8s_dry_run")),
    }
    status = "pass" if all(checks.values()) else "fail"
    payload = {"status": status, "checks": checks, "deploy_report": args.deploy_report, "rollback_report": args.rollback_report}
    text = json.dumps(payload, ensure_ascii=False, indent=2)
    print(text)

    if args.output:
        output_path = Path(args.output).resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text + "\n", encoding="utf-8")

    if args.strict and status != "pass":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

