"""patent intel records

Revision ID: 20260217_0003
Revises: 20260217_0002
Create Date: 2026-02-17 16:20:00
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20260217_0003"
down_revision = "20260217_0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "patent_intel_records" not in tables:
        op.create_table(
            "patent_intel_records",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("source_document_id", sa.Integer(), nullable=False),
            sa.Column("source_id", sa.String(length=128), nullable=False),
            sa.Column("patent_number", sa.String(length=64), nullable=True),
            sa.Column("jurisdiction", sa.String(length=16), nullable=True),
            sa.Column("legal_status", sa.String(length=32), nullable=False),
            sa.Column("fto_risk_level", sa.String(length=16), nullable=False),
            sa.Column("assignee", sa.String(length=128), nullable=True),
            sa.Column("claim_summary", sa.Text(), nullable=True),
            sa.Column("meta_json", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["source_document_id"], ["source_documents.id"]),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("source_document_id"),
            sa.UniqueConstraint("source_id"),
        )
        op.create_index(
            "ix_patent_intel_records_source_document_id",
            "patent_intel_records",
            ["source_document_id"],
            unique=True,
        )
        op.create_index(
            "ix_patent_intel_records_source_id",
            "patent_intel_records",
            ["source_id"],
            unique=True,
        )
        op.create_index(
            "ix_patent_intel_records_patent_number",
            "patent_intel_records",
            ["patent_number"],
            unique=False,
        )
        op.create_index(
            "ix_patent_intel_records_legal_status",
            "patent_intel_records",
            ["legal_status"],
            unique=False,
        )
        op.create_index(
            "ix_patent_intel_records_fto_risk_level",
            "patent_intel_records",
            ["fto_risk_level"],
            unique=False,
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    if "patent_intel_records" in tables:
        op.drop_index("ix_patent_intel_records_fto_risk_level", table_name="patent_intel_records")
        op.drop_index("ix_patent_intel_records_legal_status", table_name="patent_intel_records")
        op.drop_index("ix_patent_intel_records_patent_number", table_name="patent_intel_records")
        op.drop_index("ix_patent_intel_records_source_id", table_name="patent_intel_records")
        op.drop_index(
            "ix_patent_intel_records_source_document_id",
            table_name="patent_intel_records",
        )
        op.drop_table("patent_intel_records")
