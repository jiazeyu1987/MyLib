from __future__ import annotations

import base64
import hashlib
import math
import time
from datetime import datetime, timedelta

from sqlalchemy import and_, or_

from ..models import SourceDocument
from .time_utils import utc_now_naive
from .vector_retrieval_service import search_document_vectors


POSITIVE_TERMS = ["improve", "better", "stable", "advantage", "提升", "优势", "稳定"]
NEGATIVE_TERMS = ["risk", "issue", "problem", "decline", "风险", "问题", "下降"]
VECTOR_DIM = 64
STOPWORDS = {
    "and",
    "or",
    "the",
    "a",
    "an",
    "to",
    "for",
    "of",
    "in",
    "on",
    "with",
    "from",
    "by",
    "is",
    "are",
    "this",
    "that",
    "review",
}
TOPIC_HINTS: dict[str, set[str]] = {
    "t1_high_thermal_route": {"thermal", "conductivity", "composite", "route", "导热"},
    "t2_process_window_yield": {"process", "window", "manufacturability", "yield", "量产", "工艺"},
    "t3_cost_capex": {"cost", "capex", "feasibility", "pressure", "成本"},
    "t4_patent_fto": {"patent", "fto", "barrier", "ip", "专利"},
    "t5_competitor_teardown": {"competitor", "teardown", "benchmark", "竞品"},
    "t6_peer_roadmap": {"peer", "roadmap", "timing", "同业", "同行"},
    "t7_review_adoption": {"review", "adoption", "blind", "expert", "评审"},
    "t8_project_pivot": {"project", "pivot", "retro", "复盘", "方向"},
}
SOURCE_TYPE_HINTS: dict[str, set[str]] = {
    "paper": {"paper", "research", "publication", "论文"},
    "patent": {"patent", "fto", "claim", "专利"},
    "competitor": {"competitor", "teardown", "benchmark", "竞品"},
    "peer": {"peer", "roadmap", "同业", "同行"},
    "supply_chain": {"supply", "supply_chain", "vendor", "equipment", "lead", "供应链", "设备"},
    "standard": {"standard", "astm", "iec", "iso", "test method", "标准"},
    "market": {"market", "demand", "forecast", "application", "市场"},
    "review_system": {"review", "blind", "adoption", "评审"},
    "task_system": {"task", "cost", "capex", "立项"},
    "project_system": {"project", "pivot", "复盘"},
}
NOISE_SOURCE_PREFIXES = ("NOISE-", "INVALID-", "BAD-")


def _is_noise_source(source_id: str) -> bool:
    return str(source_id or "").upper().startswith(NOISE_SOURCE_PREFIXES)


def _parse_time_window(time_window: str | None) -> datetime | None:
    if not time_window:
        return None
    normalized = time_window.strip().lower()
    now = utc_now_naive()
    if normalized.endswith("m"):
        months = int(normalized[:-1] or "0")
        return now - timedelta(days=30 * months)
    if normalized.endswith("d"):
        days = int(normalized[:-1] or "0")
        return now - timedelta(days=days)
    return None


def _term_tokens(text: str) -> set[str]:
    merged = str(text or "").lower().replace("ft o", "fto")
    normalized = "".join(ch if ch.isalnum() else " " for ch in merged)
    tokens: set[str] = set()
    for token in normalized.split():
        if not token:
            continue
        if token.isdigit():
            continue
        if token in STOPWORDS:
            continue
        if token.isascii() and len(token) == 1:
            continue
        tokens.add(token)
    return tokens


def _semantic_score(query_text: str, title: str, summary: str, confidence: float, freshness_days: int) -> float:
    query_terms = _term_tokens(query_text)
    doc_terms = _term_tokens(f"{title} {summary}")
    if not query_terms or not doc_terms:
        return 0.0
    overlap = len(query_terms & doc_terms) / max(len(query_terms), 1)
    phrase_bonus = 0.2 if query_text.lower() in f"{title} {summary}".lower() else 0.0
    freshness_bonus = max(0.0, 0.2 - freshness_days / 3650)
    return round(0.55 * overlap + phrase_bonus + 0.25 * confidence + freshness_bonus, 4)


def _keyword_score(query_text: str, title: str, summary: str, confidence: float, freshness_days: int) -> float:
    query_terms = _term_tokens(query_text)
    doc_terms = _term_tokens(f"{title} {summary}")
    term_hits = len(query_terms & doc_terms)
    coverage = term_hits / max(len(query_terms), 1)
    freshness_bonus = 0.15 if freshness_days <= 45 else 0.0
    return round(0.5 * coverage + 0.3 * confidence + freshness_bonus, 4)


def _infer_intent(query_text: str, source_types: list[str] | None) -> dict:
    query_terms = _term_tokens(query_text)
    topic_tags = set()
    for topic, hints in TOPIC_HINTS.items():
        if hints & query_terms:
            topic_tags.add(topic)

    preferred_source_types = set(str(x).strip() for x in (source_types or []) if str(x).strip())
    if not preferred_source_types:
        for source_type, hints in SOURCE_TYPE_HINTS.items():
            if hints & query_terms:
                preferred_source_types.add(source_type)

    return {
        "query_terms": query_terms,
        "topic_tags": topic_tags,
        "preferred_source_types": preferred_source_types,
    }


def _source_quality_multiplier(source_id: str, source_type: str) -> float:
    raw = str(source_id or "").upper()
    if _is_noise_source(raw):
        return 0.05
    if "-EXT-" in raw:
        # External feed is useful but should not drown curated seed evidence.
        return 0.9
    if source_type in {
        "paper",
        "patent",
        "competitor",
        "peer",
        "supply_chain",
        "standard",
        "market",
        "task_system",
        "review_system",
        "project_system",
    }:
        return 1.0
    return 0.95


def _recency_multiplier(freshness_days: int) -> float:
    if freshness_days <= 45:
        return 1.0
    if freshness_days <= 180:
        return 0.97
    if freshness_days <= 365:
        return 0.94
    return 0.9


def _rule_rerank_bonus(query_terms: set[str], intent: dict, doc: SourceDocument, semantic: float, keyword: float) -> float:
    doc_text = f"{doc.title} {doc.summary or ''}".lower()
    doc_terms = _term_tokens(doc_text)
    coverage = len(query_terms & doc_terms) / max(len(query_terms), 1)

    bonus = 0.0
    bonus += 0.08 * coverage

    topic_hits = sum(1 for topic in intent.get("topic_tags", set()) if topic in doc_text)
    if topic_hits > 0:
        bonus += min(0.18, 0.1 + topic_hits * 0.04)

    preferred_source_types = intent.get("preferred_source_types", set())
    if preferred_source_types and doc.source_type in preferred_source_types:
        bonus += 0.06

    source_id = str(doc.source_id or "").upper()
    if "-EXT-" in source_id:
        bonus -= 0.03
    if _is_noise_source(source_id):
        bonus -= 0.35

    if semantic >= 0.35 and keyword >= 0.35:
        bonus += 0.03
    return round(bonus, 4)


def _apply_cross_encoder_rerank_stub(
    query_text: str,
    ranked: list[tuple[float, SourceDocument]],
) -> list[tuple[float, SourceDocument]]:
    # Extension hook for a future cross-encoder reranker.
    _ = query_text
    return ranked


def _vectorize(text: str) -> list[float]:
    tokens = list(_term_tokens(text))
    if not tokens:
        return [0.0] * VECTOR_DIM
    vec = [0.0] * VECTOR_DIM
    for token in tokens:
        digest = hashlib.sha256(token.encode("utf-8")).digest()
        idx = digest[0] % VECTOR_DIM
        sign = 1.0 if digest[1] % 2 == 0 else -1.0
        vec[idx] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


def _cosine(a: list[float], b: list[float]) -> float:
    if len(a) != len(b):
        return 0.0
    return sum(x * y for x, y in zip(a, b))


def _encode_cursor(offset: int) -> str:
    return base64.urlsafe_b64encode(str(offset).encode("utf-8")).decode("ascii")


def _decode_cursor(cursor: str) -> int:
    raw = base64.urlsafe_b64decode(cursor.encode("ascii")).decode("utf-8")
    value = int(raw)
    return max(0, value)


def _apply_filters(base_query, filters: dict | None):
    if not filters:
        return base_query

    q = base_query
    min_conf = filters.get("min_confidence")
    if min_conf is not None:
        q = q.filter(SourceDocument.confidence >= float(min_conf))

    language = filters.get("language")
    if language:
        q = q.filter(SourceDocument.language == str(language))

    source_refs = filters.get("source_refs")
    if isinstance(source_refs, list) and source_refs:
        refs = [str(x).strip() for x in source_refs if str(x).strip()]
        if refs:
            q = q.filter(SourceDocument.source_id.in_(refs))

    published_after = filters.get("published_after")
    if published_after:
        try:
            lower = datetime.fromisoformat(str(published_after))
            q = q.filter(and_(SourceDocument.published_at.is_not(None), SourceDocument.published_at >= lower))
        except ValueError:
            pass

    topic = str(filters.get("topic") or "").strip()
    region = str(filters.get("region") or "").strip()
    if topic:
        q = q.filter(
            or_(
                SourceDocument.title.ilike(f"%{topic}%"),
                SourceDocument.summary.ilike(f"%{topic}%"),
            )
        )
    if region:
        q = q.filter(
            or_(
                SourceDocument.title.ilike(f"%{region}%"),
                SourceDocument.summary.ilike(f"%{region}%"),
            )
        )
    return q


def _extract_conflicts(results: list[dict]) -> list[dict]:
    positives = []
    negatives = []
    for item in results:
        text = f"{item.get('title', '')} {item.get('summary', '')}".lower()
        if any(term in text for term in POSITIVE_TERMS):
            positives.append(item)
        if any(term in text for term in NEGATIVE_TERMS):
            negatives.append(item)
    if not positives or not negatives:
        return []
    return [
        {
            "stance": "positive",
            "source_refs": [doc.get("source_ref") for doc in positives[:3]],
        },
        {
            "stance": "negative",
            "source_refs": [doc.get("source_ref") for doc in negatives[:3]],
        },
    ]


def _freshness_days_for_doc(doc: SourceDocument) -> int:
    now = utc_now_naive()
    ts = doc.published_at or doc.captured_at
    if not ts:
        return 0
    return max(0, int((now - ts).days))


def query_documents(
    query_text: str,
    source_types: list[str] | None = None,
    time_window: str | None = None,
    filters: dict | None = None,
    top_k: int = 20,
    page: int = 1,
    page_size: int = 20,
    cursor: str | None = None,
    force_keyword_fallback: bool = False,
) -> dict:
    start_ts = time.perf_counter()
    query_text = (query_text or "").strip()
    if not query_text:
        return {
            "results": [],
            "total": 0,
            "page": page,
            "page_size": page_size,
            "next_cursor": None,
            "retrieval_mode": "semantic",
            "conflict_views": [],
            "latency_ms": 0,
        }

    page = max(1, int(page or 1))
    page_size = max(1, min(100, int(page_size or 20)))
    ranking_limit = max(page * page_size, int(top_k or 20))
    ranking_limit = min(max(ranking_limit, 20), 500)

    q = SourceDocument.query
    if source_types:
        q = q.filter(SourceDocument.source_type.in_(source_types))

    lower_bound = _parse_time_window(time_window)
    if lower_bound:
        q = q.filter(SourceDocument.captured_at >= lower_bound)
    q = _apply_filters(q, filters)

    candidates = q.order_by(SourceDocument.captured_at.desc()).limit(1200).all()
    candidates = [doc for doc in candidates if not _is_noise_source(doc.source_id)]
    intent = _infer_intent(query_text, source_types)
    query_terms = intent["query_terms"]
    chunk_vector_scores = search_document_vectors(
        query_text=query_text,
        source_types=source_types,
        time_window=time_window,
        top_k=min(len(candidates), 800),
    )

    retrieval_mode = "vector_semantic"
    if chunk_vector_scores:
        retrieval_mode = "chunk_vector_semantic"
    ranked = []
    try:
        if force_keyword_fallback:
            raise TimeoutError("semantic retrieval timeout")
        query_vec = _vectorize(query_text)
        for doc in candidates:
            freshness_days = max(0, (utc_now_naive() - doc.captured_at).days)
            semantic = _semantic_score(
                query_text,
                doc.title,
                doc.summary or "",
                float(doc.confidence),
                freshness_days,
            )
            keyword = _keyword_score(
                query_text,
                doc.title,
                doc.summary or "",
                float(doc.confidence),
                freshness_days,
            )
            vector = float(chunk_vector_scores.get(int(doc.id), 0.0))
            if vector <= 0.0:
                vector = _cosine(query_vec, _vectorize(f"{doc.title} {doc.summary or ''}"))
            rerank_bonus = _rule_rerank_bonus(query_terms, intent, doc, semantic, keyword)
            base = 0.46 * semantic + 0.26 * max(vector, 0.0) + 0.20 * keyword
            score = (base * _source_quality_multiplier(doc.source_id, doc.source_type) * _recency_multiplier(freshness_days)) + rerank_bonus
            score = round(score, 4)
            ranked.append((score, doc))
    except Exception:
        retrieval_mode = "keyword_fallback"
        ranked = []
        for doc in candidates:
            freshness_days = max(0, (utc_now_naive() - doc.captured_at).days)
            keyword = _keyword_score(query_text, doc.title, doc.summary or "", float(doc.confidence), freshness_days)
            rerank_bonus = _rule_rerank_bonus(query_terms, intent, doc, keyword, keyword)
            score = (keyword * _source_quality_multiplier(doc.source_id, doc.source_type) * _recency_multiplier(freshness_days)) + rerank_bonus
            score = round(score, 4)
            ranked.append((score, doc))

    ranked = _apply_cross_encoder_rerank_stub(query_text, ranked)
    ranked.sort(
        key=lambda item: (
            item[0],
            item[1].captured_at.timestamp() if item[1].captured_at else 0.0,
            item[1].source_id,
        ),
        reverse=True,
    )
    ranked = ranked[:ranking_limit]
    total = len(ranked)

    if cursor:
        try:
            offset = _decode_cursor(cursor)
        except Exception:
            offset = (page - 1) * page_size
    else:
        offset = (page - 1) * page_size
    offset = min(offset, max(total - 1, 0)) if total else 0

    selected = ranked[offset : offset + page_size]
    next_offset = offset + len(selected)
    next_cursor = _encode_cursor(next_offset) if next_offset < total else None

    results = []
    for score, doc in selected:
        snippet = (doc.summary or doc.title)[:220]
        freshness_days = _freshness_days_for_doc(doc)
        results.append(
            {
                "title": doc.title,
                "summary": doc.summary or "",
                "evidence_snippet": snippet,
                "source_ref": doc.source_id,
                "confidence": round(float(doc.confidence), 3),
                "published_at": doc.published_at.date().isoformat() if doc.published_at else None,
                "source_type": doc.source_type,
                "author": str(doc.author or ""),
                "freshness_days": freshness_days,
                "semantic_score": score,
            }
        )

    return {
        "results": results,
        "total": total,
        "page": page,
        "page_size": page_size,
        "next_cursor": next_cursor,
        "retrieval_mode": retrieval_mode,
        "conflict_views": _extract_conflicts(results),
        "latency_ms": int((time.perf_counter() - start_ts) * 1000),
    }
