from __future__ import annotations

from sqlalchemy import inspect, text

from ..extensions import db


def apply_runtime_sqlite_compat_migrations() -> None:
    """Best-effort compatibility patch for legacy sqlite files.

    create_all() cannot add newly introduced columns on existing tables.
    For local MVP sqlite deployments, add missing columns in-place so scripts
    and tests can run against pre-existing databases without manual migration.
    """

    engine = db.engine
    if engine.dialect.name != "sqlite":
        return

    table_names = set(inspect(engine).get_table_names())
    if not table_names:
        return

    patch_plan: list[tuple[str, str, str]] = [
        ("source_documents", "author", "ALTER TABLE source_documents ADD COLUMN author VARCHAR(128)"),
        (
            "patent_intel_records",
            "patent_family_id",
            "ALTER TABLE patent_intel_records ADD COLUMN patent_family_id VARCHAR(64)",
        ),
    ]

    with engine.begin() as conn:
        for table_name, column_name, ddl in patch_plan:
            if table_name not in table_names:
                continue
            existing_columns = {row[1] for row in conn.execute(text(f"PRAGMA table_info({table_name})")).fetchall()}
            if column_name not in existing_columns:
                conn.execute(text(ddl))

        # Backfill index for newly introduced patent family id if table exists.
        if "patent_intel_records" in table_names:
            conn.execute(
                text(
                    "CREATE INDEX IF NOT EXISTS ix_patent_intel_records_patent_family_id "
                    "ON patent_intel_records (patent_family_id)"
                )
            )
