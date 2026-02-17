from uuid import uuid4

from flask import Blueprint, request

from ..extensions import db
from ..services.api_response import error_response, success_response
from ..services.authz_service import can
from ..services.idempotency import check_idempotency, persist_idempotency
from ..services.ingest_service import (
    SUPPORTED_SOURCE_FORMATS,
    detect_source_format,
    parse_uploaded_file,
)
from ..services.ingest_job_service import run_ingest_documents
from ..services.object_storage_service import store_ingest_blob

ingest_bp = Blueprint("ingest", __name__)


@ingest_bp.post("/ingest/jobs")
def create_ingest_job():
    if not can("ingest"):
        return error_response("E0001", "permission denied: ingest required")
    payload = request.get_json(silent=True) or {}
    idem = check_idempotency("/ingest/jobs", payload, required=True)
    if idem.conflict and not idem.key and not idem.request_hash:
        return error_response("E0001", "Idempotency-Key is required for ingest")
    if idem.conflict:
        return error_response("E0003", "Idempotency-Key conflict for ingest request")
    if idem.replay_payload:
        return success_response(idem.replay_payload, idem.replay_status_code or 200)

    source_type = str(payload.get("source_type") or "unknown")
    documents = payload.get("documents", [])
    if not isinstance(documents, list):
        return error_response("E0001", "documents must be a list")

    response_payload = run_ingest_documents(source_type, documents)
    response_payload["supported_formats"] = sorted(SUPPORTED_SOURCE_FORMATS)
    persist_idempotency("/ingest/jobs", idem.key, idem.request_hash, response_payload, 200)
    db.session.commit()
    return success_response(response_payload)


@ingest_bp.post("/ingest/files")
def create_ingest_from_files():
    if not can("ingest"):
        return error_response("E0001", "permission denied: ingest required")
    form_payload = {
        "source_type": request.form.get("source_type"),
        "source_format": request.form.get("source_format"),
        "filenames": [f.filename for f in request.files.getlist("files")],
    }
    idem = check_idempotency("/ingest/files", form_payload, required=True)
    if idem.conflict and not idem.key and not idem.request_hash:
        return error_response("E0001", "Idempotency-Key is required for file ingest")
    if idem.conflict:
        return error_response("E0003", "Idempotency-Key conflict for file ingest request")
    if idem.replay_payload:
        return success_response(idem.replay_payload, idem.replay_status_code or 200)

    files = request.files.getlist("files")
    if not files:
        return error_response("E0001", "files are required")

    source_type = str(request.form.get("source_type") or "unknown")
    source_format = request.form.get("source_format")
    docs: list[dict] = []
    for idx, file_storage in enumerate(files):
        generated_source_id = f"{source_type.upper()}-{uuid4().hex[:8]}"
        raw = file_storage.read()
        file_storage.stream.seek(0)
        if not raw:
            continue
        storage_ref = store_ingest_blob(
            source_id=generated_source_id,
            filename=file_storage.filename or f"file-{idx}",
            content=raw,
            metadata={"source_type": source_type, "ingest_mode": "file_upload"},
        )
        try:
            parsed = parse_uploaded_file(
                filename=file_storage.filename or f"file-{idx}",
                raw_bytes=raw,
                source_format=source_format,
                source_type=source_type,
                title=request.form.get("title"),
                summary=request.form.get("summary"),
                url_or_ref=request.form.get("url_or_ref"),
                confidence=float(request.form.get("confidence") or 0.8),
                author=request.form.get("author"),
            )
            docs.append(
                {
                    "source_id": generated_source_id,
                    "source_type": parsed.source_type,
                    "source_format": parsed.source_format,
                    "title": parsed.title,
                    "summary": parsed.summary,
                    "author": parsed.author,
                    "extracted_text": parsed.summary,
                    "content": parsed.summary,
                    "html": parsed.summary if parsed.source_format == "web" else None,
                    "ocr_text": parsed.summary if parsed.source_format == "ocr" else None,
                    "url_or_ref": request.form.get("url_or_ref") or storage_ref.get("url_or_ref") or parsed.url_or_ref,
                    "confidence": parsed.confidence,
                    "language": request.form.get("language") or "zh",
                    "published_at": request.form.get("published_at"),
                }
            )
        except Exception as exc:
            fallback_format = str(
                source_format
                or detect_source_format(file_storage.filename or f"file-{idx}")
            ).strip().lower()
            fallback_text = raw.decode("utf-8", errors="ignore").strip()
            if not fallback_text:
                fallback_text = f"fallback extracted text for {file_storage.filename or f'file-{idx}'}"
            docs.append(
                {
                    "source_id": generated_source_id,
                    "source_type": source_type,
                    "source_format": fallback_format or "text",
                    "title": file_storage.filename or f"file-{idx}",
                    "summary": fallback_text[:400],
                    "author": str(request.form.get("author") or "").strip()[:128],
                    "content": fallback_text,
                    "extracted_text": fallback_text,
                    "html": fallback_text if fallback_format == "web" else None,
                    "ocr_text": fallback_text if fallback_format == "ocr" else None,
                    "url_or_ref": request.form.get("url_or_ref") or storage_ref.get("url_or_ref") or f"file://{file_storage.filename}",
                    "confidence": 0.5,
                    "language": request.form.get("language") or "zh",
                    "published_at": request.form.get("published_at"),
                    "parse_error": str(exc),
                }
            )

    if not docs:
        return error_response("E0001", "no readable files provided")

    response_payload = run_ingest_documents(source_type, docs)
    response_payload["ingest_mode"] = "file_upload"
    response_payload["supported_formats"] = sorted(SUPPORTED_SOURCE_FORMATS)
    persist_idempotency("/ingest/files", idem.key, idem.request_hash, response_payload, 200)
    db.session.commit()
    return success_response(response_payload)
