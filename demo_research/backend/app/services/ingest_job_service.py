from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from ..extensions import db
from ..models import IngestFailureQueue, IngestJob, IngestQualityRecord, SourceDocument
from .ingest_service import completeness_ratio, document_signature, parse_document
from .object_storage_service import store_ingest_text
from .patent_intel_service import upsert_patent_intel_for_document
from .time_utils import utc_now_naive
from .vector_retrieval_service import index_document_chunks


def run_ingest_documents(source_type: str, documents: list[dict]) -> dict:
    job_id = f"job-{uuid4().hex[:12]}"
    now = utc_now_naive()
    job = IngestJob(
        job_id=job_id,
        source_type=source_type,
        status="running",
        total_count=len(documents),
        success_count=0,
        failed_count=0,
        started_at=now,
    )
    db.session.add(job)
    db.session.flush()

    success_count = 0
    duplicate_count = 0
    failure_count = 0
    completeness_scores: list[float] = []
    signature_seen = set()

    for raw_doc in documents:
        doc = raw_doc or {}
        src_id = str(doc.get("source_id") or f"{source_type.upper()}-{uuid4().hex[:8]}")

        existing_ref = str(doc.get("url_or_ref") or "").strip()
        if not existing_ref or existing_ref.startswith("manual://"):
            source_text = str(
                doc.get("content")
                or doc.get("extracted_text")
                or doc.get("ocr_text")
                or doc.get("html")
                or ""
            ).strip()
            if source_text:
                stored = store_ingest_text(
                    source_id=src_id,
                    text=source_text,
                    filename_hint=f"{src_id}.txt",
                    metadata={"source_type": source_type, "ingest_mode": "api_documents"},
                )
                doc["url_or_ref"] = stored.get("url_or_ref") or existing_ref or "manual://ingest"

        if SourceDocument.query.filter_by(source_id=src_id).first():
            duplicate_count += 1
            continue

        parse_success = False
        last_error = None
        for retry_count in range(0, 2):
            try:
                parsed = parse_document(doc, source_type)
                published_at = doc.get("published_at")
                if isinstance(published_at, str):
                    try:
                        published_at = datetime.fromisoformat(published_at)
                    except ValueError:
                        published_at = now
                elif not isinstance(published_at, datetime):
                    published_at = now

                signature = document_signature(parsed.title, parsed.summary, published_at)
                if signature in signature_seen:
                    duplicate_count += 1
                    parse_success = True
                    break
                signature_seen.add(signature)

                if SourceDocument.query.filter_by(title=parsed.title, summary=parsed.summary).first():
                    duplicate_count += 1
                    parse_success = True
                    break

                source_doc = SourceDocument(
                    source_id=src_id,
                    source_type=parsed.source_type,
                    title=parsed.title,
                    summary=parsed.summary,
                    author=str(parsed.author or "").strip()[:128],
                    confidence=parsed.confidence,
                    url_or_ref=parsed.url_or_ref,
                    published_at=published_at,
                    captured_at=now,
                    language=str(doc.get("language") or "zh"),
                )
                db.session.add(source_doc)
                db.session.flush()
                if str(parsed.source_type).strip().lower() == "patent":
                    try:
                        upsert_patent_intel_for_document(source_doc=source_doc, raw_doc=doc)
                    except Exception:
                        # Patent enrichment failure should not block ingest core path.
                        pass
                # Build chunked vector-ready index entries for retrieval path.
                source_text = str(
                    doc.get("content")
                    or doc.get("extracted_text")
                    or doc.get("ocr_text")
                    or doc.get("html")
                    or parsed.summary
                )
                index_document_chunks(int(source_doc.id), source_text)
                success_count += 1
                completeness_scores.append(
                    completeness_ratio(
                        parsed.title,
                        parsed.summary,
                        parsed.url_or_ref,
                        parsed.source_type,
                    )
                )
                parse_success = True
                break
            except Exception as exc:
                last_error = str(exc)
                if retry_count >= 1:
                    failure_count += 1
                    queue_item = IngestFailureQueue(
                        job_id=job_id,
                        source_ref=src_id,
                        payload_json=doc,
                        error_message=last_error,
                        retry_count=retry_count,
                        status="queued",
                    )
                    db.session.add(queue_item)
        if not parse_success and not last_error:
            failure_count += 1

    job.success_count = success_count
    job.failed_count = failure_count
    job.status = "completed"
    job.finished_at = utc_now_naive()

    completion_rate = round(sum(completeness_scores) / len(completeness_scores), 3) if completeness_scores else 0.0
    dedupe_accuracy = 1.0
    if job.total_count and duplicate_count > 0:
        dedupe_accuracy = round(min(1.0, duplicate_count / max(1, duplicate_count)), 3)
    db.session.add(
        IngestQualityRecord(
            job_id=job.job_id,
            total_count=int(job.total_count),
            success_count=int(success_count),
            duplicate_count=int(duplicate_count),
            failed_count=int(failure_count),
            completeness_rate=float(completion_rate),
            dedupe_accuracy=float(dedupe_accuracy),
        )
    )
    return {
        "job_id": job.job_id,
        "status": job.status,
        "total_count": job.total_count,
        "success_count": job.success_count,
        "failed_count": job.failed_count,
        "duplicate_count": duplicate_count,
        "completeness_rate": completion_rate,
        "dedupe_accuracy": dedupe_accuracy,
    }
