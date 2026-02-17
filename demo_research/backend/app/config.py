import os
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)


class Config:
    SQLALCHEMY_DATABASE_URI = os.getenv(
        "DATABASE_URL", f"sqlite:///{(DATA_DIR / 'mvp.db').as_posix()}"
    )
    SQLALCHEMY_TRACK_MODIFICATIONS = False
    JSON_SORT_KEYS = False
    VECTOR_BACKEND = os.getenv("VECTOR_BACKEND", "local")
    VECTOR_DB_URL = os.getenv("VECTOR_DB_URL", "http://localhost:6333")
    QDRANT_URL = os.getenv("QDRANT_URL", os.getenv("VECTOR_DB_URL", "http://localhost:6333"))
    QDRANT_COLLECTION = os.getenv("QDRANT_COLLECTION", "document_chunks")
    OBJECT_STORE_ENDPOINT = os.getenv("OBJECT_STORE_ENDPOINT", "")
    OBJECT_STORE_BUCKET = os.getenv("OBJECT_STORE_BUCKET", "rnd-artifacts")
    OBJECT_STORE_ACCESS_KEY = os.getenv("OBJECT_STORE_ACCESS_KEY", "")
    OBJECT_STORE_SECRET_KEY = os.getenv("OBJECT_STORE_SECRET_KEY", "")
    OBJECT_STORE_REGION = os.getenv("OBJECT_STORE_REGION", "us-east-1")
    OBJECT_STORE_VERIFY_SSL = str(os.getenv("OBJECT_STORE_VERIFY_SSL", "0")).strip().lower() in {
        "1",
        "true",
        "yes",
    }
    MQ_URL = os.getenv("MQ_URL", "")
    REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")
    KPI_TASK_SYSTEM_URL = os.getenv("KPI_TASK_SYSTEM_URL", "")
    KPI_REVIEW_SYSTEM_URL = os.getenv("KPI_REVIEW_SYSTEM_URL", "")
    KPI_PROJECT_SYSTEM_URL = os.getenv("KPI_PROJECT_SYSTEM_URL", "")
    KPI_TASK_SYSTEM_AUTH_TOKEN = os.getenv("KPI_TASK_SYSTEM_AUTH_TOKEN", "")
    KPI_REVIEW_SYSTEM_AUTH_TOKEN = os.getenv("KPI_REVIEW_SYSTEM_AUTH_TOKEN", "")
    KPI_PROJECT_SYSTEM_AUTH_TOKEN = os.getenv("KPI_PROJECT_SYSTEM_AUTH_TOKEN", "")
    KPI_TASK_SYSTEM_SIGN_SECRET = os.getenv("KPI_TASK_SYSTEM_SIGN_SECRET", "")
    KPI_REVIEW_SYSTEM_SIGN_SECRET = os.getenv("KPI_REVIEW_SYSTEM_SIGN_SECRET", "")
    KPI_PROJECT_SYSTEM_SIGN_SECRET = os.getenv("KPI_PROJECT_SYSTEM_SIGN_SECRET", "")
    AUTHZ_ALLOW_LEGACY_ANON = str(os.getenv("AUTHZ_ALLOW_LEGACY_ANON", "0")).strip().lower() in {
        "1",
        "true",
        "yes",
    }
