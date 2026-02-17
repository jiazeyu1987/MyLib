from pathlib import Path

from flask import Blueprint, Response, request

from ..services.api_response import success_response
from ..services.api_response import error_response
from ..services.authz_service import can
from ..services.acceptance_pipeline_service import list_acceptance_reports, run_acceptance_pipeline
from ..services.cost_governance_service import get_cost_summary
from ..services.dedupe_eval_service import evaluate_dedupe_dataset, get_latest_dedupe_summary
from ..services.external_ingest_service import get_external_ingest_summary, list_external_ingest_runs
from ..services.kpi_governance_service import (
    evaluate_go_no_go,
    freeze_baseline_snapshot,
    get_current_kpi_summary,
    get_kpi_source_coverage,
    get_latest_baseline_snapshot,
    import_kpi_measurements,
    list_go_no_go_history,
    record_kpi_measurement,
)
from ..services.kpi_online_sync_service import sync_kpi_online
from ..services.patent_intel_service import get_patent_intel_summary
from ..services.prometheus_exporter_service import render_prometheus_payload
from ..services.observability_service import (
    get_monthly_stability_report,
    get_observability_summary,
    get_performance_summary,
    get_stability_summary,
    load_alerts,
)
from ..services.retrieval_metrics_service import get_acceptance_report, get_metrics_summary

metrics_bp = Blueprint("metrics", __name__)


@metrics_bp.get("/metrics/summary")
def metrics_summary():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    summary = get_metrics_summary(window_days=max(1, min(days, 365)))
    return success_response({"summary": summary})


@metrics_bp.get("/metrics/acceptance")
def metrics_acceptance():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    report = get_acceptance_report(window_days=max(1, min(days, 365)))
    return success_response({"report": report})


@metrics_bp.post("/metrics/acceptance/run")
def metrics_acceptance_run():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    days = int(payload.get("days", 30))
    dataset_file = payload.get("dataset_file")
    dataset_path = Path(dataset_file) if dataset_file else None
    result = run_acceptance_pipeline(
        dataset_path=dataset_path,
        window_days=max(1, min(days, 365)),
        app_version=str(payload.get("app_version") or "dev"),
        environment=str(payload.get("environment") or "local"),
        dataset_snapshot_id=str(payload.get("dataset_snapshot_id") or ""),
        triggered_by=str(payload.get("triggered_by") or "api"),
    )
    return success_response(result)


@metrics_bp.get("/metrics/acceptance/history")
def metrics_acceptance_history():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    limit = int(request.args.get("limit", 20))
    items = list_acceptance_reports(limit=limit)
    return success_response({"items": items, "count": len(items)})


@metrics_bp.get("/metrics/nfr/performance")
def metrics_nfr_performance():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    real_only = str(request.args.get("real_only", "0")).strip().lower() in {"1", "true", "yes"}
    summary = get_performance_summary(window_days=max(1, min(days, 365)), include_synthetic=not real_only)
    return success_response({"summary": summary})


@metrics_bp.get("/metrics/nfr/stability")
def metrics_nfr_stability():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    real_only = str(request.args.get("real_only", "0")).strip().lower() in {"1", "true", "yes"}
    summary = get_stability_summary(window_days=max(1, min(days, 365)), include_synthetic=not real_only)
    return success_response({"summary": summary})


@metrics_bp.get("/metrics/nfr/stability/monthly")
def metrics_nfr_stability_monthly():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    threshold = int(request.args.get("consecutive_failure_threshold", 3))
    real_only = str(request.args.get("real_only", "0")).strip().lower() in {"1", "true", "yes"}
    report = get_monthly_stability_report(
        window_days=max(1, min(days, 365)),
        consecutive_failure_threshold=max(2, min(threshold, 20)),
        include_synthetic=not real_only,
    )
    return success_response({"report": report})


@metrics_bp.get("/metrics/cost/summary")
def metrics_cost_summary():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    summary = get_cost_summary(window_days=max(1, min(days, 365)))
    return success_response({"summary": summary})


@metrics_bp.get("/metrics/cost/alerts")
def metrics_cost_alerts():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    limit = int(request.args.get("limit", 20))
    items = load_alerts(window_days=max(1, min(days, 365)), category="cost", limit=limit)
    return success_response({"items": items, "count": len(items)})


@metrics_bp.get("/metrics/observability/summary")
def metrics_observability_summary():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    summary = get_observability_summary(window_days=max(1, min(days, 365)))
    return success_response({"summary": summary})


@metrics_bp.get("/metrics/observability/alerts")
def metrics_observability_alerts():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    limit = int(request.args.get("limit", 20))
    items = load_alerts(window_days=max(1, min(days, 365)), category="observability", limit=limit)
    return success_response({"items": items, "count": len(items)})


@metrics_bp.post("/metrics/dedupe/evaluate")
def metrics_dedupe_evaluate():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    dataset_file = payload.get("dataset_file")
    dataset_path = Path(dataset_file) if dataset_file else None
    result = evaluate_dedupe_dataset(dataset_path=dataset_path)
    return success_response(result)


@metrics_bp.get("/metrics/dedupe/summary")
def metrics_dedupe_summary():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    summary = get_latest_dedupe_summary(window_days=max(1, min(days, 365)))
    return success_response({"summary": summary})


@metrics_bp.post("/metrics/kpi/measurements")
def metrics_kpi_measurement():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    row = record_kpi_measurement(payload)
    return success_response({"item": row})


@metrics_bp.post("/metrics/kpi/import")
def metrics_kpi_import():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    result = import_kpi_measurements(payload)
    return success_response(result)


@metrics_bp.get("/metrics/kpi/summary")
def metrics_kpi_summary():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 90))
    summary = get_current_kpi_summary(window_days=max(1, min(days, 3650)))
    return success_response(summary)


@metrics_bp.get("/metrics/kpi/source-coverage")
def metrics_kpi_source_coverage():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 90))
    summary = get_kpi_source_coverage(window_days=max(1, min(days, 3650)))
    return success_response({"summary": summary})


@metrics_bp.post("/metrics/kpi/sync")
def metrics_kpi_sync():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    sources = payload.get("sources")
    timeout_sec = float(payload.get("timeout_sec", 10))
    strict = bool(payload.get("strict", False))
    if isinstance(sources, str):
        sources = [part.strip() for part in sources.split(",") if part.strip()]
    if not isinstance(sources, list):
        sources = None
    report = sync_kpi_online(
        sources=sources,
        timeout_sec=max(1.0, min(timeout_sec, 60.0)),
        strict=strict,
    )
    return success_response({"report": report})


@metrics_bp.post("/metrics/kpi/baseline/freeze")
def metrics_kpi_baseline_freeze():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    snapshot = freeze_baseline_snapshot(payload)
    return success_response({"baseline": snapshot})


@metrics_bp.get("/metrics/kpi/baseline/latest")
def metrics_kpi_baseline_latest():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    snapshot = get_latest_baseline_snapshot()
    return success_response({"baseline": snapshot})


@metrics_bp.post("/metrics/go-no-go/evaluate")
def metrics_go_no_go_evaluate():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload = request.get_json(silent=True) or {}
    result = evaluate_go_no_go(payload)
    return success_response(result)


@metrics_bp.get("/metrics/go-no-go/history")
def metrics_go_no_go_history():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    limit = int(request.args.get("limit", 20))
    items = list_go_no_go_history(limit=limit)
    return success_response({"items": items, "count": len(items)})


@metrics_bp.get("/metrics/prometheus")
def metrics_prometheus():
    if not can("ops_manage"):
        return error_response("E0001", "permission denied: ops_manage required")
    payload, content_type = render_prometheus_payload()
    return Response(payload, content_type=content_type, status=200)


@metrics_bp.get("/metrics/external/ingest/summary")
def metrics_external_ingest_summary():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 30))
    summary = get_external_ingest_summary(window_days=max(1, min(days, 365)))
    return success_response({"summary": summary})


@metrics_bp.get("/metrics/external/ingest/runs")
def metrics_external_ingest_runs():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    limit = int(request.args.get("limit", 20))
    items = list_external_ingest_runs(limit=limit)
    return success_response({"items": items, "count": len(items)})


@metrics_bp.get("/metrics/external/patent/summary")
def metrics_external_patent_summary():
    if not can("metrics_view"):
        return error_response("E0001", "permission denied: metrics_view required")
    days = int(request.args.get("days", 180))
    summary = get_patent_intel_summary(window_days=max(1, min(days, 3650)))
    return success_response({"summary": summary})
