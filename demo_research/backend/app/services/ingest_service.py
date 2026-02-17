from __future__ import annotations

import hashlib
import io
import re
import zipfile
from dataclasses import dataclass
from datetime import datetime


SUPPORTED_SOURCE_FORMATS = {"pdf", "word", "excel", "web", "ocr", "text"}


@dataclass
class ParseResult:
    title: str
    summary: str
    source_format: str
    confidence: float
    url_or_ref: str
    source_type: str
    author: str


def _strip_html(raw_html: str) -> str:
    text = re.sub(r"<script[\s\S]*?</script>", " ", raw_html, flags=re.IGNORECASE)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def _normalize_excel_content(doc: dict) -> str:
    if isinstance(doc.get("sheets"), list):
        rows = []
        for sheet in doc["sheets"]:
            if isinstance(sheet, list):
                rows.extend([str(item) for item in sheet])
            else:
                rows.append(str(sheet))
        if rows:
            return " | ".join(rows)
    return str(doc.get("content") or "")


def _extract_text(doc: dict, source_format: str) -> str:
    if source_format in {"pdf", "word", "text"}:
        return str(doc.get("extracted_text") or doc.get("content") or "").strip()
    if source_format == "excel":
        return _normalize_excel_content(doc).strip()
    if source_format == "web":
        html = str(doc.get("html") or doc.get("content") or "")
        return _strip_html(html)
    if source_format == "ocr":
        return str(doc.get("ocr_text") or doc.get("content") or "").strip()
    raise ValueError(f"unsupported source_format: {source_format}")


def detect_source_format(filename: str, fallback: str = "text") -> str:
    lowered = (filename or "").strip().lower()
    if lowered.endswith(".pdf"):
        return "pdf"
    if lowered.endswith(".docx") or lowered.endswith(".doc"):
        return "word"
    if lowered.endswith(".xlsx") or lowered.endswith(".xls"):
        return "excel"
    if lowered.endswith(".html") or lowered.endswith(".htm"):
        return "web"
    if lowered.endswith(".png") or lowered.endswith(".jpg") or lowered.endswith(".jpeg") or lowered.endswith(".bmp"):
        return "ocr"
    return fallback


def _extract_pdf_bytes(raw: bytes) -> str:
    try:
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(io.BytesIO(raw))
        chunks = []
        for page in reader.pages[:30]:
            chunks.append(page.extract_text() or "")
        return "\n".join(chunks).strip()
    except Exception:
        # Fallback: best-effort text decode for simple generated PDFs.
        return raw.decode("utf-8", errors="ignore").strip()


def _extract_docx_bytes(raw: bytes) -> str:
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as zf:
            with zf.open("word/document.xml") as fp:
                xml = fp.read().decode("utf-8", errors="ignore")
        text = re.sub(r"<[^>]+>", " ", xml)
        text = re.sub(r"\s+", " ", text)
        return text.strip()
    except Exception:
        return raw.decode("utf-8", errors="ignore").strip()


def _extract_excel_bytes(raw: bytes) -> str:
    try:
        from openpyxl import load_workbook  # type: ignore

        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        cells = []
        for sheet in wb.worksheets[:3]:
            for row in sheet.iter_rows(min_row=1, max_row=120, max_col=12):
                for cell in row:
                    if cell.value is not None:
                        cells.append(str(cell.value))
        return " | ".join(cells)
    except Exception:
        return raw.decode("utf-8", errors="ignore").strip()


def parse_uploaded_file(
    *,
    filename: str,
    raw_bytes: bytes,
    source_format: str | None = None,
    source_type: str = "unknown",
    title: str | None = None,
    summary: str | None = None,
    url_or_ref: str | None = None,
    confidence: float = 0.8,
    author: str | None = None,
) -> ParseResult:
    fmt = (source_format or detect_source_format(filename)).lower()
    if fmt not in SUPPORTED_SOURCE_FORMATS:
        raise ValueError("unsupported source_format")

    if fmt == "pdf":
        extracted = _extract_pdf_bytes(raw_bytes)
    elif fmt == "word":
        extracted = _extract_docx_bytes(raw_bytes)
    elif fmt == "excel":
        extracted = _extract_excel_bytes(raw_bytes)
    elif fmt == "web":
        extracted = _strip_html(raw_bytes.decode("utf-8", errors="ignore"))
    elif fmt == "ocr":
        extracted = raw_bytes.decode("utf-8", errors="ignore")
    else:
        extracted = raw_bytes.decode("utf-8", errors="ignore")

    extracted = extracted.strip()
    if not extracted:
        raise ValueError("empty extracted text")

    normalized_title = (title or filename or extracted[:80] or "Untitled").strip()
    normalized_summary = (summary or extracted[:400]).strip()
    return ParseResult(
        title=normalized_title,
        summary=normalized_summary,
        source_format=fmt,
        confidence=max(0.0, min(1.0, float(confidence))),
        url_or_ref=(url_or_ref or f"file://{filename}").strip(),
        source_type=source_type or "unknown",
        author=str(author or "").strip()[:128],
    )


def parse_document(doc: dict, default_source_type: str) -> ParseResult:
    source_format = str(doc.get("source_format") or "text").strip().lower()
    if source_format not in SUPPORTED_SOURCE_FORMATS:
        raise ValueError("unsupported source_format")

    extracted_text = _extract_text(doc, source_format)
    if not extracted_text:
        raise ValueError("empty extracted text")

    title = str(doc.get("title") or extracted_text[:80] or "Untitled").strip()
    summary = str(doc.get("summary") or extracted_text[:400]).strip()
    confidence = float(doc.get("confidence", 0.8))
    url_or_ref = str(doc.get("url_or_ref") or "manual://ingest")
    source_type = str(doc.get("source_type") or default_source_type or "unknown").strip()
    author = str(doc.get("author") or "").strip()[:128]
    return ParseResult(
        title=title,
        summary=summary,
        source_format=source_format,
        confidence=max(0.0, min(1.0, confidence)),
        url_or_ref=url_or_ref,
        source_type=source_type,
        author=author,
    )


def document_signature(title: str, summary: str, published_at: datetime | None) -> str:
    published = published_at.isoformat() if published_at else ""
    base = f"{title.strip().lower()}|{published}|{summary.strip().lower()[:800]}"
    return hashlib.sha1(base.encode("utf-8")).hexdigest()


def completeness_ratio(title: str, summary: str, url_or_ref: str, source_type: str) -> float:
    required = [title, summary, url_or_ref, source_type]
    present = sum(1 for item in required if str(item or "").strip())
    return round(present / len(required), 3)
