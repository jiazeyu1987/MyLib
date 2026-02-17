from __future__ import annotations

from ..extensions import db
from ..models import ScoreEvalRecord


def record_score_eval(
    *,
    expected_total: float,
    actual_total: float,
    tolerance: float = 0.1,
    route_count: int = 0,
    notes: str | None = None,
) -> dict:
    abs_error = abs(float(actual_total) - float(expected_total))
    passed = abs_error <= float(tolerance)

    record = ScoreEvalRecord(
        expected_total=float(expected_total),
        actual_total=float(actual_total),
        abs_error=float(abs_error),
        tolerance=float(tolerance),
        passed=bool(passed),
        route_count=int(route_count),
        notes=(notes or "")[:300],
    )
    db.session.add(record)
    db.session.commit()

    return {
        "expected_total": float(expected_total),
        "actual_total": float(actual_total),
        "abs_error": round(abs_error, 4),
        "tolerance": float(tolerance),
        "passed": bool(passed),
    }


def aggregate_score_eval(window_records: list[ScoreEvalRecord]) -> dict:
    total = len(window_records)
    if total == 0:
        return {
            "evaluations_total": 0,
            "pass_rate": None,
            "avg_abs_error": None,
            "p95_abs_error": None,
        }

    errors = sorted([float(r.abs_error) for r in window_records])
    p95_idx = max(0, int(total * 0.95) - 1)
    pass_rate = sum(1 for r in window_records if r.passed) / total
    avg_abs_error = sum(errors) / total
    return {
        "evaluations_total": total,
        "pass_rate": round(pass_rate, 3),
        "avg_abs_error": round(avg_abs_error, 4),
        "p95_abs_error": round(errors[p95_idx], 4),
    }
