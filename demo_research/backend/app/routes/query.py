from flask import Blueprint, request

from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.cost_governance_service import maybe_apply_query_degrade
from ..services.query_service import query_documents
from ..services.retrieval_metrics_service import record_retrieval_eval

query_bp = Blueprint("query", __name__)


@query_bp.post("/query")
def query():
    if not can("query"):
        return error_response("E0001", "permission denied: query required")
    payload = request.get_json(silent=True) or {}
    query_text = str(payload.get("query_text") or "").strip()
    if not query_text:
        return error_response("E0001", "query_text is required")

    requested_top_k = int(payload.get("top_k", 20))
    requested_page_size = int(payload.get("page_size", 20))
    top_k, page_size, degrade_level = maybe_apply_query_degrade(requested_top_k, requested_page_size)

    result = query_documents(
        query_text=query_text,
        source_types=payload.get("source_types"),
        time_window=payload.get("time_window"),
        filters=payload.get("filters"),
        top_k=top_k,
        page=int(payload.get("page", 1)),
        page_size=page_size,
        cursor=payload.get("cursor"),
        force_keyword_fallback=bool(payload.get("force_keyword_fallback", False)),
    )
    record_retrieval_eval(
        query_text=query_text,
        retrieval_mode=result.get("retrieval_mode", "semantic"),
        results=result.get("results", []),
        latency_ms=int(result.get("latency_ms") or 0),
        expected_source_refs=payload.get("expected_source_refs"),
    )
    result["degrade_level"] = degrade_level
    return success_response(result)
