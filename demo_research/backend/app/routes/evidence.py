from flask import Blueprint, request
from datetime import datetime

from ..models import SourceDocument
from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.query_service import query_documents

evidence_bp = Blueprint("evidence", __name__)


@evidence_bp.post("/evidence")
def evidence():
    if not can("evidence"):
        return error_response("E0001", "permission denied: evidence required")
    payload = request.get_json(silent=True) or {}
    claim_text = str(payload.get("claim_text") or "").strip()
    if not claim_text:
        return error_response("E0001", "claim_text is required")

    strict_mode = bool(payload.get("strict_mode", False))
    min_coverage = float(payload.get("min_coverage", 0.8))
    query_result = query_documents(
        query_text=claim_text,
        source_types=payload.get("source_types"),
        time_window=payload.get("time_window"),
        filters=payload.get("filters"),
        top_k=10,
        page=1,
        page_size=10,
    )
    matches = query_result["results"]
    if not matches and not strict_mode:
        docs = SourceDocument.query.order_by(SourceDocument.captured_at.desc()).limit(5).all()
        matches = [
            {
                "source_ref": d.source_id,
                "evidence_snippet": (d.summary or d.title)[:220],
                "confidence": d.confidence,
                "published_at": d.published_at.date().isoformat() if d.published_at else None,
                "author": str(d.author or ""),
                "freshness_days": max(
                    0,
                    int(
                        (
                            datetime.utcnow() - (d.published_at or d.captured_at)
                        ).days
                    ),
                ),
            }
            for d in docs
        ]

    bundle = [
        {
            "source_id": item.get("source_ref", "unknown"),
            "snippet": item.get("evidence_snippet", ""),
            "date": item.get("published_at"),
            "author": str(item.get("author") or ""),
            "freshness_days": int(item.get("freshness_days") or 0),
            "confidence": round(float(item.get("confidence", 0.7)), 3),
            "relevance_score": round(float(item.get("semantic_score", item.get("confidence", 0.7))), 3),
        }
        for item in matches[:10]
    ]

    coverage_rate = round(min(1.0, len(bundle) / 5), 2)
    if strict_mode and coverage_rate < min_coverage:
        return error_response(
            "E3001",
            details={"coverage_rate": coverage_rate, "required_min_coverage": min_coverage},
        )

    return success_response(
        {
            "coverage_rate": coverage_rate,
            "evidence_bundle": bundle,
            "retrieval_mode": query_result.get("retrieval_mode", "semantic"),
            "conflict_views": query_result.get("conflict_views", []),
        }
    )
