"""patent legal events table

Revision ID: 20260217_0005
Revises: 20260217_0004
Create Date: 2026-02-17 19:35:00
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20260217_0005"
down_revision = "20260217_0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "patent_legal_events",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("patent_intel_record_id", sa.Integer(), nullable=False),
        sa.Column("source_id", sa.String(length=128), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("event_date", sa.DateTime(), nullable=True),
        sa.Column("status", sa.String(length=32), nullable=True),
        sa.Column("detail", sa.Text(), nullable=True),
        sa.Column("event_source", sa.String(length=64), nullable=False),
        sa.Column("meta_json", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["patent_intel_record_id"], ["patent_intel_records.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_patent_legal_events_patent_intel_record_id", "patent_legal_events", ["patent_intel_record_id"])
    op.create_index("ix_patent_legal_events_source_id", "patent_legal_events", ["source_id"])
    op.create_index("ix_patent_legal_events_event_type", "patent_legal_events", ["event_type"])
    op.create_index("ix_patent_legal_events_event_date", "patent_legal_events", ["event_date"])
    op.create_index("ix_patent_legal_events_status", "patent_legal_events", ["status"])


def downgrade() -> None:
    op.drop_index("ix_patent_legal_events_status", table_name="patent_legal_events")
    op.drop_index("ix_patent_legal_events_event_date", table_name="patent_legal_events")
    op.drop_index("ix_patent_legal_events_event_type", table_name="patent_legal_events")
    op.drop_index("ix_patent_legal_events_source_id", table_name="patent_legal_events")
    op.drop_index("ix_patent_legal_events_patent_intel_record_id", table_name="patent_legal_events")
    op.drop_table("patent_legal_events")
