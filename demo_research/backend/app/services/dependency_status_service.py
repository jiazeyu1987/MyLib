from __future__ import annotations

import os

from flask import current_app


def _configured(value: str | None) -> bool:
    return bool((value or "").strip())


def get_dependency_status() -> dict:
    db_url = current_app.config.get("SQLALCHEMY_DATABASE_URI", "")
    return {
        "database": {
            "configured": _configured(db_url),
            "driver": str(db_url).split("://", 1)[0] if db_url else "unknown",
        },
        "vector_store": {
            "backend": current_app.config.get("VECTOR_BACKEND") or "local",
            "configured": _configured(current_app.config.get("VECTOR_DB_URL")),
            "url": current_app.config.get("VECTOR_DB_URL"),
        },
        "object_store": {
            "configured": _configured(current_app.config.get("OBJECT_STORE_ENDPOINT")),
            "endpoint": current_app.config.get("OBJECT_STORE_ENDPOINT") or "local-fallback",
            "bucket": current_app.config.get("OBJECT_STORE_BUCKET"),
            "region": current_app.config.get("OBJECT_STORE_REGION") or "us-east-1",
        },
        "message_queue": {
            "configured": _configured(current_app.config.get("MQ_URL")),
            "url": current_app.config.get("MQ_URL") or "in-memory-fallback",
        },
        "cache": {
            "configured": _configured(current_app.config.get("REDIS_URL")),
            "url": current_app.config.get("REDIS_URL") or "disabled",
        },
        "environment": os.getenv("APP_ENV", "local"),
    }
