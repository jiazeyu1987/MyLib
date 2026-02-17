"""external ingest tables

Revision ID: 20260217_0002
Revises: 20260217_0001
Create Date: 2026-02-17 00:30:00
"""

from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20260217_0002"
down_revision = "20260217_0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "external_source_states" not in tables:
        op.create_table(
            "external_source_states",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("source_type", sa.String(length=32), nullable=False),
            sa.Column("last_cursor", sa.String(length=256), nullable=True),
            sa.Column("last_published_at", sa.DateTime(), nullable=True),
            sa.Column("last_run_at", sa.DateTime(), nullable=True),
            sa.Column("meta_json", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("source_type"),
        )
        op.create_index(
            "ix_external_source_states_source_type",
            "external_source_states",
            ["source_type"],
            unique=True,
        )

    if "external_ingest_runs" not in tables:
        op.create_table(
            "external_ingest_runs",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("run_id", sa.String(length=64), nullable=False),
            sa.Column("trigger_source", sa.String(length=32), nullable=False),
            sa.Column("status", sa.String(length=16), nullable=False),
            sa.Column("total_sources", sa.Integer(), nullable=False),
            sa.Column("success_sources", sa.Integer(), nullable=False),
            sa.Column("failed_sources", sa.Integer(), nullable=False),
            sa.Column("total_fetched", sa.Integer(), nullable=False),
            sa.Column("total_ingested", sa.Integer(), nullable=False),
            sa.Column("total_failed", sa.Integer(), nullable=False),
            sa.Column("retry_cases", sa.Integer(), nullable=False),
            sa.Column("retry_successes", sa.Integer(), nullable=False),
            sa.Column("latency_p95_ms", sa.Integer(), nullable=False),
            sa.Column("started_at", sa.DateTime(), nullable=False),
            sa.Column("finished_at", sa.DateTime(), nullable=True),
            sa.Column("report_json", sa.JSON(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("run_id"),
        )
        op.create_index("ix_external_ingest_runs_run_id", "external_ingest_runs", ["run_id"], unique=True)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    if "external_ingest_runs" in tables:
        op.drop_index("ix_external_ingest_runs_run_id", table_name="external_ingest_runs")
        op.drop_table("external_ingest_runs")
    if "external_source_states" in tables:
        op.drop_index("ix_external_source_states_source_type", table_name="external_source_states")
        op.drop_table("external_source_states")
