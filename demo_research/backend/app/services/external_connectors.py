from __future__ import annotations

import hashlib
import json
import os
import ssl
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import timedelta
from typing import Protocol

from .time_utils import utc_now_naive


ARXIV_API = "http://export.arxiv.org/api/query"
GOOGLE_NEWS_RSS = "https://news.google.com/rss/search"
DEFAULT_HTTP_TIMEOUT_SEC = 15


@dataclass
class ConnectorFetchResult:
    documents: list[dict]
    next_cursor: str
    latest_published_at: str | None
    provider: str


class ExternalConnector(Protocol):
    source_type: str
    provider: str

    def incremental_fetch(
        self,
        *,
        last_cursor: str | None,
        last_published_at: str | None,
        limit: int,
        time_window: str,
        connector_mode: str | None = None,
    ) -> ConnectorFetchResult: ...


def _parse_months(time_window: str) -> int:
    raw = str(time_window or "24m").strip().lower()
    if raw.endswith("m") and raw[:-1].isdigit():
        return max(1, min(36, int(raw[:-1])))
    return 24


def _normalize_mode(raw_mode: str | None) -> str:
    mode = str(raw_mode or os.getenv("EXTERNAL_CONNECTOR_MODE", "mock")).strip().lower()
    if mode in {"live", "hybrid", "mock"}:
        return mode
    return "mock"


def _http_get_text(url: str, timeout_sec: int = DEFAULT_HTTP_TIMEOUT_SEC) -> str:
    ignore_ssl = str(os.getenv("EXTERNAL_CONNECTOR_INSECURE_SSL", "0")).strip() in {"1", "true", "yes"}
    context = ssl._create_unverified_context() if ignore_ssl else None
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "rnd-assistant-mvp/1.0 (+external-intel)",
            "Accept": "application/json,application/xml,text/xml,text/plain,*/*",
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout_sec, context=context) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _safe_date_text(raw: str | None) -> str | None:
    if not raw:
        return None
    text = str(raw).strip()
    if len(text) >= 10:
        return text[:10]
    return None


def _stable_doc_id(prefix: str, seed: str) -> str:
    digest = hashlib.sha1(seed.encode("utf-8")).hexdigest()[:10].upper()
    return f"{prefix}-LIVE-{digest}"


class MockBaseConnector:
    source_type = "unknown"
    provider = "mock-provider"
    prefix = "DOC"

    def _build_document(self, idx: int, months: int) -> dict:
        now = utc_now_naive()
        # Keep synthetic data in time_window for query filtering checks.
        days_back = idx % max(30, months * 30)
        published = (now - timedelta(days=days_back)).date().isoformat()
        return {
            "source_id": f"{self.prefix}-EXT-{idx:06d}",
            "source_type": self.source_type,
            "source_format": "text",
            "title": f"{self.source_type} external signal {idx}",
            "summary": (
                f"{self.source_type} incremental signal {idx}; provider={self.provider}; "
                "focus on route, manufacturability, cost, and evidence traceability."
            ),
            "content": (
                f"external_source={self.source_type} provider={self.provider} idx={idx} "
                "keywords: thermal, process, cost, patent, competitor, peer."
            ),
            "url_or_ref": f"https://external.mock/{self.source_type}/{idx}",
            "published_at": published,
            "language": "en" if idx % 3 == 0 else "zh",
            "confidence": round(0.7 + ((idx % 20) / 100), 3),
        }

    def _mock_fetch(
        self,
        *,
        last_cursor: str | None,
        limit: int,
        time_window: str,
    ) -> ConnectorFetchResult:
        months = _parse_months(time_window)
        cursor = int(str(last_cursor or "0"))
        size = max(0, min(int(limit), 1000))
        docs = [self._build_document(cursor + idx + 1, months) for idx in range(size)]
        latest = docs[0]["published_at"] if docs else None
        return ConnectorFetchResult(
            documents=docs,
            next_cursor=str(cursor + len(docs)),
            latest_published_at=latest,
            provider=self.provider,
        )

    def incremental_fetch(
        self,
        *,
        last_cursor: str | None,
        last_published_at: str | None,
        limit: int,
        time_window: str,
        connector_mode: str | None = None,
    ) -> ConnectorFetchResult:
        _ = last_published_at
        _ = connector_mode
        return self._mock_fetch(last_cursor=last_cursor, limit=limit, time_window=time_window)


class ArxivPaperConnector(MockBaseConnector):
    source_type = "paper"
    provider = "arxiv"
    prefix = "PAPER"

    def _live_fetch(self, *, last_cursor: str | None, limit: int) -> ConnectorFetchResult:
        start = max(0, int(str(last_cursor or "0")))
        size = max(0, min(int(limit), 100))
        if size <= 0:
            return ConnectorFetchResult(documents=[], next_cursor=str(start), latest_published_at=None, provider=self.provider)
        params = urllib.parse.urlencode(
            {
                "search_query": os.getenv("EXTERNAL_PAPER_QUERY", "all:thermal conductivity composite"),
                "start": start,
                "max_results": size,
                "sortBy": "submittedDate",
                "sortOrder": "descending",
            }
        )
        xml_text = _http_get_text(f"{ARXIV_API}?{params}")
        root = ET.fromstring(xml_text)
        ns = {"atom": "http://www.w3.org/2005/Atom"}
        docs: list[dict] = []
        for entry in root.findall("atom:entry", ns):
            title = (entry.findtext("atom:title", default="", namespaces=ns) or "").strip()
            summary = (entry.findtext("atom:summary", default="", namespaces=ns) or "").strip()
            link = ""
            for link_node in entry.findall("atom:link", ns):
                href = (link_node.attrib or {}).get("href")
                if href:
                    link = href
                    break
            published = _safe_date_text(entry.findtext("atom:published", default="", namespaces=ns))
            doc_seed = f"{title}|{link}|{published}"
            docs.append(
                {
                    "source_id": _stable_doc_id(self.prefix, doc_seed),
                    "source_type": self.source_type,
                    "source_format": "web",
                    "title": title or "arxiv paper",
                    "summary": summary[:1000] or "arxiv abstract",
                    "content": summary or title,
                    "url_or_ref": link or "https://arxiv.org",
                    "published_at": published,
                    "language": "en",
                    "confidence": 0.86,
                }
            )
        latest = docs[0]["published_at"] if docs else None
        return ConnectorFetchResult(
            documents=docs,
            next_cursor=str(start + len(docs)),
            latest_published_at=latest,
            provider=self.provider,
        )

    def incremental_fetch(
        self,
        *,
        last_cursor: str | None,
        last_published_at: str | None,
        limit: int,
        time_window: str,
        connector_mode: str | None = None,
    ) -> ConnectorFetchResult:
        _ = last_published_at
        _ = time_window
        mode = _normalize_mode(connector_mode)
        if mode == "mock":
            return self._mock_fetch(last_cursor=last_cursor, limit=limit, time_window=time_window)
        try:
            return self._live_fetch(last_cursor=last_cursor, limit=limit)
        except Exception:
            if mode == "live":
                raise
            return self._mock_fetch(last_cursor=last_cursor, limit=limit, time_window=time_window)


class PatentDatabaseConnector(MockBaseConnector):
    source_type = "patent"
    provider = "patentsview"
    prefix = "PATENT"

    def _build_document(self, idx: int, months: int) -> dict:
        base = super()._build_document(idx, months)
        patent_no = f"US{2020000000 + idx}"
        family = f"FAM-{(900000 + idx)}"
        legal_status = "granted" if idx % 3 != 0 else "pending"
        base.update(
            {
                "title": f"{patent_no} thermal interface material architecture",
                "content": (
                    f"patent_number={patent_no}; patent_family_id={family}; "
                    f"legal_status={legal_status}; claim scope over filler matrix layout."
                ),
                "url_or_ref": f"https://patents.google.com/patent/{patent_no}",
                "patent_number": patent_no,
                "patent_family_id": family,
                "legal_status": legal_status,
                "assignee": "Mock Patent Labs",
                "legal_events": [
                    {
                        "event_type": "grant" if legal_status == "granted" else "application",
                        "event_date": base.get("published_at"),
                        "status": legal_status,
                        "detail": "mock legal event",
                        "event_source": "mock_patent_connector",
                    }
                ],
            }
        )
        return base

    def _live_fetch(self, *, last_cursor: str | None, limit: int) -> ConnectorFetchResult:
        cursor = max(0, int(str(last_cursor or "0")))
        size = max(0, min(int(limit), 100))
        if size <= 0:
            return ConnectorFetchResult(documents=[], next_cursor=str(cursor), latest_published_at=None, provider=self.provider)

        endpoint = str(os.getenv("EXTERNAL_PATENT_API_URL", "https://api.patentsview.org/patents/query")).strip()
        query_text = str(
            os.getenv(
                "EXTERNAL_PATENT_QUERY",
                "thermal conductivity composite manufacturability",
            )
        ).strip()
        fields = [
            "patent_number",
            "patent_title",
            "patent_abstract",
            "patent_date",
            "patent_type",
            "patent_kind",
            "patent_family_id",
            "patent_application_number",
            "patent_sequence",
            "assignee_organization",
            "assignee_first_name",
            "assignee_last_name",
        ]
        params = urllib.parse.urlencode(
            {
                "q": json.dumps(
                    {
                        "_or": [
                            {"_text_any": {"patent_title": query_text}},
                            {"_text_any": {"patent_abstract": query_text}},
                        ]
                    }
                ),
                "f": json.dumps(fields),
                "o": json.dumps({"per_page": size, "page": max(1, (cursor // max(1, size)) + 1)}),
            }
        )
        raw = _http_get_text(f"{endpoint}?{params}")
        parsed = json.loads(raw or "{}")
        patents = parsed.get("patents")
        if patents is None and isinstance(parsed.get("data"), dict):
            patents = parsed["data"].get("patents")
        if not isinstance(patents, list):
            patents = []

        docs: list[dict] = []
        for item in patents[:size]:
            if not isinstance(item, dict):
                continue
            patent_number = str(item.get("patent_number") or "").strip().upper()
            title = str(item.get("patent_title") or "").strip()
            abstract = str(item.get("patent_abstract") or "").strip()
            published_at = _safe_date_text(item.get("patent_date"))
            assignee = str(
                item.get("assignee_organization")
                or " ".join(
                    [
                        str(item.get("assignee_first_name") or "").strip(),
                        str(item.get("assignee_last_name") or "").strip(),
                    ]
                ).strip()
            ).strip()
            kind = str(item.get("patent_kind") or "").strip().upper()
            ptype = str(item.get("patent_type") or "").strip().upper()
            legal_status = "granted" if any(token in f"{kind} {ptype}" for token in {"B", "GRANT"}) else "pending"
            family_id = str(item.get("patent_family_id") or "").strip() or None
            if not family_id:
                family_id = (
                    str(item.get("patent_application_number") or "").strip()
                    or str(item.get("patent_sequence") or "").strip()
                    or None
                )
            if family_id:
                family_id = family_id.upper()
            seed = f"{patent_number}|{title}|{published_at}"
            legal_events = [
                {
                    "event_type": "grant" if legal_status == "granted" else "application",
                    "event_date": published_at,
                    "status": legal_status,
                    "detail": f"kind={kind or 'unknown'} type={ptype or 'unknown'}",
                    "event_source": "patentsview",
                }
            ]
            docs.append(
                {
                    "source_id": _stable_doc_id(self.prefix, seed),
                    "source_type": self.source_type,
                    "source_format": "text",
                    "title": title or (patent_number or "patent record"),
                    "summary": (abstract[:1000] or "patent abstract unavailable"),
                    "content": (
                        f"patent_number={patent_number}; patent_family_id={family_id}; "
                        f"legal_status={legal_status}; assignee={assignee}; {abstract}"
                    ),
                    "url_or_ref": (
                        f"https://patents.google.com/patent/{patent_number}"
                        if patent_number
                        else "https://api.patentsview.org"
                    ),
                    "published_at": published_at,
                    "language": "en",
                    "confidence": 0.88,
                    "patent_number": patent_number,
                    "patent_family_id": family_id,
                    "legal_status": legal_status,
                    "assignee": assignee,
                    "legal_events": legal_events,
                }
            )

        latest = docs[0]["published_at"] if docs else None
        return ConnectorFetchResult(
            documents=docs,
            next_cursor=str(cursor + len(docs)),
            latest_published_at=latest,
            provider=self.provider,
        )

    def incremental_fetch(
        self,
        *,
        last_cursor: str | None,
        last_published_at: str | None,
        limit: int,
        time_window: str,
        connector_mode: str | None = None,
    ) -> ConnectorFetchResult:
        _ = last_published_at
        _ = time_window
        mode = _normalize_mode(connector_mode)
        if mode == "mock":
            return self._mock_fetch(last_cursor=last_cursor, limit=limit, time_window=time_window)
        try:
            return self._live_fetch(last_cursor=last_cursor, limit=limit)
        except Exception:
            if mode == "live":
                raise
            return self._mock_fetch(last_cursor=last_cursor, limit=limit, time_window=time_window)


class GoogleNewsRSSConnector(MockBaseConnector):
    source_type = "unknown"
    provider = "google_news_rss"
    prefix = "DOC"
    query = "thermal materials"

    def _live_fetch(self, *, last_cursor: str | None, limit: int) -> ConnectorFetchResult:
        cursor = max(0, int(str(last_cursor or "0")))
        size = max(0, min(int(limit), 100))
        if size <= 0:
            return ConnectorFetchResult(documents=[], next_cursor=str(cursor), latest_published_at=None, provider=self.provider)

        query = urllib.parse.quote(self.query)
        url = f"{GOOGLE_NEWS_RSS}?q={query}&hl=en-US&gl=US&ceid=US:en"
        rss_text = _http_get_text(url)
        root = ET.fromstring(rss_text)
        items = root.findall(".//item")
        selected = items[cursor : cursor + size]
        docs: list[dict] = []
        for item in selected:
            title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            pub_date_raw = (item.findtext("pubDate") or "").strip()
            published = None
            if pub_date_raw:
                # RFC822 date text, keep YYYY-MM-DD from leading 16 chars when possible.
                # Example: Tue, 18 Feb 2026 03:00:00 GMT
                try:
                    import email.utils as eutils

                    parsed = eutils.parsedate_to_datetime(pub_date_raw)
                    if parsed:
                        published = parsed.date().isoformat()
                except Exception:
                    published = None
            seed = f"{title}|{link}|{published}"
            docs.append(
                {
                    "source_id": _stable_doc_id(self.prefix, seed),
                    "source_type": self.source_type,
                    "source_format": "web",
                    "title": title or f"{self.source_type} signal",
                    "summary": f"{self.source_type} external signal from Google News RSS",
                    "content": title,
                    "url_or_ref": link or "https://news.google.com",
                    "published_at": published,
                    "language": "en",
                    "confidence": 0.74,
                }
            )
        latest = docs[0]["published_at"] if docs else None
        return ConnectorFetchResult(
            documents=docs,
            next_cursor=str(cursor + len(docs)),
            latest_published_at=latest,
            provider=self.provider,
        )

    def incremental_fetch(
        self,
        *,
        last_cursor: str | None,
        last_published_at: str | None,
        limit: int,
        time_window: str,
        connector_mode: str | None = None,
    ) -> ConnectorFetchResult:
        _ = last_published_at
        _ = time_window
        mode = _normalize_mode(connector_mode)
        if mode == "mock":
            return self._mock_fetch(last_cursor=last_cursor, limit=limit, time_window=time_window)
        try:
            live_result = self._live_fetch(last_cursor=last_cursor, limit=limit)
            # In hybrid mode, allow deterministic fallback when RSS temporarily returns no items.
            if mode == "hybrid" and not list(live_result.documents or []):
                mock_result = self._mock_fetch(last_cursor=last_cursor, limit=limit, time_window=time_window)
                mock_result.provider = f"{self.provider}-hybrid-fallback"
                return mock_result
            return live_result
        except Exception:
            if mode == "live":
                raise
            return self._mock_fetch(last_cursor=last_cursor, limit=limit, time_window=time_window)


class CompetitorIntelConnector(GoogleNewsRSSConnector):
    source_type = "competitor"
    provider = "google_news_competitor"
    prefix = "COMP"
    query = os.getenv("EXTERNAL_COMPETITOR_QUERY", "thermal material competitor launch teardown")


class PeerRoadmapConnector(GoogleNewsRSSConnector):
    source_type = "peer"
    provider = "google_news_peer"
    prefix = "PEER"
    query = os.getenv("EXTERNAL_PEER_QUERY", "thermal materials industry roadmap")


class SupplyChainIntelConnector(GoogleNewsRSSConnector):
    source_type = "supply_chain"
    provider = "google_news_supply_chain"
    prefix = "SUPPLY"
    query = os.getenv(
        "EXTERNAL_SUPPLY_CHAIN_QUERY",
        "thermal material supply chain equipment capacity lead time",
    )


class StandardIntelConnector(GoogleNewsRSSConnector):
    source_type = "standard"
    provider = "google_news_standard"
    prefix = "STD"
    query = os.getenv(
        "EXTERNAL_STANDARD_QUERY",
        "thermal materials standard test method ASTM IEC ISO",
    )


class MarketIntelConnector(GoogleNewsRSSConnector):
    source_type = "market"
    provider = "google_news_market"
    prefix = "MKT"
    query = os.getenv(
        "EXTERNAL_MARKET_QUERY",
        "thermal interface materials market demand forecast application trend",
    )


CONNECTOR_REGISTRY: dict[str, ExternalConnector] = {
    "paper": ArxivPaperConnector(),
    "patent": PatentDatabaseConnector(),
    "competitor": CompetitorIntelConnector(),
    "peer": PeerRoadmapConnector(),
    "supply_chain": SupplyChainIntelConnector(),
    "standard": StandardIntelConnector(),
    "market": MarketIntelConnector(),
}
