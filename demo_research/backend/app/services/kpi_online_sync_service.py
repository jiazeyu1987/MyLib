from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
import urllib.parse
import urllib.request
from datetime import datetime

from ..extensions import db
from ..models import KpiSyncState
from .kpi_governance_service import REAL_SYSTEM_SOURCES, import_kpi_measurements
from .time_utils import utc_iso, utc_now_naive


SOURCE_ENDPOINT_ENV = {
    "task_system": "KPI_TASK_SYSTEM_URL",
    "review_system": "KPI_REVIEW_SYSTEM_URL",
    "project_system": "KPI_PROJECT_SYSTEM_URL",
}
SOURCE_TOKEN_ENV = {
    "task_system": "KPI_TASK_SYSTEM_AUTH_TOKEN",
    "review_system": "KPI_REVIEW_SYSTEM_AUTH_TOKEN",
    "project_system": "KPI_PROJECT_SYSTEM_AUTH_TOKEN",
}
SOURCE_SIGN_SECRET_ENV = {
    "task_system": "KPI_TASK_SYSTEM_SIGN_SECRET",
    "review_system": "KPI_REVIEW_SYSTEM_SIGN_SECRET",
    "project_system": "KPI_PROJECT_SYSTEM_SIGN_SECRET",
}


def _http_get_json(url: str, timeout_sec: float = 10.0, headers: dict | None = None) -> tuple[int, dict | list]:
    req_headers = {"Accept": "application/json", "User-Agent": "rnd-assistant-mvp/1.0"}
    if headers:
        for key, value in headers.items():
            if key and value is not None:
                req_headers[str(key)] = str(value)
    req = urllib.request.Request(url=url, headers=req_headers, method="GET")
    with urllib.request.urlopen(req, timeout=max(1.0, float(timeout_sec))) as resp:
        raw_status = getattr(resp, "status", None)
        status = int(raw_status) if raw_status is not None else 200
        raw = resp.read().decode("utf-8", errors="replace")
    payload = json.loads(raw) if raw else {}
    if isinstance(payload, (dict, list)):
        return status, payload
    return status, {}


def _build_signed_headers(source_name: str, cursor: str | None) -> dict:
    headers: dict[str, str] = {}
    token_env = SOURCE_TOKEN_ENV.get(source_name)
    token = str(os.getenv(token_env, "")).strip() if token_env else ""
    if token:
        headers["Authorization"] = f"Bearer {token}"

    secret_env = SOURCE_SIGN_SECRET_ENV.get(source_name)
    secret = str(os.getenv(secret_env, "")).strip() if secret_env else ""
    if secret:
        ts = utc_iso()
        nonce = str(int(time.time() * 1000))
        payload = f"{source_name}|{cursor or ''}|{ts}|{nonce}"
        sign = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
        headers["X-Signature"] = sign
        headers["X-Signature-Ts"] = ts
        headers["X-Signature-Nonce"] = nonce
    return headers


def _is_retryable_error(status_code: int | None, err: Exception | None = None) -> bool:
    if status_code is not None and status_code in {408, 429, 500, 502, 503, 504}:
        return True
    if err is None:
        return False
    retryable_names = ("TimeoutError", "URLError", "HTTPError", "ConnectionResetError")
    return err.__class__.__name__ in retryable_names


def _fetch_with_retry(
    *,
    source_name: str,
    request_url: str,
    cursor: str | None,
    timeout_sec: float,
    max_attempts: int = 3,
) -> tuple[int, dict | list, int]:
    attempts = 0
    backoff_base = 0.2
    while attempts < max_attempts:
        attempts += 1
        headers = _build_signed_headers(source_name, cursor)
        status_code = None
        try:
            status_code, payload = _http_get_json(request_url, timeout_sec=timeout_sec, headers=headers)
            if status_code < 400:
                return status_code, payload, attempts
            if attempts < max_attempts and _is_retryable_error(status_code, None):
                time.sleep(backoff_base * (2 ** (attempts - 1)))
                continue
            raise RuntimeError(f"upstream status={status_code}")
        except Exception as exc:
            if attempts < max_attempts and _is_retryable_error(status_code, exc):
                time.sleep(backoff_base * (2 ** (attempts - 1)))
                continue
            raise
    raise RuntimeError("exhausted retries")


def _extract_items(payload: dict | list) -> tuple[list[dict], str | None]:
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)], None
    if not isinstance(payload, dict):
        return [], None
    items = payload.get("items")
    if not isinstance(items, list):
        items = payload.get("data")
    if not isinstance(items, list):
        items = []
    next_cursor = payload.get("next_cursor")
    if next_cursor is None and isinstance(payload.get("meta"), dict):
        next_cursor = payload["meta"].get("next_cursor")
    return [item for item in items if isinstance(item, dict)], str(next_cursor or "").strip() or None


def _get_state(source_name: str) -> KpiSyncState:
    row = KpiSyncState.query.filter_by(source_name=source_name).first()
    if row:
        return row
    row = KpiSyncState(source_name=source_name, last_status="never")
    db.session.add(row)
    db.session.flush()
    return row


def _build_sync_url(endpoint: str, cursor: str | None) -> str:
    url = str(endpoint or "").strip()
    if not url:
        return ""
    if "{cursor}" in url:
        return url.replace("{cursor}", urllib.parse.quote(cursor or ""))
    if not cursor:
        return url
    parsed = urllib.parse.urlparse(url)
    q = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
    q["cursor"] = [cursor]
    rebuilt = parsed._replace(query=urllib.parse.urlencode(q, doseq=True))
    return urllib.parse.urlunparse(rebuilt)


def sync_kpi_online(
    *,
    sources: list[str] | None = None,
    timeout_sec: float = 10.0,
    strict: bool = False,
) -> dict:
    selected_sources = [str(item).strip().lower() for item in (sources or list(SOURCE_ENDPOINT_ENV.keys())) if str(item).strip()]
    selected_sources = [src for src in selected_sources if src in REAL_SYSTEM_SOURCES]
    selected_sources = list(dict.fromkeys(selected_sources))

    report_items = []
    success_count = 0
    failed_count = 0
    total_imported = 0
    total_failed_rows = 0
    retry_cases = 0
    retry_successes = 0

    for source_name in selected_sources:
        state = _get_state(source_name)
        endpoint_env = SOURCE_ENDPOINT_ENV[source_name]
        endpoint = str(os.getenv(endpoint_env, "")).strip()
        if not endpoint:
            failed_count += 1
            state.last_status = "failed"
            state.last_synced_at = utc_now_naive()
            state.meta_json = {"reason": f"{endpoint_env} is empty"}
            report_items.append(
                {
                    "source": source_name,
                    "status": "failed",
                    "endpoint": None,
                    "reason": f"{endpoint_env} is empty",
                    "imported": 0,
                    "failed": 0,
                }
            )
            continue

        request_url = _build_sync_url(endpoint, state.last_cursor)
        try:
            status_code, payload, attempts = _fetch_with_retry(
                source_name=source_name,
                request_url=request_url,
                cursor=state.last_cursor,
                timeout_sec=timeout_sec,
                max_attempts=3,
            )
            if attempts > 1:
                retry_cases += 1
                retry_successes += 1
            items, next_cursor = _extract_items(payload)
            import_report = import_kpi_measurements({"source": source_name, "items": items})
            imported = int(import_report.get("imported") or 0)
            failed_rows = int(import_report.get("failed") or 0)
            total_imported += imported
            total_failed_rows += failed_rows
            status = "success" if failed_rows == 0 else "partial"
            success_count += 1 if status in {"success", "partial"} else 0
            state.last_status = status
            state.last_cursor = next_cursor or state.last_cursor
            state.last_synced_at = utc_now_naive()
            state.meta_json = {
                "endpoint": request_url,
                "status_code": status_code,
                "attempts": attempts,
                "next_cursor": next_cursor,
                "items_total": len(items),
                "imported": imported,
                "failed": failed_rows,
            }
            report_items.append(
                {
                    "source": source_name,
                    "status": status,
                    "endpoint": request_url,
                    "status_code": status_code,
                    "attempts": attempts,
                    "next_cursor": next_cursor,
                    "items_total": len(items),
                    "imported": imported,
                    "failed": failed_rows,
                }
            )
        except Exception as exc:
            failed_count += 1
            state.last_status = "failed"
            state.last_synced_at = utc_now_naive()
            state.meta_json = {"endpoint": request_url, "reason": str(exc)}
            report_items.append(
                {
                    "source": source_name,
                    "status": "failed",
                    "endpoint": request_url,
                    "reason": str(exc),
                    "imported": 0,
                    "failed": 0,
                }
            )

    db.session.commit()
    status = "success" if failed_count == 0 else ("partial" if success_count > 0 else "failed")
    return {
        "status": status,
        "generated_at": utc_iso(),
        "sources_total": len(selected_sources),
        "sources_success": success_count,
        "sources_failed": failed_count,
        "imported_total": total_imported,
        "failed_rows_total": total_failed_rows,
        "retry_cases": retry_cases,
        "retry_successes": retry_successes,
        "retry_success_rate": round(retry_successes / max(1, retry_cases), 4) if retry_cases > 0 else None,
        "strict": bool(strict),
        "items": report_items,
    }
