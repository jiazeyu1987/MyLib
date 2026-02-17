from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

from flask import request

from ..extensions import db
from ..models import IdempotencyRecord


@dataclass
class IdempotencyCheckResult:
    key: str | None
    request_hash: str
    replay_payload: dict | None = None
    replay_status_code: int | None = None
    conflict: bool = False


def _build_request_hash(payload: dict) -> str:
    normalized = json.dumps(payload or {}, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def check_idempotency(endpoint: str, payload: dict, *, required: bool) -> IdempotencyCheckResult:
    idem_key = (request.headers.get("Idempotency-Key") or "").strip()
    if required and not idem_key:
        return IdempotencyCheckResult(key=None, request_hash="", conflict=True)

    request_hash = _build_request_hash(payload)
    if not idem_key:
        return IdempotencyCheckResult(key=None, request_hash=request_hash)

    existing = IdempotencyRecord.query.filter_by(endpoint=endpoint, idem_key=idem_key).first()
    if not existing:
        return IdempotencyCheckResult(key=idem_key, request_hash=request_hash)

    if existing.request_hash != request_hash:
        return IdempotencyCheckResult(key=idem_key, request_hash=request_hash, conflict=True)

    return IdempotencyCheckResult(
        key=idem_key,
        request_hash=request_hash,
        replay_payload=existing.response_json,
        replay_status_code=existing.status_code,
    )


def persist_idempotency(
    endpoint: str,
    idem_key: str | None,
    request_hash: str,
    payload: dict,
    status_code: int,
) -> None:
    if not idem_key:
        return

    record = IdempotencyRecord(
        endpoint=endpoint,
        idem_key=idem_key,
        request_hash=request_hash,
        status_code=status_code,
        response_json=payload,
    )
    db.session.add(record)
