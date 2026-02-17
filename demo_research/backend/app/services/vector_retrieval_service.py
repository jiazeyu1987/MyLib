from __future__ import annotations

import hashlib
import json
import math
import os
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta

from flask import current_app

from ..extensions import db
from ..models import DocumentChunk, SourceDocument
from .time_utils import utc_now_naive


VECTOR_DIM = 64


def _cfg(key: str, default: str = "") -> str:
    env_value = str(os.getenv(key, "") or "").strip()
    if env_value:
        return env_value
    try:
        value = str(current_app.config.get(key) or "").strip()
        if value:
            return value
    except Exception:
        pass
    return str(os.getenv(key, default) or "").strip()


def _vector_backend() -> str:
    backend = _cfg("VECTOR_BACKEND", os.getenv("VECTOR_BACKEND", "local")).lower()
    if backend in {"qdrant", "local"}:
        return backend
    url = _cfg("VECTOR_DB_URL", os.getenv("QDRANT_URL", ""))
    if "qdrant" in url.lower():
        return "qdrant"
    return "local"


def _qdrant_url() -> str:
    return _cfg("QDRANT_URL", _cfg("VECTOR_DB_URL", ""))


def _qdrant_collection() -> str:
    return _cfg("QDRANT_COLLECTION", "document_chunks")


def _qdrant_enabled() -> bool:
    return _vector_backend() == "qdrant" and bool(_qdrant_url())


def _http_json(method: str, url: str, payload: dict | None = None, timeout_sec: float = 8.0) -> dict:
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url=url,
        method=method.upper(),
        data=body,
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=max(1.0, timeout_sec)) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
    parsed = json.loads(raw) if raw else {}
    return parsed if isinstance(parsed, dict) else {}


def _qdrant_point_id(source_document_id: int, chunk_index: int) -> int:
    digest = hashlib.sha1(f"{source_document_id}:{chunk_index}".encode("utf-8")).hexdigest()[:15]
    return int(digest, 16)


def _ensure_qdrant_collection() -> None:
    base = _qdrant_url().rstrip("/")
    if not base:
        return
    collection = urllib.parse.quote(_qdrant_collection(), safe="")
    url = f"{base}/collections/{collection}"
    payload = {"vectors": {"size": VECTOR_DIM, "distance": "Cosine"}}
    try:
        _http_json("PUT", url, payload=payload, timeout_sec=6.0)
    except Exception:
        pass


def _upsert_qdrant_chunks(source_document_id: int, chunks: list[str]) -> None:
    if not _qdrant_enabled() or not chunks:
        return
    source = SourceDocument.query.get(int(source_document_id))
    if not source:
        return
    _ensure_qdrant_collection()
    base = _qdrant_url().rstrip("/")
    collection = urllib.parse.quote(_qdrant_collection(), safe="")
    url = f"{base}/collections/{collection}/points?wait=true"
    points = []
    for idx, chunk in enumerate(chunks):
        points.append(
            {
                "id": _qdrant_point_id(source_document_id, idx),
                "vector": _embed(chunk),
                "payload": {
                    "source_document_id": int(source_document_id),
                    "source_type": str(source.source_type or ""),
                    "captured_at": source.captured_at.isoformat() if source.captured_at else None,
                    "chunk_index": int(idx),
                },
            }
        )
    try:
        _http_json("PUT", url, payload={"points": points}, timeout_sec=8.0)
    except Exception:
        # Vector store failure should not block ingest path.
        pass


def _parse_time_window(time_window: str | None) -> datetime | None:
    if not time_window:
        return None
    normalized = str(time_window).strip().lower()
    now = utc_now_naive()
    if normalized.endswith("m"):
        months = int(normalized[:-1] or "0")
        return now - timedelta(days=30 * months)
    if normalized.endswith("d"):
        days = int(normalized[:-1] or "0")
        return now - timedelta(days=days)
    return None


def _tokens(text: str) -> list[str]:
    normalized = "".join(ch if ch.isalnum() else " " for ch in str(text or "").lower())
    return [token for token in normalized.split() if token]


def _embed(text: str) -> list[float]:
    tokens = _tokens(text)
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
    return float(sum(x * y for x, y in zip(a, b)))


def _chunk_text(text: str, chunk_size: int = 220, overlap: int = 40) -> list[str]:
    raw = str(text or "").strip()
    if not raw:
        return []
    if len(raw) <= chunk_size:
        return [raw]
    chunks: list[str] = []
    step = max(1, chunk_size - overlap)
    for idx in range(0, len(raw), step):
        chunk = raw[idx : idx + chunk_size].strip()
        if chunk:
            chunks.append(chunk)
        if idx + chunk_size >= len(raw):
            break
    return chunks


def index_document_chunks(source_document_id: int, source_text: str, max_chunks: int = 32) -> int:
    DocumentChunk.query.filter_by(source_document_id=source_document_id).delete()
    chunks = _chunk_text(source_text)[: max(1, min(int(max_chunks), 64))]
    inserted = 0
    for idx, chunk in enumerate(chunks):
        digest = hashlib.sha1(f"{source_document_id}:{idx}:{chunk}".encode("utf-8")).hexdigest()[:16]
        db.session.add(
            DocumentChunk(
                source_document_id=source_document_id,
                chunk_index=idx,
                chunk_text=chunk,
                embedding_id=f"emb-{digest}",
            )
        )
        inserted += 1
    _upsert_qdrant_chunks(source_document_id, chunks)
    return inserted


def _search_qdrant(
    *,
    query_text: str,
    source_types: list[str] | None = None,
    time_window: str | None = None,
    top_k: int = 400,
) -> dict[int, float]:
    base = _qdrant_url().rstrip("/")
    if not base:
        return {}
    collection = urllib.parse.quote(_qdrant_collection(), safe="")
    url = f"{base}/collections/{collection}/points/search"
    payload = {
        "vector": _embed(query_text),
        "limit": max(1, min(int(top_k), 1000)),
        "with_payload": True,
    }
    try:
        data = _http_json("POST", url, payload=payload, timeout_sec=8.0)
    except (urllib.error.URLError, TimeoutError, ValueError, RuntimeError):
        return {}

    hits = data.get("result")
    if not isinstance(hits, list):
        return {}
    lower = _parse_time_window(time_window)
    source_filter = set(source_types or [])
    best_by_doc: dict[int, float] = {}
    for item in hits:
        if not isinstance(item, dict):
            continue
        payload = item.get("payload")
        if not isinstance(payload, dict):
            continue
        source_document_id = payload.get("source_document_id")
        if source_document_id is None:
            continue
        try:
            doc_id = int(source_document_id)
        except (TypeError, ValueError):
            continue
        source_type = str(payload.get("source_type") or "")
        if source_filter and source_type not in source_filter:
            continue
        if lower:
            captured_at_raw = str(payload.get("captured_at") or "").replace("Z", "")
            try:
                captured_at = datetime.fromisoformat(captured_at_raw)
                if captured_at < lower:
                    continue
            except ValueError:
                pass
        score = max(0.0, float(item.get("score") or 0.0))
        prev = best_by_doc.get(doc_id, 0.0)
        if score > prev:
            best_by_doc[doc_id] = round(score, 4)
    return best_by_doc


def search_document_vectors(
    *,
    query_text: str,
    source_types: list[str] | None = None,
    time_window: str | None = None,
    top_k: int = 400,
) -> dict[int, float]:
    if _qdrant_enabled():
        external_scores = _search_qdrant(
            query_text=query_text,
            source_types=source_types,
            time_window=time_window,
            top_k=top_k,
        )
        if external_scores:
            return external_scores

    query_vec = _embed(query_text)
    lower_bound = _parse_time_window(time_window)

    q = db.session.query(DocumentChunk, SourceDocument).join(
        SourceDocument,
        SourceDocument.id == DocumentChunk.source_document_id,
    )
    if source_types:
        q = q.filter(SourceDocument.source_type.in_(source_types))
    if lower_bound:
        q = q.filter(SourceDocument.captured_at >= lower_bound)
    rows = q.limit(3000).all()

    best_by_doc: dict[int, float] = {}
    for chunk, doc in rows:
        score = max(_cosine(query_vec, _embed(chunk.chunk_text)), 0.0)
        prev = best_by_doc.get(int(doc.id), 0.0)
        if score > prev:
            best_by_doc[int(doc.id)] = round(score, 4)

    # Keep only top-k docs by vector score.
    sorted_pairs = sorted(best_by_doc.items(), key=lambda item: item[1], reverse=True)[: max(1, min(int(top_k), 1000))]
    return dict(sorted_pairs)
