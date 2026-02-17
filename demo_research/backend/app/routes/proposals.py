from pathlib import Path

from flask import Blueprint, request

from ..extensions import db
from ..models import Proposal, ProposalWorkflowEvent, RouteCandidate, ScoreResult
from ..services.api_response import error_response, success_response
from ..services.artifact_service import render_simple_pdf
from ..services.authz_service import can
from ..services.cost_governance_service import record_proposal_cost
from ..services.idempotency import check_idempotency, persist_idempotency
from ..services.proposal_service import build_proposal_markdown, evaluate_template_completeness

proposal_bp = Blueprint("proposals", __name__)


@proposal_bp.post("/proposals")
def create_proposal():
    if not can("proposal_manage"):
        return error_response("E0001", "permission denied: proposal_manage required")
    payload = request.get_json(silent=True) or {}
    idem = check_idempotency("/proposals", payload, required=True)
    if idem.conflict and not idem.key and not idem.request_hash:
        return error_response("E0001", "Idempotency-Key is required for proposal generation")
    if idem.conflict:
        return error_response("E0003", "Idempotency-Key conflict for proposal request")
    if idem.replay_payload:
        return success_response(idem.replay_payload, idem.replay_status_code or 200)

    proposal_id = str(payload.get("proposal_id") or "").strip()
    if not proposal_id:
        return error_response("E0001", "proposal_id is required")

    score_result = payload.get("score_result") or {}
    route_scores = score_result.get("route_scores", [])
    route_analysis = payload.get("route_analysis") or {}
    objective = payload.get("objective") or route_analysis.get("objective") or ""
    constraints = payload.get("constraints") or route_analysis.get("constraints") or {}
    evidence_bundle = payload.get("evidence_bundle") or []

    proposal = Proposal.query.filter_by(proposal_id=proposal_id).first()
    if not proposal:
        proposal = Proposal(proposal_id=proposal_id, created_by="system")
        db.session.add(proposal)
        db.session.flush()

    proposal.objective = objective
    proposal.constraints = constraints
    proposal.decision = score_result.get("decision", "supplementary_validation")
    proposal.total_score = score_result.get("total_score")
    proposal.adjusted_total = score_result.get("adjusted_total")
    proposal.model_version = score_result.get("model_version")

    coverage_rate = round(min(1.0, len(evidence_bundle) / 5), 2)
    blocked_by_coverage = coverage_rate < 0.8
    if blocked_by_coverage and proposal.decision == "recommend":
        proposal.decision = "supplementary_validation"

    markdown = build_proposal_markdown(
        payload,
        {**score_result, "decision": proposal.decision},
        evidence_bundle,
        blocked_by_coverage=blocked_by_coverage,
    )
    proposal.proposal_md = markdown

    artifact_dir = Path(__file__).resolve().parents[2] / "data" / "artifacts"
    artifact_path = artifact_dir / f"{proposal_id}.pdf"
    render_simple_pdf(markdown, artifact_path)
    proposal.proposal_pdf_ref = f"/artifacts/{proposal_id}.pdf"
    db.session.add(
        ProposalWorkflowEvent(
            proposal_id=proposal.id,
            event_type="generated",
            actor=str(payload.get("actor") or "system"),
            notes="proposal generated",
            content_snapshot=markdown[:4000],
            meta_json={"coverage_rate": coverage_rate, "decision": proposal.decision},
        )
    )

    RouteCandidate.query.filter_by(proposal_id=proposal.id).delete()
    ScoreResult.query.filter_by(proposal_id=proposal.id).delete()

    for idx, route in enumerate(route_scores):
        route_code = route.get("route_code", f"R{idx + 1}")
        route_name = route.get("route_name", f"Route {idx + 1}")
        candidate = RouteCandidate(
            proposal_id=proposal.id,
            route_code=route_code,
            route_name=route_name,
            route_desc=route.get("route_desc") or "Auto-generated route candidate",
            key_experiments=route.get("key_experiments") or [f"{route_name} key experiment"],
            risks=route.get("gate_hits", []),
        )
        db.session.add(candidate)

        sub = route.get("sub_scores", {})
        score_entity = ScoreResult(
            proposal_id=proposal.id,
            route_code=route_code,
            technical_feasibility=float(sub.get("technical_feasibility") or 0),
            manufacturability=float(sub.get("manufacturability") or 0),
            cost_feasibility=float(sub.get("cost_feasibility") or 0),
            differentiation=float(sub.get("differentiation") or 0),
            strategic_fit=float(sub.get("strategic_fit") or 0),
            total_score=float(route.get("total_score", 0)),
            adjusted_total=float(route.get("adjusted_total", 0)),
            missing_ratio=float(route.get("missing_ratio", 0)),
            gate_hits=route.get("gate_hits", []),
            explain_json=route.get("explain", {}),
            model_version=route.get("model_version", "score-v1.3"),
        )
        db.session.add(score_entity)

    completeness, missing_sections = evaluate_template_completeness(markdown)
    proposal_cost = record_proposal_cost(
        proposal_pk=int(proposal.id),
        proposal_code=proposal_id,
        markdown=markdown,
        evidence_count=len(evidence_bundle),
        route_count=len(route_scores),
    )
    response_payload = {
        "proposal_md": markdown,
        "proposal_pdf": proposal.proposal_pdf_ref,
        "status": "success",
        "decision": proposal.decision,
        "coverage_rate": coverage_rate,
        "template_completeness": completeness,
        "missing_sections": missing_sections,
        "proposal_cost": proposal_cost,
    }
    persist_idempotency("/proposals", idem.key, idem.request_hash, response_payload, 200)
    db.session.commit()
    return success_response(response_payload)


@proposal_bp.post("/proposals/edit")
def edit_proposal():
    if not can("proposal_manage"):
        return error_response("E0001", "permission denied: proposal_manage required")
    payload = request.get_json(silent=True) or {}
    proposal_id = str(payload.get("proposal_id") or "").strip()
    edited_md = str(payload.get("edited_md") or "").strip()
    editor = str(payload.get("editor") or "editor")
    notes = str(payload.get("notes") or "")

    if not proposal_id or not edited_md:
        return error_response("E0001", "proposal_id and edited_md are required")

    proposal = Proposal.query.filter_by(proposal_id=proposal_id).first()
    if not proposal:
        return error_response("E0002", "proposal not found")

    proposal.proposal_md = edited_md
    artifact_dir = Path(__file__).resolve().parents[2] / "data" / "artifacts"
    artifact_path = artifact_dir / f"{proposal_id}.pdf"
    render_simple_pdf(edited_md, artifact_path)
    proposal.proposal_pdf_ref = f"/artifacts/{proposal_id}.pdf"

    db.session.add(
        ProposalWorkflowEvent(
            proposal_id=proposal.id,
            event_type="edited",
            actor=editor,
            notes=notes or "proposal edited",
            content_snapshot=edited_md[:4000],
            meta_json={"length": len(edited_md)},
        )
    )
    db.session.commit()
    return success_response(
        {
            "status": "success",
            "proposal_id": proposal_id,
            "proposal_pdf": proposal.proposal_pdf_ref,
            "event": "edited",
        }
    )


@proposal_bp.post("/proposals/confirm")
def confirm_proposal():
    if not can("proposal_manage"):
        return error_response("E0001", "permission denied: proposal_manage required")
    payload = request.get_json(silent=True) or {}
    proposal_id = str(payload.get("proposal_id") or "").strip()
    reviewer = str(payload.get("reviewer") or "reviewer")
    approved = bool(payload.get("approved", False))
    notes = str(payload.get("notes") or "")

    if not proposal_id:
        return error_response("E0001", "proposal_id is required")

    proposal = Proposal.query.filter_by(proposal_id=proposal_id).first()
    if not proposal:
        return error_response("E0002", "proposal not found")

    event_type = "confirmed" if approved else "reviewed"
    db.session.add(
        ProposalWorkflowEvent(
            proposal_id=proposal.id,
            event_type=event_type,
            actor=reviewer,
            notes=notes or ("approved by reviewer" if approved else "reviewed but not approved"),
            content_snapshot=(proposal.proposal_md or "")[:4000],
            meta_json={"approved": approved, "decision": proposal.decision},
        )
    )
    db.session.commit()

    return success_response(
        {
            "status": "success",
            "proposal_id": proposal_id,
            "review_status": event_type,
            "approved": approved,
        }
    )
