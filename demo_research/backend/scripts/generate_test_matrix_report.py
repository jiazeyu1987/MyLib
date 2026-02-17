from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from uuid import uuid4

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPORT_DIR = BACKEND_ROOT / "data" / "reports"
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.services.time_utils import utc_iso


TC_PATTERNS = {
    "TC-FR1-01": ["tests/test_ingest_file_api.py::test_ingest_file_upload_supports_five_formats"],
    "TC-FR1-02": ["tests/test_ingest_quality_metrics.py::test_ingest_job_latency_within_target"],
    "TC-FR1-03": ["tests/test_ingest_quality_metrics.py::test_ingest_quality_metrics_reflect_in_summary"],
    "TC-FR2-01": ["tests/test_query_api.py::test_query_top5_relevance_with_expected_refs"],
    "TC-FR2-02": ["tests/test_evidence_api.py::test_evidence_strict_mode_returns_422_when_coverage_low"],
    "TC-FR3-01": ["tests/test_route_generation_api.py::test_route_generation_structure"],
    "TC-FR3-02": ["tests/test_route_generation_api.py::test_route_generation_structure"],
    "TC-FR4-01": ["tests/test_scoring_service.py::test_score_routes_has_best_route"],
    "TC-FR4-02": ["tests/test_scoring_service.py::test_score_routes_has_best_route"],
    "TC-FR4-03": [
        "tests/test_scoring_service.py::test_gate_g1_trigger_when_manufacturability_too_low",
        "tests/test_scoring_service.py::test_gate_g2_trigger_when_cost_feasibility_too_low",
        "tests/test_scoring_service.py::test_gate_g3_trigger_when_evidence_insufficient",
        "tests/test_scoring_service.py::test_gate_g4_trigger_when_no_key_experiments",
    ],
    "TC-FR5-01": ["tests/test_trend_api.py::test_trend_weekly_run_and_snapshot_list"],
    "TC-FR5-02": ["tests/test_trend_api.py::test_trend_alert_sla_within_24h"],
    "TC-FR6-01": ["tests/test_proposal_batch_metrics.py::test_proposal_batch_success_and_template_completeness"],
    "TC-FR6-02": ["tests/test_proposal_workflow_api.py::test_proposal_edit_and_confirm_flow"],
    "TC-FR6-03": ["tests/test_proposal_workflow_api.py::test_proposal_generation_latency_under_threshold"],
    "TC-FR7-01": ["tests/test_feedback_api.py::test_feedback_returns_weight_suggestion"],
    "TC-FR7-02": ["tests/test_feedback_api.py::test_feedback_returns_weight_suggestion"],
    "TC-NFR1-01": ["tests/test_nfr_metrics_api.py::test_nfr_benchmark_report_contains_required_checks"],
    "TC-NFR1-02": ["tests/test_nfr_metrics_api.py::test_nfr_benchmark_report_contains_required_checks"],
    "TC-NFR2-01": ["tests/test_nfr_metrics_api.py::test_nfr_metrics_endpoints"],
    "TC-NFR2-02": ["tests/test_nfr_metrics_api.py::test_stability_monthly_report_endpoint"],
    "TC-NFR3-01": ["tests/test_cost_governance_service.py::test_cost_governance_summary_and_degrade"],
    "TC-NFR4-01": ["tests/test_nfr_metrics_api.py::test_trace_and_span_headers_and_payload"],
    "TC-NFR4-02": ["tests/test_nfr_metrics_api.py::test_nfr_metrics_endpoints"],
    "TC-NFR5-01": ["tests/test_nfr_extensibility.py::test_nfr5_new_source_type_adapter_compatibility"],
    "TC-GATE-01": ["tests/test_scoring_service.py::test_gate_g1_trigger_when_manufacturability_too_low"],
    "TC-GATE-02": ["tests/test_scoring_service.py::test_gate_g2_trigger_when_cost_feasibility_too_low"],
    "TC-GATE-03": ["tests/test_scoring_service.py::test_gate_g3_trigger_when_evidence_insufficient"],
    "TC-GATE-04": ["tests/test_scoring_service.py::test_gate_g4_trigger_when_no_key_experiments"],
}


def _normalize_nodeid(nodeid: str) -> str:
    normalized = str(nodeid).replace("\\", "/")
    if normalized.startswith("backend/"):
        normalized = normalized[len("backend/") :]
    return normalized


def _latest_regression_report(round_id: str = "") -> dict | None:
    files = list(REPORT_DIR.glob("regression_round_*.json")) + list(REPORT_DIR.glob("regression_*.json"))
    files = sorted(files, key=lambda p: p.stat().st_mtime, reverse=True)
    if not files:
        return None

    normalized_round_id = str(round_id or "").strip()
    if normalized_round_id:
        for path in files:
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                continue
            if str(payload.get("round_id") or "").strip() == normalized_round_id:
                return payload

    for path in files:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue
    return None


def _collect_case_status(report: dict) -> dict[str, str]:
    mapping = {}
    for item in report.get("testcases", []):
        nodeid = _normalize_nodeid(item.get("nodeid", ""))
        status = str(item.get("status") or "unknown")
        mapping[nodeid] = status
    return mapping


def _match_patterns(case_status: dict[str, str], patterns: list[str]) -> tuple[str, list[dict]]:
    hits = []
    for pattern in patterns:
        found = []
        for nodeid, status in case_status.items():
            if pattern in nodeid:
                found.append({"nodeid": nodeid, "status": status})
        if not found:
            hits.append({"pattern": pattern, "matched": False, "matches": []})
        else:
            hits.append({"pattern": pattern, "matched": True, "matches": found})

    all_matches = [m for h in hits for m in h["matches"]]
    if not all_matches:
        return "blocked", hits
    if any(m["status"] == "failed" for m in all_matches):
        return "fail", hits
    if all(m["status"] == "skipped" for m in all_matches):
        return "blocked", hits
    return "pass", hits


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate requirement test matrix status report.")
    parser.add_argument("--round-id", type=str, default="")
    parser.add_argument("--output", type=str, default="")
    args = parser.parse_args()

    round_id = args.round_id.strip() or f"matrix-{uuid4().hex[:10]}"
    regression = _latest_regression_report(round_id=round_id) or {}
    case_status = _collect_case_status(regression)

    items = []
    for tc_id, patterns in TC_PATTERNS.items():
        status, evidence = _match_patterns(case_status, patterns)
        items.append(
            {
                "tc_id": tc_id,
                "status": status,
                "patterns": patterns,
                "evidence": evidence,
            }
        )

    pass_count = sum(1 for item in items if item["status"] == "pass")
    fail_count = sum(1 for item in items if item["status"] == "fail")
    blocked_count = sum(1 for item in items if item["status"] == "blocked")
    total = len(items)
    coverage_rate = round(pass_count / max(1, total), 4)

    report = {
        "round_id": round_id,
        "generated_at": utc_iso(),
        "regression_source": regression.get("round_id"),
        "regression_status": regression.get("status"),
        "coverage_rate": coverage_rate,
        "pass_count": pass_count,
        "fail_count": fail_count,
        "blocked_count": blocked_count,
        "total_count": total,
        "items": items,
    }

    default_output = REPORT_DIR / f"test_matrix_{round_id}.json"
    output_path = Path(args.output) if args.output else default_output
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
