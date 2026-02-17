from datetime import datetime, timedelta

from ..extensions import db
from ..models import SourceDocument
from .time_utils import utc_now_naive


def seed_sample_documents() -> None:
    if SourceDocument.query.count() > 0:
        return

    now = utc_now_naive()
    docs = [
        SourceDocument(
            source_id="PAPER-001",
            source_type="paper",
            title="High Thermal Conductivity Composite for Packaging",
            summary="Composite filler optimization improves thermal performance by 18% while keeping process stability.",
            author="Demo Research Group",
            published_at=now - timedelta(days=40),
            captured_at=now - timedelta(days=35),
            confidence=0.86,
            url_or_ref="https://example.com/paper-001",
        ),
        SourceDocument(
            source_id="PATENT-001",
            source_type="patent",
            title="Hybrid Filler System for Thermal Interface Materials",
            summary="Patent family describes hybrid filler architecture and process windows for stable mass production.",
            author="Demo IP Team",
            published_at=now - timedelta(days=70),
            captured_at=now - timedelta(days=65),
            confidence=0.82,
            url_or_ref="https://example.com/patent-001",
        ),
        SourceDocument(
            source_id="COMP-001",
            source_type="competitor",
            title="Competitor A New Packaging Material Launch",
            summary="New generation product claims lower cost and better manufacturability in existing production lines.",
            author="Competitor Intel Desk",
            published_at=now - timedelta(days=20),
            captured_at=now - timedelta(days=18),
            confidence=0.78,
            url_or_ref="https://example.com/competitor-001",
        ),
        SourceDocument(
            source_id="PEER-001",
            source_type="peer",
            title="Peer R&D Direction Update in Advanced Materials",
            summary="Peer companies are investing in mixed filler approaches to balance cost and thermal performance.",
            author="Industry Analyst",
            published_at=now - timedelta(days=55),
            captured_at=now - timedelta(days=50),
            confidence=0.8,
            url_or_ref="https://example.com/peer-001",
        ),
        SourceDocument(
            source_id="SUPPLY-001",
            source_type="supply_chain",
            title="Key Filler Supplier Expands Production Capacity",
            summary="Upstream filler and coupling-agent suppliers expanded capacity with 8-week lead-time stabilization.",
            author="Supply Chain Observer",
            published_at=now - timedelta(days=22),
            captured_at=now - timedelta(days=20),
            confidence=0.79,
            url_or_ref="https://example.com/supply-001",
        ),
        SourceDocument(
            source_id="STD-001",
            source_type="standard",
            title="Updated Thermal Interface Test Method Guidance",
            summary="Standard update clarifies sample conditioning, contact pressure, and repeatability requirements.",
            author="Standards Working Group",
            published_at=now - timedelta(days=15),
            captured_at=now - timedelta(days=12),
            confidence=0.81,
            url_or_ref="https://example.com/std-001",
        ),
        SourceDocument(
            source_id="MKT-001",
            source_type="market",
            title="High-Power Electronics TIM Demand Outlook",
            summary="Market signal indicates accelerated demand in EV power modules and AI server cooling subsystems.",
            author="Market Intelligence Team",
            published_at=now - timedelta(days=10),
            captured_at=now - timedelta(days=8),
            confidence=0.77,
            url_or_ref="https://example.com/mkt-001",
        ),
    ]
    db.session.add_all(docs)
    db.session.commit()
