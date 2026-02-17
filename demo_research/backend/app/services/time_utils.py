from __future__ import annotations

from datetime import datetime, timezone


def utc_now_naive() -> datetime:
    # Keep naive UTC for DB fields that are stored without timezone.
    return datetime.now(timezone.utc).replace(tzinfo=None)


def utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
