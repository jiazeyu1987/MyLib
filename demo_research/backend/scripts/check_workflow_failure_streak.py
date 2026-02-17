from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPORT_DIR = BACKEND_ROOT / "data" / "reports"
DEFAULT_TRIAGE_POLICY = BACKEND_ROOT / "app" / "configs" / "defect_triage_policy.json"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.services.notification_service import send_notification


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _timestamp() -> str:
    return datetime.now().strftime("%Y%m%d_%H%M%S")


def _http_request_json(
    url: str,
    token: str,
    *,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    data = None
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "User-Agent": "rnd-assistant-mvp/1.0",
    }
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, method=method, headers=headers, data=data)
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read().decode("utf-8")
        if not raw.strip():
            return {}
        return json.loads(raw)


def _load_runs(repo: str, token: str, *, per_page: int, branch: str) -> list[dict[str, Any]]:
    query = {"per_page": per_page, "status": "completed"}
    if branch:
        query["branch"] = branch
    url = f"https://api.github.com/repos/{repo}/actions/runs?{urllib.parse.urlencode(query)}"
    payload = _http_request_json(url, token, method="GET")
    return list(payload.get("workflow_runs") or [])


def _calc_failure_streak(
    runs: list[dict[str, Any]],
    *,
    workflow_name: str,
    include_current_failure: bool,
) -> tuple[int, list[dict[str, Any]]]:
    matched = [r for r in runs if str(r.get("name") or "") == workflow_name]
    streak = 0
    window: list[dict[str, Any]] = []
    for item in matched:
        conclusion = str(item.get("conclusion") or "")
        window.append(
            {
                "run_id": item.get("id"),
                "run_number": item.get("run_number"),
                "status": item.get("status"),
                "conclusion": conclusion,
                "html_url": item.get("html_url"),
                "created_at": item.get("created_at"),
            }
        )
        if conclusion == "failure":
            streak += 1
            continue
        break
    if include_current_failure:
        streak += 1
    return streak, window


def _load_triage_policy(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {
            "enabled": True,
            "provider": "github",
            "github": {
                "title_prefix": "[AUTO][FailureStreak]",
                "labels": ["auto-defect", "failure-streak"],
                "default_assignees": [],
                "assignee_map": {},
                "workflow_labels": {},
                "severity_profile": {
                    "high": {"labels": ["severity:high", "sla:24h"], "sla_hours": 24},
                    "critical": {"labels": ["severity:critical", "sla:4h"], "sla_hours": 4},
                },
            },
        }
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    return payload


def _build_issue_title(workflow_name: str, branch: str, *, prefix: str) -> str:
    scope = branch.strip() or "default"
    return f"{prefix} {workflow_name} / {scope}".strip()


def _build_issue_body(
    report: dict[str, Any],
    *,
    sla_hours: int | None = None,
    assignees: list[str] | None = None,
) -> str:
    recent = list(report.get("recent_runs") or [])
    lines = []
    lines.append("## Failure Streak Detected")
    lines.append("")
    lines.append(f"- workflow: `{report.get('workflow_name', '')}`")
    lines.append(f"- branch: `{report.get('branch', '') or 'default'}`")
    lines.append(f"- failure_streak: `{report.get('failure_streak', 0)}`")
    lines.append(f"- threshold: `{report.get('threshold', 0)}`")
    severity = str(report.get("severity") or "")
    if severity:
        lines.append(f"- severity: `{severity}`")
    if isinstance(sla_hours, int) and sla_hours > 0:
        lines.append(f"- target_sla: `{sla_hours}h`")
    if assignees:
        lines.append(f"- suggested_assignees: `{', '.join(assignees)}`")
    run_url = str((report.get("context") or {}).get("run_url") or "").strip()
    if run_url:
        lines.append(f"- current_run: {run_url}")
    report_ref = str((report.get("context") or {}).get("report_ref") or "").strip()
    report_ref_line = _format_report_ref(report_ref, label="report_ref")
    if report_ref_line:
        lines.append(report_ref_line)
    lines.append("")
    lines.append("## Recent Runs")
    lines.append("")
    for item in recent[:8]:
        run_url_item = str(item.get("html_url") or "").strip()
        run_ref = run_url_item if run_url_item else "n/a"
        lines.append(
            f"- #{item.get('run_number')} `{item.get('conclusion')}` / `{item.get('created_at')}` -> {run_ref}"
        )
    lines.append("")
    lines.append("## Action")
    lines.append("")
    lines.append("1. Inspect failed jobs and first failing stack.")
    lines.append("2. Assign owner and ETA.")
    lines.append("3. Link fix PR and close after one successful rerun.")
    return "\n".join(lines).strip() + "\n"


def _format_report_ref(report_ref: str, *, label: str) -> str:
    ref = str(report_ref or "").strip()
    if not ref:
        return ""
    lower = ref.lower()
    if lower.startswith("http://") or lower.startswith("https://"):
        return f"- {label}: [{ref}]({ref})"
    return f"- {label}: `{ref}`"


def _build_recovery_comment(report: dict[str, Any]) -> str:
    run_url = str((report.get("context") or {}).get("run_url") or "").strip()
    report_ref = str((report.get("context") or {}).get("report_ref") or "").strip()
    lines = []
    lines.append("## Recovery Verification")
    lines.append("")
    lines.append(f"- workflow: `{report.get('workflow_name', '')}`")
    lines.append(f"- branch: `{report.get('branch', '') or 'default'}`")
    lines.append(f"- failure_streak: `{report.get('failure_streak', 0)}` (below threshold)")
    if run_url:
        lines.append(f"- recovery_run: {run_url}")
    recovery_ref_line = _format_report_ref(report_ref, label="recovery_report")
    if recovery_ref_line:
        lines.append(recovery_ref_line)
    lines.append("")
    lines.append("Current run indicates recovery. Closing this auto-created issue.")
    return "\n".join(lines).strip() + "\n"


def _resolve_assignees(policy: dict[str, Any], workflow_name: str) -> list[str]:
    github_cfg = policy.get("github") or {}
    assignee_map = github_cfg.get("assignee_map") or {}
    default_assignees = list(github_cfg.get("default_assignees") or [])
    workflow_assignees = list(assignee_map.get(workflow_name) or [])
    env_default = [
        item.strip()
        for item in str(os.getenv("DEFECT_TRIAGE_DEFAULT_ASSIGNEES") or "").split(",")
        if item.strip()
    ]
    workflow_key = f"DEFECT_TRIAGE_ASSIGNEES_{workflow_name.upper().replace('-', '_')}"
    env_workflow = [
        item.strip()
        for item in str(os.getenv(workflow_key) or "").split(",")
        if item.strip()
    ]
    merged = []
    for item in env_workflow + workflow_assignees + env_default + default_assignees:
        user = str(item or "").strip()
        if user and user not in merged:
            merged.append(user)
    return merged


def _resolve_ticket_profile(policy: dict[str, Any], workflow_name: str, severity: str) -> dict[str, Any]:
    github_cfg = policy.get("github") or {}
    base_labels = [str(x).strip() for x in list(github_cfg.get("labels") or []) if str(x).strip()]
    workflow_labels_map = github_cfg.get("workflow_labels") or {}
    workflow_labels = [str(x).strip() for x in list(workflow_labels_map.get(workflow_name) or []) if str(x).strip()]
    severity_profile = github_cfg.get("severity_profile") or {}
    sev_cfg = severity_profile.get(severity) or {}
    severity_labels = [str(x).strip() for x in list(sev_cfg.get("labels") or []) if str(x).strip()]
    sla_hours = sev_cfg.get("sla_hours")
    labels = []
    for item in base_labels + workflow_labels + severity_labels:
        if item and item not in labels:
            labels.append(item)
    try:
        sla_hours_val = int(sla_hours) if sla_hours is not None else None
    except Exception:
        sla_hours_val = None
    return {"labels": labels, "sla_hours": sla_hours_val}


def _find_open_issue(repo: str, token: str, *, title: str, labels: list[str]) -> dict[str, Any] | None:
    query = {"state": "open", "per_page": 100}
    url = f"https://api.github.com/repos/{repo}/issues?{urllib.parse.urlencode(query)}"
    payload = _http_request_json(url, token, method="GET")
    if isinstance(payload, list):
        items = payload
    else:
        items = []
    for item in items:
        if "pull_request" in item:
            continue
        if str(item.get("title") or "") == title:
            return item
    return None


def _create_issue_with_fallback(
    repo: str,
    token: str,
    *,
    title: str,
    body: str,
    labels: list[str],
    assignees: list[str],
) -> dict[str, Any]:
    url = f"https://api.github.com/repos/{repo}/issues"
    payload = {"title": title, "body": body, "labels": labels, "assignees": assignees}
    try:
        created = _http_request_json(url, token, method="POST", payload=payload)
        return {
            "status": "created",
            "issue_number": created.get("number"),
            "issue_url": created.get("html_url"),
            "assignees": assignees,
        }
    except urllib.error.HTTPError as exc:
        if assignees and int(getattr(exc, "code", 0)) == 422:
            payload_no_assignee = {"title": title, "body": body, "labels": labels}
            created = _http_request_json(url, token, method="POST", payload=payload_no_assignee)
            return {
                "status": "created_without_assignees",
                "issue_number": created.get("number"),
                "issue_url": created.get("html_url"),
                "assignees": [],
            }
        detail = exc.read().decode("utf-8", errors="replace") if hasattr(exc, "read") else str(exc)
        return {
            "status": "failed",
            "reason": f"http_error_{getattr(exc, 'code', 'unknown')}",
            "detail": detail[:1200],
        }
    except Exception as exc:
        return {"status": "failed", "reason": str(exc)}


def _upsert_github_issue(
    repo: str,
    token: str,
    *,
    title: str,
    body: str,
    labels: list[str],
    assignees: list[str],
) -> dict[str, Any]:
    existing = _find_open_issue(repo, token, title=title, labels=labels)
    if existing:
        number = existing.get("number")
        comment_url = f"https://api.github.com/repos/{repo}/issues/{number}/comments"
        comment = _http_request_json(comment_url, token, method="POST", payload={"body": body})
        return {
            "status": "updated",
            "issue_number": number,
            "issue_url": existing.get("html_url"),
            "comment_url": comment.get("html_url"),
        }
    return _create_issue_with_fallback(
        repo,
        token,
        title=title,
        body=body,
        labels=labels,
        assignees=assignees,
    )


def _close_issue_with_recovery(
    repo: str,
    token: str,
    *,
    issue: dict[str, Any],
    comment_body: str,
) -> dict[str, Any]:
    number = issue.get("number")
    if not number:
        return {"status": "failed", "reason": "missing_issue_number"}
    comment_url = f"https://api.github.com/repos/{repo}/issues/{number}/comments"
    comment = _http_request_json(comment_url, token, method="POST", payload={"body": comment_body})
    patch_url = f"https://api.github.com/repos/{repo}/issues/{number}"
    patched = _http_request_json(patch_url, token, method="PATCH", payload={"state": "closed"})
    return {
        "status": "closed_recovered",
        "issue_number": patched.get("number"),
        "issue_url": patched.get("html_url") or issue.get("html_url"),
        "comment_url": comment.get("html_url"),
    }


def _create_defect_ticket(
    *,
    repo: str,
    token: str,
    report: dict[str, Any],
    policy: dict[str, Any],
) -> dict[str, Any]:
    if not bool(policy.get("enabled", True)):
        return {"status": "skipped_policy_disabled"}
    provider = str(policy.get("provider") or "github").strip().lower()
    if provider != "github":
        return {"status": "skipped_provider_not_supported", "provider": provider}
    github_cfg = policy.get("github") or {}
    title_prefix = str(github_cfg.get("title_prefix") or "[AUTO][FailureStreak]").strip()
    assignees = _resolve_assignees(policy, str(report.get("workflow_name") or ""))
    ticket_profile = _resolve_ticket_profile(
        policy,
        str(report.get("workflow_name") or ""),
        str(report.get("severity") or "high"),
    )
    labels = list(ticket_profile.get("labels") or [])
    sla_hours = ticket_profile.get("sla_hours")
    title = _build_issue_title(
        str(report.get("workflow_name") or ""),
        str(report.get("branch") or ""),
        prefix=title_prefix,
    )
    body = _build_issue_body(report, sla_hours=sla_hours, assignees=assignees)
    return _upsert_github_issue(
        repo,
        token,
        title=title,
        body=body,
        labels=labels,
        assignees=assignees,
    )


def _close_defect_ticket_on_recovery(
    *,
    repo: str,
    token: str,
    report: dict[str, Any],
    policy: dict[str, Any],
) -> dict[str, Any]:
    if not bool(policy.get("enabled", True)):
        return {"status": "skipped_policy_disabled"}
    provider = str(policy.get("provider") or "github").strip().lower()
    if provider != "github":
        return {"status": "skipped_provider_not_supported", "provider": provider}
    github_cfg = policy.get("github") or {}
    title_prefix = str(github_cfg.get("title_prefix") or "[AUTO][FailureStreak]").strip()
    title = _build_issue_title(
        str(report.get("workflow_name") or ""),
        str(report.get("branch") or ""),
        prefix=title_prefix,
    )
    existing = _find_open_issue(repo, token, title=title, labels=[])
    if not existing:
        return {"status": "skipped_no_open_issue"}
    comment_body = _build_recovery_comment(report)
    return _close_issue_with_recovery(repo, token, issue=existing, comment_body=comment_body)


def main() -> int:
    parser = argparse.ArgumentParser(description="Check workflow failure streak and escalate when threshold is hit.")
    parser.add_argument("--repo", type=str, required=True, help="owner/repo")
    parser.add_argument("--workflow-name", type=str, required=True)
    parser.add_argument("--branch", type=str, default="")
    parser.add_argument("--threshold", type=int, default=2)
    parser.add_argument("--per-page", type=int, default=30)
    parser.add_argument("--include-current-failure", action="store_true")
    parser.add_argument("--run-id", type=str, default="")
    parser.add_argument("--run-url", type=str, default="")
    parser.add_argument("--report-ref", type=str, default="")
    parser.add_argument("--sample-runs-file", type=str, default="")
    parser.add_argument("--triage-policy-file", type=str, default="")
    parser.add_argument("--auto-ticket", action="store_true")
    parser.add_argument("--output", type=str, default="")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()

    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    token = str(os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN") or "").strip()
    runs: list[dict[str, Any]]
    if args.sample_runs_file:
        sample_path = Path(args.sample_runs_file)
        payload = json.loads(sample_path.read_text(encoding="utf-8"))
        runs = list(payload.get("workflow_runs") or [])
    else:
        if not token:
            print("missing GITHUB_TOKEN/GH_TOKEN")
            return 2
        runs = _load_runs(args.repo, token, per_page=max(10, min(args.per_page, 100)), branch=args.branch.strip())

    streak, recent_window = _calc_failure_streak(
        runs,
        workflow_name=args.workflow_name.strip(),
        include_current_failure=bool(args.include_current_failure),
    )

    escalation = streak >= max(1, args.threshold)
    severity = "critical" if streak >= max(1, args.threshold) + 1 else "high"
    report = {
        "report_id": f"wf-failure-streak-{_timestamp()}",
        "generated_at": _utc_now_iso(),
        "repo": args.repo,
        "workflow_name": args.workflow_name,
        "branch": args.branch,
        "threshold": int(args.threshold),
        "failure_streak": int(streak),
        "severity": severity,
        "escalation": bool(escalation),
        "recent_runs": recent_window,
        "context": {
            "run_id": args.run_id,
            "run_url": args.run_url,
            "report_ref": args.report_ref,
            "include_current_failure": bool(args.include_current_failure),
        },
    }

    if escalation:
        notify_payload = {
            "repo": args.repo,
            "workflow_name": args.workflow_name,
            "branch": args.branch,
            "failure_streak": streak,
            "threshold": args.threshold,
            "run_id": args.run_id,
            "run_url": args.run_url,
            "recent_runs": recent_window[:5],
        }
        notify = send_notification(
            event_type="workflow_failure_streak",
            title=f"{args.workflow_name} failure streak={streak}",
            severity=severity,
            payload=notify_payload,
        )
        report["notification"] = notify

        if args.auto_ticket:
            policy_path = Path(args.triage_policy_file) if args.triage_policy_file else DEFAULT_TRIAGE_POLICY
            policy = _load_triage_policy(policy_path)
            if not token:
                report["defect_ticket"] = {"status": "skipped_missing_token"}
            else:
                report["defect_ticket"] = _create_defect_ticket(
                    repo=args.repo,
                    token=token,
                    report=report,
                    policy=policy,
                )
        else:
            report["defect_ticket"] = {"status": "skipped_auto_ticket_disabled"}
    else:
        report["notification"] = {"status": "skipped"}
        if args.auto_ticket:
            policy_path = Path(args.triage_policy_file) if args.triage_policy_file else DEFAULT_TRIAGE_POLICY
            policy = _load_triage_policy(policy_path)
            if not token:
                report["defect_ticket"] = {"status": "skipped_missing_token"}
            else:
                report["defect_ticket"] = _close_defect_ticket_on_recovery(
                    repo=args.repo,
                    token=token,
                    report=report,
                    policy=policy,
                )
        else:
            report["defect_ticket"] = {"status": "skipped_no_escalation"}

    output_path = Path(args.output) if args.output else REPORT_DIR / f"workflow_failure_streak_{_timestamp()}.json"
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=True, indent=2))

    if args.strict and escalation:
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
