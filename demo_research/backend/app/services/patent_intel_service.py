from __future__ import annotations

import re
from datetime import timedelta
from datetime import datetime

from ..extensions import db
from ..models import PatentIntelRecord, PatentLegalEvent, SourceDocument
from .time_utils import utc_now_naive


_PATENT_NUMBER_RE = re.compile(
    r"\b(?:US|CN|EP|WO|JP|KR)\s?[-/]?\d{6,}[A-Z0-9]*\b",
    flags=re.IGNORECASE,
)

_ASSIGNEE_RE = re.compile(
    r"(?:assignee|applicant|by)\s*[:：]\s*([A-Za-z0-9&\-\s\u4e00-\u9fff]{2,120})",
    flags=re.IGNORECASE,
)


def _detect_patent_number(text: str, fallback_url: str) -> str | None:
    hit = _PATENT_NUMBER_RE.search(text or "")
    if hit:
        return hit.group(0).replace(" ", "").upper()
    hit = _PATENT_NUMBER_RE.search(fallback_url or "")
    if hit:
        return hit.group(0).replace(" ", "").upper()
    return None


def _detect_jurisdiction(patent_number: str | None) -> str | None:
    if not patent_number:
        return None
    token = patent_number[:2].upper()
    if token in {"US", "CN", "EP", "WO", "JP", "KR"}:
        return token
    return None


def _detect_legal_status(text: str) -> str:
    lower = (text or "").lower()
    if any(token in lower for token in ["granted", "授权", "issued", "有效专利"]):
        return "granted"
    if any(token in lower for token in ["pending", "申请中", "published application", "审查中"]):
        return "pending"
    if any(token in lower for token in ["expired", "lapsed", "invalid", "失效", "过期"]):
        return "expired"
    if any(token in lower for token in ["withdrawn", "abandoned", "撤回"]):
        return "withdrawn"
    return "unknown"


def _detect_fto_risk(text: str) -> str:
    lower = (text or "").lower()
    high_tokens = [
        "blocking claim",
        "infringement",
        "litigation",
        "broad claim",
        "专利壁垒",
        "侵权",
        "封锁",
    ]
    low_tokens = ["expired", "lapsed", "public domain", "失效", "过期"]
    if any(token in lower for token in high_tokens):
        return "high"
    if any(token in lower for token in low_tokens):
        return "low"
    return "medium"


def _extract_assignee(text: str) -> str | None:
    hit = _ASSIGNEE_RE.search(text or "")
    if not hit:
        return None
    return str(hit.group(1)).strip()[:128]


def _build_claim_summary(summary: str, content: str) -> str:
    raw = (summary or "").strip() or (content or "").strip()
    if not raw:
        return "patent claim summary unavailable"
    sentence = re.split(r"[。.;；\n]", raw)[0].strip()
    if len(sentence) < 30:
        return raw[:260]
    return sentence[:260]


def extract_patent_intel(*, title: str, summary: str, content: str, url_or_ref: str) -> dict:
    merged_text = f"{title} {summary} {content}"
    patent_number = _detect_patent_number(merged_text, url_or_ref)
    jurisdiction = _detect_jurisdiction(patent_number)
    legal_status = _detect_legal_status(merged_text)
    fto_risk_level = _detect_fto_risk(merged_text)
    assignee = _extract_assignee(merged_text)
    claim_summary = _build_claim_summary(summary, content)
    return {
        "patent_number": patent_number,
        "patent_family_id": None,
        "jurisdiction": jurisdiction,
        "legal_status": legal_status,
        "fto_risk_level": fto_risk_level,
        "assignee": assignee,
        "claim_summary": claim_summary,
    }


def _parse_event_date(raw: str | None) -> datetime | None:
    text = str(raw or "").strip().replace("Z", "")
    if not text:
        return None
    if len(text) == 10:
        text = f"{text}T00:00:00"
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        return None


def _normalize_legal_events(*, raw_doc: dict, source_doc: SourceDocument, legal_status: str) -> list[dict]:
    events = raw_doc.get("legal_events")
    normalized: list[dict] = []
    if isinstance(events, list):
        for item in events:
            if not isinstance(item, dict):
                continue
            event_type = str(item.get("event_type") or item.get("type") or "").strip().lower()
            if not event_type:
                continue
            event_date = _parse_event_date(item.get("event_date") or item.get("date"))
            normalized.append(
                {
                    "event_type": event_type,
                    "event_date": event_date,
                    "status": str(item.get("status") or legal_status or "unknown").strip().lower(),
                    "detail": str(item.get("detail") or item.get("description") or "").strip()[:1000],
                    "event_source": str(item.get("event_source") or "upstream_event_feed").strip()[:64] or "upstream_event_feed",
                    "meta_json": {"raw": item},
                }
            )
    if normalized:
        return normalized

    # Fallback event derived from current legal status and publication date.
    fallback_date = source_doc.published_at or source_doc.captured_at
    fallback_type_map = {
        "granted": "grant",
        "pending": "application",
        "expired": "expired",
        "withdrawn": "withdrawn",
        "unknown": "status_observed",
    }
    normalized.append(
        {
            "event_type": fallback_type_map.get(str(legal_status).strip().lower(), "status_observed"),
            "event_date": fallback_date,
            "status": str(legal_status or "unknown").strip().lower(),
            "detail": "derived event from current legal status snapshot",
            "event_source": "connector_derived",
            "meta_json": {"derived": True},
        }
    )
    return normalized


def _replace_legal_events(*, record: PatentIntelRecord, source_doc: SourceDocument, raw_doc: dict) -> int:
    PatentLegalEvent.query.filter_by(patent_intel_record_id=int(record.id)).delete()
    events = _normalize_legal_events(
        raw_doc=raw_doc,
        source_doc=source_doc,
        legal_status=str(record.legal_status or "unknown"),
    )
    for event in events:
        db.session.add(
            PatentLegalEvent(
                patent_intel_record_id=int(record.id),
                source_id=str(record.source_id),
                event_type=str(event.get("event_type") or "status_observed"),
                event_date=event.get("event_date"),
                status=str(event.get("status") or "unknown"),
                detail=str(event.get("detail") or ""),
                event_source=str(event.get("event_source") or "connector_derived"),
                meta_json=event.get("meta_json") if isinstance(event.get("meta_json"), dict) else {},
            )
        )
    db.session.flush()
    return len(events)


def upsert_patent_intel_for_document(*, source_doc: SourceDocument, raw_doc: dict) -> dict:
    intel = extract_patent_intel(
        title=str(source_doc.title or ""),
        summary=str(source_doc.summary or ""),
        content=str(raw_doc.get("content") or raw_doc.get("extracted_text") or ""),
        url_or_ref=str(source_doc.url_or_ref or ""),
    )
    row = PatentIntelRecord.query.filter_by(source_document_id=int(source_doc.id)).first()
    if not row:
        row = PatentIntelRecord(
            source_document_id=int(source_doc.id),
            source_id=str(source_doc.source_id),
        )
        db.session.add(row)
        db.session.flush()
    row.patent_number = intel["patent_number"]
    family_id = (
        str(raw_doc.get("patent_family_id") or raw_doc.get("family_id") or "").strip()
        or None
    )
    family_id_source = "explicit"
    if not family_id and intel["patent_number"]:
        family_id = f"FAM-{hash(intel['patent_number']) & 0xFFFFFFFF:08X}"
        family_id_source = "derived_hash"
    row.patent_family_id = family_id
    row.jurisdiction = intel["jurisdiction"]
    row.legal_status = intel["legal_status"]
    row.fto_risk_level = intel["fto_risk_level"]
    row.assignee = intel["assignee"]
    row.claim_summary = intel["claim_summary"]
    legal_events_count = _replace_legal_events(record=row, source_doc=source_doc, raw_doc=raw_doc)
    row.meta_json = {
        "source_type": source_doc.source_type,
        "published_at": source_doc.published_at.date().isoformat() if source_doc.published_at else None,
        "url_or_ref": source_doc.url_or_ref,
        "family_id_source": family_id_source,
        "legal_events_count": legal_events_count,
    }
    db.session.flush()
    return serialize_patent_intel(row)


def serialize_patent_intel(row: PatentIntelRecord) -> dict:
    latest_event = (
        PatentLegalEvent.query.filter_by(patent_intel_record_id=int(row.id))
        .order_by(PatentLegalEvent.event_date.desc(), PatentLegalEvent.created_at.desc())
        .first()
    )
    events_count = PatentLegalEvent.query.filter_by(patent_intel_record_id=int(row.id)).count()
    return {
        "source_id": row.source_id,
        "patent_number": row.patent_number,
        "patent_family_id": row.patent_family_id,
        "jurisdiction": row.jurisdiction,
        "legal_status": row.legal_status,
        "fto_risk_level": row.fto_risk_level,
        "assignee": row.assignee,
        "claim_summary": row.claim_summary,
        "family_id_source": str((row.meta_json or {}).get("family_id_source") or "unknown"),
        "legal_events_count": int(events_count),
        "latest_legal_event_type": str(latest_event.event_type) if latest_event else None,
        "latest_legal_event_date": (
            latest_event.event_date.date().isoformat()
            if latest_event and latest_event.event_date
            else None
        ),
        "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
        "updated_at": row.updated_at.isoformat() + "Z" if row.updated_at else None,
    }


def list_patent_intel(*, limit: int = 50, legal_status: str | None = None) -> list[dict]:
    query = PatentIntelRecord.query
    if legal_status:
        query = query.filter_by(legal_status=str(legal_status).strip().lower())
    rows = (
        query.order_by(PatentIntelRecord.updated_at.desc())
        .limit(max(1, min(int(limit), 500)))
        .all()
    )
    return [serialize_patent_intel(row) for row in rows]


def list_patent_legal_events(*, source_id: str | None = None, limit: int = 200) -> list[dict]:
    q = PatentLegalEvent.query
    if source_id:
        q = q.filter_by(source_id=str(source_id).strip())
    rows = (
        q.order_by(PatentLegalEvent.event_date.desc(), PatentLegalEvent.created_at.desc())
        .limit(max(1, min(int(limit), 1000)))
        .all()
    )
    return [
        {
            "source_id": row.source_id,
            "event_type": row.event_type,
            "event_date": row.event_date.date().isoformat() if row.event_date else None,
            "status": row.status,
            "detail": row.detail,
            "event_source": row.event_source,
            "created_at": row.created_at.isoformat() + "Z" if row.created_at else None,
        }
        for row in rows
    ]


def get_patent_intel_summary(*, window_days: int = 180) -> dict:
    lower = utc_now_naive() - timedelta(days=max(1, int(window_days)))
    rows = PatentIntelRecord.query.filter(PatentIntelRecord.updated_at >= lower).all()
    if not rows:
        return {
            "window_days": window_days,
            "records": 0,
            "family_coverage_rate": 0.0,
            "legal_status_distribution": {},
            "fto_risk_distribution": {},
            "jurisdiction_distribution": {},
        }

    legal_dist: dict[str, int] = {}
    risk_dist: dict[str, int] = {}
    jurisdiction_dist: dict[str, int] = {}
    family_coverage = 0
    explicit_family_coverage = 0
    for row in rows:
        legal = str(row.legal_status or "unknown")
        risk = str(row.fto_risk_level or "medium")
        jurisdiction = str(row.jurisdiction or "unknown")
        legal_dist[legal] = legal_dist.get(legal, 0) + 1
        risk_dist[risk] = risk_dist.get(risk, 0) + 1
        jurisdiction_dist[jurisdiction] = jurisdiction_dist.get(jurisdiction, 0) + 1
        if str(row.patent_family_id or "").strip():
            family_coverage += 1
        if str((row.meta_json or {}).get("family_id_source") or "") == "explicit":
            explicit_family_coverage += 1

    event_rows = (
        PatentLegalEvent.query.join(
            PatentIntelRecord,
            PatentIntelRecord.id == PatentLegalEvent.patent_intel_record_id,
        )
        .filter(PatentIntelRecord.updated_at >= lower)
        .all()
    )
    events_by_type: dict[str, int] = {}
    covered_source_ids = set()
    for event in event_rows:
        event_type = str(event.event_type or "status_observed")
        events_by_type[event_type] = events_by_type.get(event_type, 0) + 1
        covered_source_ids.add(str(event.source_id or ""))

    return {
        "window_days": window_days,
        "records": len(rows),
        "family_coverage_rate": round(family_coverage / max(1, len(rows)), 4),
        "explicit_family_coverage_rate": round(explicit_family_coverage / max(1, len(rows)), 4),
        "legal_event_coverage_rate": round(len(covered_source_ids) / max(1, len(rows)), 4),
        "legal_events_total": len(event_rows),
        "legal_events_by_type": events_by_type,
        "legal_status_distribution": legal_dist,
        "fto_risk_distribution": risk_dist,
        "jurisdiction_distribution": jurisdiction_dist,
    }
