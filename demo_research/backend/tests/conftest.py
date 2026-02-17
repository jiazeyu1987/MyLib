import os
import sys
from pathlib import Path
from urllib.parse import quote_plus
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, text

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))


@pytest.fixture()
def app(tmp_path: Path):
    db_file = tmp_path / "test_mvp.db"
    base_test_db_url = str(os.getenv("TEST_DATABASE_URL") or "").strip()
    schema_name = ""
    effective_db_url = f"sqlite:///{db_file.as_posix()}"
    schema_engine = None
    if base_test_db_url:
        schema_name = f"pytest_{uuid4().hex[:10]}"
        schema_engine = create_engine(base_test_db_url)
        with schema_engine.begin() as conn:
            conn.execute(text(f"CREATE SCHEMA IF NOT EXISTS {schema_name}"))
        search_path_opt = quote_plus(f"-csearch_path={schema_name}")
        separator = "&" if "?" in base_test_db_url else "?"
        effective_db_url = f"{base_test_db_url}{separator}options={search_path_opt}"

    old_db_url = os.getenv("DATABASE_URL")
    old_auth_anon = os.getenv("AUTHZ_ALLOW_LEGACY_ANON")
    os.environ["DATABASE_URL"] = effective_db_url
    os.environ["AUTHZ_ALLOW_LEGACY_ANON"] = "1"

    from app import create_app

    application = create_app()
    application.config.update(TESTING=True)
    yield application

    if old_db_url is None:
        os.environ.pop("DATABASE_URL", None)
    else:
        os.environ["DATABASE_URL"] = old_db_url
    if old_auth_anon is None:
        os.environ.pop("AUTHZ_ALLOW_LEGACY_ANON", None)
    else:
        os.environ["AUTHZ_ALLOW_LEGACY_ANON"] = old_auth_anon
    if schema_engine is not None and schema_name:
        with schema_engine.begin() as conn:
            conn.execute(text(f"DROP SCHEMA IF EXISTS {schema_name} CASCADE"))
        schema_engine.dispose()


@pytest.fixture()
def client(app):
    return app.test_client()
