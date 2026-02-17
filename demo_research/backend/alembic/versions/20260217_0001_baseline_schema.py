"""baseline schema

Revision ID: 20260217_0001
Revises:
Create Date: 2026-02-17 00:00:01
"""

from __future__ import annotations

from alembic import op

from app.models import db

# revision identifiers, used by Alembic.
revision = "20260217_0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    for table in db.metadata.sorted_tables:
        table.create(bind=bind, checkfirst=True)


def downgrade() -> None:
    bind = op.get_bind()
    for table in reversed(db.metadata.sorted_tables):
        table.drop(bind=bind, checkfirst=True)
