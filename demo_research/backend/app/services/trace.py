import uuid

from flask import g, request


def ensure_trace_id() -> str:
    trace_id = request.headers.get("X-Trace-Id")
    if not trace_id:
        trace_id = f"trc-{uuid.uuid4().hex[:12]}"
    g.trace_id = trace_id
    return trace_id


def ensure_span_id() -> str:
    span_id = request.headers.get("X-Span-Id")
    if not span_id:
        span_id = f"spn-{uuid.uuid4().hex[:12]}"
    g.span_id = span_id
    return span_id


def ensure_trace_context() -> tuple[str, str]:
    return ensure_trace_id(), ensure_span_id()


def get_trace_id() -> str:
    return getattr(g, "trace_id", ensure_trace_id())


def get_span_id() -> str:
    return getattr(g, "span_id", ensure_span_id())
