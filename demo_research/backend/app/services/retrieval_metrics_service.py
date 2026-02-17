from __future__ import annotations

from datetime import datetime, timedelta

from ..extensions import db
from ..models import IngestJob, IngestQualityRecord, RetrievalEvalRecord, ScoreEvalRecord
from .dedupe_eval_service import get_latest_dedupe_summary
from .score_eval_service import aggregate_score_eval
from .time_utils import utc_now_naive


def record_retrieval_eval(
    *,
    query_text: str,
    retrieval_mode: str,
    results: list[dict],
    latency_ms: int,
    expected_source_refs: list[str] | None = None,
) -> None:
    expected = [str(x) for x in (expected_source_refs or []) if str(x).strip()]
    top5_refs = [str(item.get("source_ref")) for item in results[:5] if item.get("source_ref")]
    top5_hit = None
    if expected:
        top5_hit = any(ref in top5_refs for ref in expected)

    if results:
        with_citations = 0
        for item in results:
            if item.get("source_ref") and item.get("evidence_snippet") and item.get("published_at"):
                with_citations += 1
        citation_coverage = round(with_citations / len(results), 3)
    else:
        citation_coverage = 0.0

    db.session.add(
        RetrievalEvalRecord(
            query_text=query_text[:400],
            retrieval_mode=retrieval_mode,
            total_results=len(results),
            top5_hit=top5_hit,
            citation_coverage=citation_coverage,
            latency_ms=max(0, int(latency_ms)),
            expected_source_refs=expected,
            observed_top5_refs=top5_refs,
        )
    )
    db.session.commit()


def _p95(values: list[int]) -> int:
    if not values:
        return 0
    values = sorted(values)
    idx = max(0, int(len(values) * 0.95) - 1)
    return values[idx]


def get_metrics_summary(window_days: int = 30) -> dict:
    now = utc_now_naive()
    lower = now - timedelta(days=max(1, window_days))
    records = RetrievalEvalRecord.query.filter(RetrievalEvalRecord.created_at >= lower).all()
    ingest_jobs = IngestJob.query.filter(IngestJob.started_at >= lower).all()
    ingest_quality = IngestQualityRecord.query.filter(IngestQualityRecord.created_at >= lower).all()
    score_evals = ScoreEvalRecord.query.filter(ScoreEvalRecord.created_at >= lower).all()

    total_queries = len(records)
    evaluated_queries = [r for r in records if r.top5_hit is not None]
    hit_rate = round(
        sum(1 for r in evaluated_queries if r.top5_hit) / len(evaluated_queries),
        3,
    ) if evaluated_queries else None

    citation_coverage_avg = round(
        sum(float(r.citation_coverage) for r in records) / total_queries,
        3,
    ) if records else 0.0

    latency_p95 = _p95([int(r.latency_ms) for r in records])
    ingest_success_rate = round(
        sum(int(job.success_count) for job in ingest_jobs) / max(1, sum(int(job.total_count) for job in ingest_jobs)),
        3,
    ) if ingest_jobs else 0.0
    completeness_rate_avg = round(
        sum(float(item.completeness_rate) for item in ingest_quality) / len(ingest_quality),
        3,
    ) if ingest_quality else None
    dedupe_accuracy_avg = round(
        sum(float(item.dedupe_accuracy) for item in ingest_quality) / len(ingest_quality),
        3,
    ) if ingest_quality else None
    dedupe_eval = get_latest_dedupe_summary(window_days=window_days)

    mode_count = {}
    for r in records:
        mode_count[r.retrieval_mode] = mode_count.get(r.retrieval_mode, 0) + 1

    score_eval_summary = aggregate_score_eval(score_evals)

    return {
        "window_days": window_days,
        "queries_total": total_queries,
        "queries_with_expected_labels": len(evaluated_queries),
        "top5_hit_rate": hit_rate,
        "citation_coverage_avg": citation_coverage_avg,
        "latency_p95_ms": latency_p95,
        "retrieval_mode_distribution": mode_count,
        "ingest_success_rate": ingest_success_rate,
        "ingest_completeness_rate_avg": completeness_rate_avg,
        "ingest_dedupe_accuracy_avg": dedupe_accuracy_avg,
        "dedupe_eval": dedupe_eval,
        "score_eval": score_eval_summary,
    }


def get_acceptance_report(window_days: int = 30) -> dict:
    summary = get_metrics_summary(window_days=window_days)

    checks = [
        {
            "id": "FR2_TOP5_HIT_RATE",
            "target": ">=0.70",
            "actual": summary.get("top5_hit_rate"),
            "status": "pass"
            if summary.get("top5_hit_rate") is not None and float(summary["top5_hit_rate"]) >= 0.70
            else ("na" if summary.get("top5_hit_rate") is None else "fail"),
            "notes": "Needs labeled expected_source_refs in query requests.",
        },
        {
            "id": "FR2_CITATION_COVERAGE",
            "target": "==1.00",
            "actual": summary.get("citation_coverage_avg"),
            "status": "pass"
            if float(summary.get("citation_coverage_avg") or 0.0) >= 1.0
            else "fail",
            "notes": "Measured over query response fields source_ref/evidence_snippet/published_at.",
        },
        {
            "id": "FR1_INGEST_SUCCESS_RATE",
            "target": ">=0.98",
            "actual": summary.get("ingest_success_rate"),
            "status": "pass"
            if float(summary.get("ingest_success_rate") or 0.0) >= 0.98
            else "fail",
            "notes": "From ingest_jobs success_count/total_count.",
        },
        {
            "id": "FR1_COMPLETENESS_RATE",
            "target": ">=0.95",
            "actual": summary.get("ingest_completeness_rate_avg"),
            "status": "pass"
            if summary.get("ingest_completeness_rate_avg") is not None
            and float(summary.get("ingest_completeness_rate_avg")) >= 0.95
            else ("na" if summary.get("ingest_completeness_rate_avg") is None else "fail"),
            "notes": "From ingest_quality_records completeness_rate.",
        },
        {
            "id": "FR1_DEDUPE_ACCURACY",
            "target": ">=0.95",
            "actual": (summary.get("dedupe_eval") or {}).get("accuracy_avg"),
            "status": "pass"
            if (summary.get("dedupe_eval") or {}).get("accuracy_avg") is not None
            and float((summary.get("dedupe_eval") or {}).get("accuracy_avg")) >= 0.95
            else ("na" if (summary.get("dedupe_eval") or {}).get("accuracy_avg") is None else "fail"),
            "notes": "From labeled dedupe evaluation dataset.",
        },
        {
            "id": "NFR1_QUERY_P95_MS",
            "target": "<5000",
            "actual": summary.get("latency_p95_ms"),
            "status": "pass"
            if int(summary.get("latency_p95_ms") or 0) < 5000
            else "fail",
            "notes": "Current value is from online records, not dedicated load test.",
        },
        {
            "id": "FR4_SCORE_ERROR_TOLERANCE",
            "target": "avg_abs_error<=0.1",
            "actual": (summary.get("score_eval") or {}).get("avg_abs_error"),
            "status": "pass"
            if (summary.get("score_eval") or {}).get("avg_abs_error") is not None
            and float((summary.get("score_eval") or {}).get("avg_abs_error")) <= 0.1
            else (
                "na"
                if (summary.get("score_eval") or {}).get("avg_abs_error") is None
                else "fail"
            ),
            "notes": "Requires /score or /score/evaluate requests with expected_total.",
        },
    ]

    pass_count = sum(1 for c in checks if c["status"] == "pass")
    fail_count = sum(1 for c in checks if c["status"] == "fail")
    na_count = sum(1 for c in checks if c["status"] == "na")
    overall = "pass" if fail_count == 0 and na_count == 0 else ("partial" if fail_count == 0 else "fail")

    return {
        "window_days": window_days,
        "overall_status": overall,
        "summary": summary,
        "checks": checks,
        "stats": {
            "pass": pass_count,
            "fail": fail_count,
            "na": na_count,
        },
    }
