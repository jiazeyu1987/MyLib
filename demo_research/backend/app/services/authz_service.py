from __future__ import annotations

import os

from flask import current_app, request


ROLE_PERMISSIONS = {
    "rnd_manager": {"ingest", "query", "evidence", "score", "proposal_manage", "feedback_submit", "weekly", "metrics_view"},
    "process_lead": {"query", "evidence", "score", "proposal_manage", "metrics_view"},
    "committee": {"query", "evidence", "proposal_manage", "feedback_submit", "metrics_view"},
    "intel_analyst": {"ingest", "query", "evidence", "weekly", "metrics_view"},
    "product_owner": {
        "query",
        "evidence",
        "proposal_manage",
        "feedback_submit",
        "weight_manage",
        "ops_manage",
        "metrics_view",
    },
}


def get_request_role() -> str | None:
    role = (request.headers.get("X-User-Role") or "").strip()
    if not role:
        return None
    if role not in ROLE_PERMISSIONS:
        return "__invalid__"
    return role


def can(permission: str) -> bool:
    role = get_request_role()
    if role == "__invalid__":
        return False
    if role is None:
        # In strict mode, missing role header should not pass permission checks.
        # For tests/runtime overrides, also read env dynamically to avoid stale class config.
        allow_legacy = current_app.config.get("AUTHZ_ALLOW_LEGACY_ANON", False)
        if not allow_legacy:
            allow_legacy = (
                str(os.getenv("AUTHZ_ALLOW_LEGACY_ANON", "0")).strip().lower() in {"1", "true", "yes"}
            )
        return bool(allow_legacy)
    return permission in ROLE_PERMISSIONS.get(role, set())
