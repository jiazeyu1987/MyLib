from __future__ import annotations

import hashlib
import json
from pathlib import Path
from uuid import uuid4

from flask import current_app

from ..extensions import db
from ..models import AcceptanceReport
from .dedupe_eval_service import evaluate_dedupe_dataset
from .kpi_governance_service import record_kpi_measurement
from .query_service import query_documents
from .retrieval_metrics_service import record_retrieval_eval
from .score_eval_service import record_score_eval
from .scoring_service import score_routes
from .time_utils import utc_iso


DEFAULT_DATASET_PATH = (
    Path(__file__).resolve().parents[3] / "doc" / "spec" / "assets" / "acceptance_dataset.json"
)


def _p95(values: list[int]) -> int:
    if not values:
        return 0
    sorted_values = sorted(values)
    idx = max(0, int(len(sorted_values) * 0.95) - 1)
    return int(sorted_values[idx])


def _safe_ratio(num: float, den: float) -> float:
    if den <= 0:
        return 0.0
    return round(num / den, 4)


def _aggregate_score_eval(items: list[dict]) -> dict:
    if not items:
        return {
            "evaluations_total": 0,
            "pass_rate": None,
            "avg_abs_error": None,
            "p95_abs_error": None,
        }
    errors = sorted([float(item.get("abs_error") or 0.0) for item in items])
    total = len(errors)
    pass_count = sum(1 for item in items if bool(item.get("passed")))
    return {
        "evaluations_total": total,
        "pass_rate": round(pass_count / max(1, total), 3),
        "avg_abs_error": round(sum(errors) / total, 4),
        "p95_abs_error": round(errors[max(0, int(total * 0.95) - 1)], 4),
    }


def _build_acceptance_report(
    *,
    window_days: int,
    query_records: list[dict],
    ingest_records: list[dict],
    dedupe_eval: dict,
    score_eval_items: list[dict],
) -> dict:
    labelled_query = [item for item in query_records if item.get("top5_hit") is not None]
    top5_hit_rate = (
        round(sum(1 for item in labelled_query if item.get("top5_hit")) / len(labelled_query), 4)
        if labelled_query
        else None
    )
    citation_coverage_avg = (
        round(sum(float(item.get("citation_coverage") or 0.0) for item in query_records) / len(query_records), 4)
        if query_records
        else 0.0
    )
    citation_sample_count = sum(int(item.get("result_count") or 0) for item in query_records)
    latency_p95 = _p95([int(item.get("latency_ms") or 0) for item in query_records])

    ingest_total = sum(int(item.get("total_count") or 0) for item in ingest_records)
    ingest_success = sum(int(item.get("success_count") or 0) for item in ingest_records)
    ingest_success_rate = _safe_ratio(ingest_success, ingest_total) if ingest_total else None
    ingest_completeness_rate_avg = (
        round(sum(float(item.get("completeness_rate") or 0.0) for item in ingest_records) / len(ingest_records), 4)
        if ingest_records
        else None
    )

    score_eval = _aggregate_score_eval(score_eval_items)

    mode_count: dict[str, int] = {}
    for item in query_records:
        mode = str(item.get("retrieval_mode") or "unknown")
        mode_count[mode] = mode_count.get(mode, 0) + 1

    dedupe_metrics = dedupe_eval.get("metrics") or {}
    dedupe_accuracy = dedupe_metrics.get("accuracy")
    dedupe_summary = {
        "window_days": window_days,
        "runs": 1 if dedupe_eval.get("run_id") else 0,
        "accuracy_avg": dedupe_accuracy,
        "precision_avg": dedupe_metrics.get("precision"),
        "recall_avg": dedupe_metrics.get("recall"),
        "f1_avg": dedupe_metrics.get("f1"),
        "latest_run": {
            "run_id": dedupe_eval.get("run_id"),
            "dataset_id": dedupe_eval.get("dataset_id"),
            "created_at": utc_iso(),
            "accuracy": dedupe_metrics.get("accuracy"),
            "precision": dedupe_metrics.get("precision"),
            "recall": dedupe_metrics.get("recall"),
            "f1": dedupe_metrics.get("f1"),
            "total_pairs": dedupe_eval.get("total_pairs"),
        }
        if dedupe_eval.get("run_id")
        else None,
    }

    summary = {
        "window_days": window_days,
        "queries_total": len(query_records),
        "queries_with_expected_labels": len(labelled_query),
        "top5_hit_rate": top5_hit_rate,
        "citation_coverage_avg": citation_coverage_avg,
        "citation_sample_count": citation_sample_count,
        "latency_p95_ms": latency_p95,
        "retrieval_mode_distribution": mode_count,
        "ingest_success_rate": ingest_success_rate,
        "ingest_completeness_rate_avg": ingest_completeness_rate_avg,
        "ingest_dedupe_accuracy_avg": dedupe_accuracy,
        "dedupe_eval": dedupe_summary,
        "score_eval": score_eval,
    }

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
            if summary.get("ingest_success_rate") is not None and float(summary.get("ingest_success_rate") or 0.0) >= 0.98
            else ("na" if summary.get("ingest_success_rate") is None else "fail"),
            "notes": "From acceptance ingest cases in this run.",
        },
        {
            "id": "FR1_COMPLETENESS_RATE",
            "target": ">=0.95",
            "actual": summary.get("ingest_completeness_rate_avg"),
            "status": "pass"
            if summary.get("ingest_completeness_rate_avg") is not None
            and float(summary.get("ingest_completeness_rate_avg")) >= 0.95
            else ("na" if summary.get("ingest_completeness_rate_avg") is None else "fail"),
            "notes": "From acceptance ingest quality metrics in this run.",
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
            "notes": "Current value is from acceptance run cases.",
        },
        {
            "id": "FR4_SCORE_ERROR_TOLERANCE",
            "target": "avg_abs_error<=0.1",
            "actual": (summary.get("score_eval") or {}).get("avg_abs_error"),
            "status": "pass"
            if (summary.get("score_eval") or {}).get("avg_abs_error") is not None
            and float((summary.get("score_eval") or {}).get("avg_abs_error")) <= 0.1
            else ("na" if (summary.get("score_eval") or {}).get("avg_abs_error") is None else "fail"),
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


def _load_dataset(dataset_path: Path | None) -> dict:
    path = dataset_path or DEFAULT_DATASET_PATH
    if not path.exists():
        return {
            "ingest_cases": [],
            "query_cases": [],
            "score_cases": [],
            "kpi_measurements": [],
        }
    data = json.loads(path.read_text(encoding="utf-8"))
    return {
        "ingest_cases": list(data.get("ingest_cases") or []),
        "query_cases": list(data.get("query_cases") or []),
        "score_cases": list(data.get("score_cases") or []),
        "kpi_measurements": list(data.get("kpi_measurements") or []),
    }


def _dataset_checksum(path: Path | None) -> str:
    target = path or DEFAULT_DATASET_PATH
    if not target.exists():
        return ""
    digest = hashlib.sha256()
    digest.update(target.read_bytes())
    return digest.hexdigest()


def _write_report_file(report_id: str, payload: dict) -> str:
    report_dir = Path(__file__).resolve().parents[2] / "data" / "reports"
    report_dir.mkdir(parents=True, exist_ok=True)
    file_path = report_dir / f"{report_id}.json"
    file_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(file_path)


def run_acceptance_pipeline(
    *,
    dataset_path: Path | None = None,
    window_days: int = 30,
    app_version: str = "dev",
    environment: str = "local",
    dataset_snapshot_id: str = "",
    triggered_by: str = "manual",
) -> dict:
    dataset = _load_dataset(dataset_path)
    run_token = uuid4().hex[:12]
    executed = {
        "ingest_cases": 0,
        "query_cases": 0,
        "score_cases": 0,
        "kpi_measurements": 0,
    }
    used_dataset = dataset_path or DEFAULT_DATASET_PATH
    dataset_meta = {
        "dataset_path": str(used_dataset),
        "dataset_checksum": _dataset_checksum(dataset_path),
        "dataset_snapshot_id": dataset_snapshot_id or "",
        "ingest_case_count": len(dataset["ingest_cases"]),
        "query_case_count": len(dataset["query_cases"]),
        "score_case_count": len(dataset["score_cases"]),
        "kpi_measurement_count": len(dataset["kpi_measurements"]),
    }

    ingest_records: list[dict] = []
    with current_app.test_client() as client:
        for idx, case in enumerate(dataset["ingest_cases"]):
            source_type = str(case.get("source_type") or "paper")
            docs = []
            for d_idx, raw_doc in enumerate(list(case.get("documents") or [])):
                doc = dict(raw_doc or {})
                doc["source_type"] = source_type
                doc["source_format"] = str(doc.get("source_format") or "text")
                doc["source_id"] = str(doc.get("source_id") or f"ACC-{run_token}-{idx}-{d_idx}").upper()
                title = str(doc.get("title") or f"acceptance-ingest-{idx}-{d_idx}")
                doc["title"] = f"{title}-{run_token}-{idx}-{d_idx}"[:300]
                doc["summary"] = str(
                    doc.get("summary")
                    or f"acceptance ingest case {idx}-{d_idx} thermal/process/cost evidence"
                )
                doc["content"] = str(doc.get("content") or doc["summary"])
                doc["url_or_ref"] = str(doc.get("url_or_ref") or f"acceptance://{run_token}/{idx}/{d_idx}")
                docs.append(doc)
            if not docs:
                continue
            resp = client.post(
                "/api/v1/ingest/jobs",
                json={"source_type": source_type, "documents": docs},
                headers={"Idempotency-Key": f"acceptance-ingest-{run_token}-{idx}"},
            )
            payload = resp.get_json(silent=True) or {}
            ingest_records.append(
                {
                    "status_code": int(resp.status_code),
                    "total_count": int(payload.get("total_count") or len(docs)),
                    "success_count": int(payload.get("success_count") or 0),
                    "failed_count": int(payload.get("failed_count") or len(docs)),
                    "completeness_rate": float(payload.get("completeness_rate") or 0.0),
                    "dedupe_accuracy": float(payload.get("dedupe_accuracy") or 0.0),
                }
            )
            executed["ingest_cases"] += 1

    query_records: list[dict] = []
    for case in dataset["query_cases"]:
        query_text = str(case.get("query_text") or "").strip()
        if not query_text:
            continue
        expected_source_refs = [str(x) for x in (case.get("expected_source_refs") or []) if str(x).strip()]
        query_filters = case.get("filters")
        if not isinstance(query_filters, dict):
            query_filters = {}
        result = query_documents(
            query_text=query_text,
            source_types=case.get("source_types"),
            time_window=case.get("time_window"),
            filters=query_filters,
            top_k=int(case.get("top_k", 20)),
            page=1,
            page_size=int(case.get("page_size", 5)),
        )
        record_retrieval_eval(
            query_text=query_text,
            retrieval_mode=result.get("retrieval_mode", "semantic"),
            results=result.get("results", []),
            latency_ms=int(result.get("latency_ms") or 0),
            expected_source_refs=expected_source_refs,
        )
        top5_refs = [
            str(item.get("source_ref"))
            for item in list(result.get("results") or [])[:5]
            if item.get("source_ref")
        ]
        top5_hit = None
        if expected_source_refs:
            top5_hit = any(ref in top5_refs for ref in expected_source_refs)
        result_rows = list(result.get("results") or [])
        citation_coverage = 0.0
        if result_rows:
            cited = 0
            for row in result_rows:
                if row.get("source_ref") and row.get("evidence_snippet") and row.get("published_at"):
                    cited += 1
            citation_coverage = round(cited / len(result_rows), 4)
        query_records.append(
            {
                "retrieval_mode": result.get("retrieval_mode", "semantic"),
                "latency_ms": int(result.get("latency_ms") or 0),
                "top5_hit": top5_hit,
                "citation_coverage": citation_coverage,
                "result_count": len(result_rows),
            }
        )
        executed["query_cases"] += 1

    score_eval_items: list[dict] = []
    for case in dataset["score_cases"]:
        route_candidates = case.get("route_candidates") or []
        if not route_candidates:
            continue
        result = score_routes(
            route_candidates=route_candidates,
            constraints=case.get("constraints") or {},
            evidence_bundle=case.get("evidence_bundle") or [],
        )
        expected_total = case.get("expected_total")
        if expected_total is None:
            continue
        eval_payload = record_score_eval(
            expected_total=float(expected_total),
            actual_total=float(result.get("total_score", 0)),
            tolerance=float(case.get("tolerance", 0.1)),
            route_count=len(result.get("route_scores", [])),
            notes=str(case.get("notes") or ""),
        )
        score_eval_items.append(eval_payload)
        executed["score_cases"] += 1

    for case in dataset["kpi_measurements"]:
        payload = dict(case or {})
        payload["meta_json"] = {
            **(payload.get("meta_json") or {}),
            "from_acceptance_report": True,
            "dataset_snapshot_id": dataset_snapshot_id or "",
            "run_token": run_token,
        }
        base_notes = str(payload.get("notes") or "")
        payload["notes"] = (base_notes + f" | acceptance_run={run_token}")[:500]
        try:
            record_kpi_measurement(payload)
            executed["kpi_measurements"] += 1
        except Exception:
            # KPI measurement ingestion is part of acceptance evidence.
            # Invalid rows are skipped but counted in dataset metadata for audit.
            pass

    # Keep FR-1 dedupe accuracy based on a labeled dataset in each acceptance run.
    dedupe_eval = evaluate_dedupe_dataset()

    report = _build_acceptance_report(
        window_days=window_days,
        query_records=query_records,
        ingest_records=ingest_records,
        dedupe_eval=dedupe_eval,
        score_eval_items=score_eval_items,
    )
    report_id = f"acc-{uuid4().hex[:10]}"
    payload = {
        "generated_at": utc_iso(),
        "report_id": report_id,
        "run_context": {
            "app_version": app_version,
            "environment": environment,
            "triggered_by": triggered_by,
            "window_days": window_days,
        },
        "dataset": dataset_meta,
        "executed_cases": executed,
        "dedupe_eval": dedupe_eval,
        "report": report,
    }
    report_file = _write_report_file(report_id, payload)

    db.session.add(
        AcceptanceReport(
            report_id=report_id,
            window_days=window_days,
            overall_status=str(report.get("overall_status", "partial")),
            pass_count=int(report.get("stats", {}).get("pass", 0)),
            fail_count=int(report.get("stats", {}).get("fail", 0)),
            na_count=int(report.get("stats", {}).get("na", 0)),
            report_json=payload,
        )
    )
    db.session.commit()

    return {
        "report_id": report_id,
        "report_file": report_file,
        "run_context": payload["run_context"],
        "dataset": dataset_meta,
        "executed_cases": executed,
        "report": report,
    }


def list_acceptance_reports(limit: int = 20) -> list[dict]:
    items = (
        AcceptanceReport.query.order_by(AcceptanceReport.created_at.desc())
        .limit(max(1, min(limit, 200)))
        .all()
    )
    records = []
    for item in items:
        payload = item.report_json or {}
        records.append(
            {
                "report_id": item.report_id,
                "created_at": item.created_at.isoformat() + "Z" if item.created_at else None,
                "overall_status": item.overall_status,
                "stats": {
                    "pass": item.pass_count,
                    "fail": item.fail_count,
                    "na": item.na_count,
                },
                "run_context": payload.get("run_context", {}),
                "dataset": payload.get("dataset", {}),
                "report_file": (
                    str(Path(__file__).resolve().parents[2] / "data" / "reports" / f"{item.report_id}.json")
                ),
            }
        )
    return records
