from __future__ import annotations

from scripts.check_workflow_failure_streak import (
    _build_recovery_comment,
    _build_issue_body,
    _build_issue_title,
    _calc_failure_streak,
    _resolve_ticket_profile,
    _resolve_assignees,
)


def test_calc_failure_streak_counts_consecutive_failures():
    runs = [
        {"name": "ci-quality-gate", "conclusion": "failure"},
        {"name": "ci-quality-gate", "conclusion": "failure"},
        {"name": "ci-quality-gate", "conclusion": "success"},
        {"name": "ci-quality-gate", "conclusion": "failure"},
    ]
    streak, window = _calc_failure_streak(
        runs,
        workflow_name="ci-quality-gate",
        include_current_failure=False,
    )
    assert streak == 2
    assert len(window) == 3


def test_calc_failure_streak_can_include_current_failed_run():
    runs = [
        {"name": "nfr-nightly", "conclusion": "failure"},
        {"name": "nfr-nightly", "conclusion": "success"},
    ]
    streak, _ = _calc_failure_streak(
        runs,
        workflow_name="nfr-nightly",
        include_current_failure=True,
    )
    assert streak == 2


def test_build_issue_title_uses_prefix_and_branch_scope():
    title = _build_issue_title("ci-quality-gate", "main", prefix="[AUTO][FailureStreak]")
    assert title == "[AUTO][FailureStreak] ci-quality-gate / main"


def test_resolve_assignees_merges_workflow_and_default_without_duplicates():
    policy = {
        "github": {
            "default_assignees": ["qa_owner", "sre_owner"],
            "assignee_map": {
                "ci-quality-gate": ["qa_owner", "qa_backup"],
            },
        }
    }
    assignees = _resolve_assignees(policy, "ci-quality-gate")
    assert assignees == ["qa_owner", "qa_backup", "sre_owner"]


def test_resolve_assignees_supports_env_overrides(monkeypatch):
    monkeypatch.setenv("DEFECT_TRIAGE_DEFAULT_ASSIGNEES", "env_default,qa_owner")
    monkeypatch.setenv("DEFECT_TRIAGE_ASSIGNEES_CI_QUALITY_GATE", "env_ci_owner")
    policy = {
        "github": {
            "default_assignees": ["policy_default"],
            "assignee_map": {"ci-quality-gate": ["policy_ci_owner"]},
        }
    }
    assignees = _resolve_assignees(policy, "ci-quality-gate")
    assert assignees == ["env_ci_owner", "policy_ci_owner", "env_default", "qa_owner", "policy_default"]


def test_build_issue_body_contains_streak_and_run_url():
    report = {
        "workflow_name": "ci-quality-gate",
        "branch": "main",
        "failure_streak": 3,
        "threshold": 2,
        "context": {"run_url": "https://github.com/example/repo/actions/runs/123"},
        "recent_runs": [{"run_number": 101, "conclusion": "failure", "created_at": "2026-02-17T10:00:00Z"}],
    }
    body = _build_issue_body(report)
    assert "failure_streak: `3`" in body
    assert "https://github.com/example/repo/actions/runs/123" in body
    assert "#101 `failure`" in body


def test_resolve_ticket_profile_merges_base_workflow_and_severity_labels():
    policy = {
        "github": {
            "labels": ["auto-defect", "failure-streak"],
            "workflow_labels": {"nfr-nightly": ["area:nfr"]},
            "severity_profile": {"critical": {"labels": ["severity:critical", "sla:4h"], "sla_hours": 4}},
        }
    }
    profile = _resolve_ticket_profile(policy, "nfr-nightly", "critical")
    assert profile["labels"] == ["auto-defect", "failure-streak", "area:nfr", "severity:critical", "sla:4h"]
    assert profile["sla_hours"] == 4


def test_build_issue_body_contains_sla_and_assignee_hints():
    report = {
        "workflow_name": "nfr-nightly",
        "branch": "main",
        "failure_streak": 2,
        "threshold": 2,
        "severity": "high",
        "context": {"run_url": "https://github.com/example/repo/actions/runs/222"},
        "recent_runs": [],
    }
    body = _build_issue_body(report, sla_hours=24, assignees=["qa_owner", "sre_owner"])
    assert "target_sla: `24h`" in body
    assert "suggested_assignees: `qa_owner, sre_owner`" in body


def test_build_recovery_comment_contains_run_and_report_ref():
    report = {
        "workflow_name": "ci-quality-gate",
        "branch": "main",
        "failure_streak": 0,
        "context": {
            "run_url": "https://github.com/example/repo/actions/runs/333",
            "report_ref": "backend/data/reports/fullstack_test_report_ci_333.json",
        },
    }
    comment = _build_recovery_comment(report)
    assert "Recovery Verification" in comment
    assert "https://github.com/example/repo/actions/runs/333" in comment
    assert "fullstack_test_report_ci_333.json" in comment


def test_build_issue_body_formats_report_ref_as_link_when_url():
    report = {
        "workflow_name": "ci-quality-gate",
        "branch": "main",
        "failure_streak": 2,
        "threshold": 2,
        "context": {
            "report_ref": "https://github.com/example/repo/actions/runs/333#artifacts",
        },
        "recent_runs": [],
    }
    body = _build_issue_body(report)
    assert "report_ref: [https://github.com/example/repo/actions/runs/333#artifacts]" in body


def test_build_recovery_comment_formats_report_ref_as_link_when_url():
    report = {
        "workflow_name": "nfr-nightly",
        "branch": "main",
        "failure_streak": 0,
        "context": {
            "run_url": "https://github.com/example/repo/actions/runs/555",
            "report_ref": "https://github.com/example/repo/actions/runs/555#artifacts",
        },
    }
    comment = _build_recovery_comment(report)
    assert "recovery_report: [https://github.com/example/repo/actions/runs/555#artifacts]" in comment
