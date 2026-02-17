"""spec gap closeout fields

Revision ID: 20260217_0004
Revises: 20260217_0003
Create Date: 2026-02-17 18:20:00
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20260217_0004"
down_revision = "20260217_0003"
branch_labels = None
depends_on = None


def _table_columns(inspector: sa.Inspector, table_name: str) -> set[str]:
    try:
        return {col["name"] for col in inspector.get_columns(table_name)}
    except Exception:
        return set()


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "source_documents" in tables:
        cols = _table_columns(inspector, "source_documents")
        if "author" not in cols:
            op.add_column("source_documents", sa.Column("author", sa.String(length=128), nullable=True))

    if "patent_intel_records" in tables:
        cols = _table_columns(inspector, "patent_intel_records")
        if "patent_family_id" not in cols:
            op.add_column("patent_intel_records", sa.Column("patent_family_id", sa.String(length=64), nullable=True))
            op.create_index(
                "ix_patent_intel_records_patent_family_id",
                "patent_intel_records",
                ["patent_family_id"],
                unique=False,
            )

    if "kpi_sync_states" not in tables:
        op.create_table(
            "kpi_sync_states",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("source_name", sa.String(length=64), nullable=False),
            sa.Column("last_cursor", sa.String(length=256), nullable=True),
            sa.Column("last_synced_at", sa.DateTime(), nullable=True),
            sa.Column("last_status", sa.String(length=16), nullable=False),
            sa.Column("meta_json", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("source_name"),
        )
        op.create_index("ix_kpi_sync_states_source_name", "kpi_sync_states", ["source_name"], unique=True)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "kpi_sync_states" in tables:
        op.drop_index("ix_kpi_sync_states_source_name", table_name="kpi_sync_states")
        op.drop_table("kpi_sync_states")

    # Keep source_documents/patent_intel_records columns untouched for downgrade
    # compatibility on SQLite. Previous revisions eventually drop whole tables.
