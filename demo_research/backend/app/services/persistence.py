from __future__ import annotations

from sqlalchemy.exc import SQLAlchemyError

from ..extensions import db


def commit_with_retry(max_retry: int = 2) -> tuple[bool, str | None, int]:
    from .observability_service import mark_retry_result

    attempts = 0
    while attempts <= max_retry:
        attempts += 1
        try:
            db.session.commit()
            mark_retry_result(attempts=attempts, success=True)
            return True, None, attempts
        except SQLAlchemyError as exc:
            db.session.rollback()
            if attempts > max_retry:
                mark_retry_result(attempts=attempts, success=False)
                return False, str(exc), attempts
    mark_retry_result(attempts=attempts, success=False)
    return False, "unknown commit failure", attempts
