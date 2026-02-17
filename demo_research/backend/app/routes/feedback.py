from flask import Blueprint, request

from ..extensions import db
from ..models import (
    FeedbackRecord,
    ManualReviewQueue,
    Proposal,
    WeightAdjustmentSuggestion,
)
from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.feedback_service import build_weight_adjustment_suggestion
from ..services.idempotency import check_idempotency, persist_idempotency
from ..services.persistence import commit_with_retry
from ..services.weight_governance_service import (
    approve_weight_change,
    build_weight_change_proposal,
    list_weight_change_history,
    rollback_weight_config,
)

feedback_bp = Blueprint("feedback", __name__)


@feedback_bp.post("/feedback")
def feedback():
    if not can("feedback_submit"):
        return error_response("E0001", "permission denied: feedback_submit required")
    payload = request.get_json(silent=True) or {}
    idem = check_idempotency("/feedback", payload, required=True)
    if idem.conflict and not idem.key and not idem.request_hash:
        return error_response("E0001", "Idempotency-Key is required for feedback")
    if idem.conflict:
        return error_response("E0003", "Idempotency-Key conflict for feedback request")
    if idem.replay_payload:
        return success_response(idem.replay_payload, idem.replay_status_code or 200)

    proposal_id = payload.get("proposal_id")
    review_id = payload.get("review_id")
    adopted = payload.get("adopted")
    reason = payload.get("reason")
    stage_result = payload.get("stage_result")

    if proposal_id is None or review_id is None or adopted is None or not reason:
        return error_response("E0001", "proposal_id, review_id, adopted, reason are required")

    proposal = Proposal.query.filter_by(proposal_id=str(proposal_id)).first()
    if not proposal:
        return error_response("E0002", "proposal not found")

    record = FeedbackRecord(
        proposal_id=proposal.id,
        review_id=str(review_id),
        adopted=bool(adopted),
        reason=str(reason),
        stage_result=stage_result,
        metric_snapshot=payload.get("metric_snapshot") or {},
    )
    db.session.add(record)

    suggestion = build_weight_adjustment_suggestion(
        adopted=bool(adopted),
        reason=str(reason),
        stage_result=stage_result,
        model_version=proposal.model_version or "score-v1.3",
    )
    db.session.add(
        WeightAdjustmentSuggestion(
            proposal_id=proposal.id,
            review_id=str(review_id),
            model_version=suggestion["model_version"],
            suggestion_json=suggestion,
            reason=str(reason),
        )
    )

    ok, err_msg, attempts = commit_with_retry(max_retry=2)
    if not ok:
        queue_item = ManualReviewQueue(
            queue_type="feedback_writeback",
            payload_json=payload,
            error_message=err_msg or "unknown error",
            retry_count=max(0, attempts - 1),
            status="queued",
        )
        db.session.add(queue_item)
        db.session.commit()
        return error_response("E5001", "feedback writeback failed and moved to manual queue")

    response_payload = {
        "status": "success",
        "weight_adjustment_suggestion": suggestion,
    }
    persist_idempotency("/feedback", idem.key, idem.request_hash, response_payload, 200)
    db.session.commit()
    return success_response(response_payload)


@feedback_bp.post("/feedback/weights/proposal")
def feedback_weight_proposal():
    payload = request.get_json(silent=True) or {}
    limit = int(payload.get("limit", 50))
    proposal = build_weight_change_proposal(limit=max(1, min(limit, 500)))
    return success_response({"proposal": proposal})


@feedback_bp.post("/feedback/weights/approve")
def feedback_weight_approve():
    if not can("weight_manage"):
        return error_response("E0001", "permission denied: weight_manage required")
    payload = request.get_json(silent=True) or {}
    approver = str(payload.get("approver") or "").strip()
    reason = str(payload.get("reason") or "").strip()
    if not approver or not reason:
        return error_response("E0001", "approver and reason are required")

    proposal = payload.get("proposal") if isinstance(payload.get("proposal"), dict) else {}
    proposed_weights = payload.get("proposed_section_weights")
    if not isinstance(proposed_weights, dict) or not proposed_weights:
        if proposal:
            proposed_weights = proposal.get("proposed_section_weights")
    if not isinstance(proposed_weights, dict) or not proposed_weights:
        generated = build_weight_change_proposal(limit=max(1, min(int(payload.get("limit", 50)), 500)))
        proposed_weights = generated["proposed_section_weights"]
        proposal = generated

    try:
        result = approve_weight_change(
            proposed_section_weights=proposed_weights,
            approver=approver,
            reason=reason,
            base_version=str(payload.get("base_version") or proposal.get("base_version") or ""),
            proposal_id=str(payload.get("proposal_id") or proposal.get("proposal_id") or ""),
        )
    except ValueError as exc:
        return error_response("E0003", str(exc))
    except Exception:
        return error_response("E5001", "failed to apply approved weight config")

    return success_response({"status": "success", "result": result})


@feedback_bp.post("/feedback/weights/rollback")
def feedback_weight_rollback():
    if not can("weight_manage"):
        return error_response("E0001", "permission denied: weight_manage required")
    payload = request.get_json(silent=True) or {}
    operator = str(payload.get("operator") or "").strip()
    reason = str(payload.get("reason") or "").strip()
    if not operator or not reason:
        return error_response("E0001", "operator and reason are required")

    try:
        result = rollback_weight_config(
            operator=operator,
            reason=reason,
            target_version=str(payload.get("target_version") or "").strip() or None,
        )
    except ValueError as exc:
        return error_response("E0001", str(exc))
    except Exception:
        return error_response("E5001", "failed to rollback weight config")
    return success_response({"status": "success", "result": result})


@feedback_bp.get("/feedback/weights/history")
def feedback_weight_history():
    limit = int(request.args.get("limit", 20))
    items = list_weight_change_history(limit=max(1, min(limit, 500)))
    return success_response({"items": items, "count": len(items)})
