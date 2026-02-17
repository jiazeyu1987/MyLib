from __future__ import annotations

from flask import g, jsonify

from .trace import get_span_id, get_trace_id


ERROR_DEFINITIONS = {
    "E0001": {"status": 400, "message": "invalid parameters"},
    "E0002": {"status": 404, "message": "resource not found"},
    "E0003": {"status": 409, "message": "idempotency conflict"},
    "E0004": {"status": 429, "message": "rate limit exceeded"},
    "E3001": {"status": 422, "message": "insufficient evidence coverage"},
    "E5000": {"status": 500, "message": "internal server error"},
    "E5001": {"status": 503, "message": "service unavailable"},
}


def success_response(payload: dict, status_code: int = 200):
    body = {"trace_id": get_trace_id(), "span_id": get_span_id(), **payload}
    return jsonify(body), status_code


def error_response(
    error_code: str,
    message: str | None = None,
    *,
    status_code: int | None = None,
    details: dict | None = None,
):
    defined = ERROR_DEFINITIONS.get(error_code, ERROR_DEFINITIONS["E5000"])
    status = status_code or defined["status"]
    payload = {
        "trace_id": get_trace_id(),
        "span_id": get_span_id(),
        "error": {
            "code": error_code,
            "message": message or defined["message"],
        },
    }
    g.error_code = error_code
    if details:
        payload["error"]["details"] = details
    return jsonify(payload), status
