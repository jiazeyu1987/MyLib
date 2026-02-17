from datetime import datetime, timezone

from .extensions import db


def _utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class TimestampMixin:
    created_at = db.Column(db.DateTime, nullable=False, default=_utc_now)
    updated_at = db.Column(
        db.DateTime, nullable=False, default=_utc_now, onupdate=_utc_now
    )


class SourceDocument(TimestampMixin, db.Model):
    __tablename__ = "source_documents"

    id = db.Column(db.Integer, primary_key=True)
    source_id = db.Column(db.String(128), unique=True, nullable=False)
    source_type = db.Column(db.String(32), nullable=False)
    title = db.Column(db.String(300), nullable=False)
    published_at = db.Column(db.DateTime, nullable=True)
    captured_at = db.Column(db.DateTime, nullable=False, default=_utc_now)
    summary = db.Column(db.Text, nullable=True)
    author = db.Column(db.String(128), nullable=True)
    language = db.Column(db.String(16), nullable=True, default="zh")
    confidence = db.Column(db.Float, nullable=False, default=0.8)
    url_or_ref = db.Column(db.Text, nullable=False)


class PatentIntelRecord(TimestampMixin, db.Model):
    __tablename__ = "patent_intel_records"

    id = db.Column(db.Integer, primary_key=True)
    source_document_id = db.Column(
        db.Integer,
        db.ForeignKey("source_documents.id"),
        nullable=False,
        unique=True,
        index=True,
    )
    source_id = db.Column(db.String(128), nullable=False, unique=True, index=True)
    patent_number = db.Column(db.String(64), nullable=True, index=True)
    patent_family_id = db.Column(db.String(64), nullable=True, index=True)
    jurisdiction = db.Column(db.String(16), nullable=True)
    legal_status = db.Column(db.String(32), nullable=False, default="unknown", index=True)
    fto_risk_level = db.Column(db.String(16), nullable=False, default="medium", index=True)
    assignee = db.Column(db.String(128), nullable=True)
    claim_summary = db.Column(db.Text, nullable=True)
    meta_json = db.Column(db.JSON, nullable=False, default=dict)


class PatentLegalEvent(TimestampMixin, db.Model):
    __tablename__ = "patent_legal_events"

    id = db.Column(db.Integer, primary_key=True)
    patent_intel_record_id = db.Column(
        db.Integer,
        db.ForeignKey("patent_intel_records.id"),
        nullable=False,
        index=True,
    )
    source_id = db.Column(db.String(128), nullable=False, index=True)
    event_type = db.Column(db.String(64), nullable=False, index=True)
    event_date = db.Column(db.DateTime, nullable=True, index=True)
    status = db.Column(db.String(32), nullable=True, index=True)
    detail = db.Column(db.Text, nullable=True)
    event_source = db.Column(db.String(64), nullable=False, default="connector_derived")
    meta_json = db.Column(db.JSON, nullable=False, default=dict)


class DocumentChunk(TimestampMixin, db.Model):
    __tablename__ = "document_chunks"

    id = db.Column(db.Integer, primary_key=True)
    source_document_id = db.Column(
        db.Integer, db.ForeignKey("source_documents.id"), nullable=False
    )
    chunk_index = db.Column(db.Integer, nullable=False)
    chunk_text = db.Column(db.Text, nullable=False)
    embedding_id = db.Column(db.String(128), nullable=False)

    __table_args__ = (
        db.UniqueConstraint(
            "source_document_id", "chunk_index", name="uq_document_chunk_idx"
        ),
    )


class IngestJob(db.Model):
    __tablename__ = "ingest_jobs"

    id = db.Column(db.Integer, primary_key=True)
    job_id = db.Column(db.String(64), unique=True, nullable=False)
    source_type = db.Column(db.String(32), nullable=False)
    status = db.Column(db.String(32), nullable=False)
    total_count = db.Column(db.Integer, nullable=False, default=0)
    success_count = db.Column(db.Integer, nullable=False, default=0)
    failed_count = db.Column(db.Integer, nullable=False, default=0)
    error_message = db.Column(db.Text, nullable=True)
    started_at = db.Column(db.DateTime, nullable=False, default=_utc_now)
    finished_at = db.Column(db.DateTime, nullable=True)


class Proposal(TimestampMixin, db.Model):
    __tablename__ = "proposals"

    id = db.Column(db.Integer, primary_key=True)
    proposal_id = db.Column(db.String(64), unique=True, nullable=False)
    objective = db.Column(db.Text, nullable=False, default="")
    constraints = db.Column(db.JSON, nullable=False, default=dict)
    decision = db.Column(db.String(32), nullable=False, default="supplementary_validation")
    total_score = db.Column(db.Float, nullable=True)
    adjusted_total = db.Column(db.Float, nullable=True)
    model_version = db.Column(db.String(32), nullable=True)
    proposal_md = db.Column(db.Text, nullable=True)
    proposal_pdf_ref = db.Column(db.Text, nullable=True)
    created_by = db.Column(db.String(64), nullable=False, default="system")


class RouteCandidate(TimestampMixin, db.Model):
    __tablename__ = "route_candidates"

    id = db.Column(db.Integer, primary_key=True)
    proposal_id = db.Column(db.Integer, db.ForeignKey("proposals.id"), nullable=False)
    route_code = db.Column(db.String(16), nullable=False)
    route_name = db.Column(db.String(128), nullable=False)
    route_desc = db.Column(db.Text, nullable=True)
    key_experiments = db.Column(db.JSON, nullable=False, default=list)
    risks = db.Column(db.JSON, nullable=True, default=list)

    __table_args__ = (
        db.UniqueConstraint("proposal_id", "route_code", name="uq_proposal_route"),
    )


class ScoreResult(TimestampMixin, db.Model):
    __tablename__ = "score_results"

    id = db.Column(db.Integer, primary_key=True)
    proposal_id = db.Column(db.Integer, db.ForeignKey("proposals.id"), nullable=False)
    route_code = db.Column(db.String(16), nullable=False)
    technical_feasibility = db.Column(db.Float, nullable=False)
    manufacturability = db.Column(db.Float, nullable=False)
    cost_feasibility = db.Column(db.Float, nullable=False)
    differentiation = db.Column(db.Float, nullable=False)
    strategic_fit = db.Column(db.Float, nullable=False)
    total_score = db.Column(db.Float, nullable=False)
    adjusted_total = db.Column(db.Float, nullable=True)
    missing_ratio = db.Column(db.Float, nullable=True, default=0.0)
    gate_hits = db.Column(db.JSON, nullable=False, default=list)
    explain_json = db.Column(db.JSON, nullable=False, default=dict)
    model_version = db.Column(db.String(32), nullable=False, default="score-v1.2")


class EvidenceLink(TimestampMixin, db.Model):
    __tablename__ = "evidence_links"

    id = db.Column(db.Integer, primary_key=True)
    proposal_id = db.Column(db.Integer, db.ForeignKey("proposals.id"), nullable=False)
    claim_id = db.Column(db.String(64), nullable=False)
    source_document_id = db.Column(
        db.Integer, db.ForeignKey("source_documents.id"), nullable=False
    )
    snippet = db.Column(db.Text, nullable=False)
    relevance_score = db.Column(db.Float, nullable=False)
    confidence = db.Column(db.Float, nullable=False)


class FeedbackRecord(TimestampMixin, db.Model):
    __tablename__ = "feedback_records"

    id = db.Column(db.Integer, primary_key=True)
    proposal_id = db.Column(db.Integer, db.ForeignKey("proposals.id"), nullable=False)
    review_id = db.Column(db.String(64), nullable=False)
    adopted = db.Column(db.Boolean, nullable=False)
    reason = db.Column(db.Text, nullable=False)
    stage_result = db.Column(db.String(64), nullable=True)
    metric_snapshot = db.Column(db.JSON, nullable=True, default=dict)


class IdempotencyRecord(TimestampMixin, db.Model):
    __tablename__ = "idempotency_records"

    id = db.Column(db.Integer, primary_key=True)
    endpoint = db.Column(db.String(128), nullable=False)
    idem_key = db.Column(db.String(128), nullable=False)
    request_hash = db.Column(db.String(128), nullable=False)
    status_code = db.Column(db.Integer, nullable=False)
    response_json = db.Column(db.JSON, nullable=False, default=dict)

    __table_args__ = (db.UniqueConstraint("endpoint", "idem_key", name="uq_endpoint_idem_key"),)


class IngestFailureQueue(TimestampMixin, db.Model):
    __tablename__ = "ingest_failure_queue"

    id = db.Column(db.Integer, primary_key=True)
    job_id = db.Column(db.String(64), nullable=False)
    source_ref = db.Column(db.String(128), nullable=False)
    payload_json = db.Column(db.JSON, nullable=False, default=dict)
    error_message = db.Column(db.Text, nullable=False)
    retry_count = db.Column(db.Integer, nullable=False, default=0)
    status = db.Column(db.String(32), nullable=False, default="queued")


class ManualReviewQueue(TimestampMixin, db.Model):
    __tablename__ = "manual_review_queue"

    id = db.Column(db.Integer, primary_key=True)
    queue_type = db.Column(db.String(64), nullable=False)
    payload_json = db.Column(db.JSON, nullable=False, default=dict)
    error_message = db.Column(db.Text, nullable=False)
    retry_count = db.Column(db.Integer, nullable=False, default=0)
    status = db.Column(db.String(32), nullable=False, default="queued")


class WeightAdjustmentSuggestion(TimestampMixin, db.Model):
    __tablename__ = "weight_adjustment_suggestions"

    id = db.Column(db.Integer, primary_key=True)
    proposal_id = db.Column(db.Integer, db.ForeignKey("proposals.id"), nullable=False)
    review_id = db.Column(db.String(64), nullable=False)
    model_version = db.Column(db.String(32), nullable=False, default="score-v1.3")
    suggestion_json = db.Column(db.JSON, nullable=False, default=dict)
    reason = db.Column(db.Text, nullable=False)


class ProposalWorkflowEvent(TimestampMixin, db.Model):
    __tablename__ = "proposal_workflow_events"

    id = db.Column(db.Integer, primary_key=True)
    proposal_id = db.Column(db.Integer, db.ForeignKey("proposals.id"), nullable=False)
    event_type = db.Column(db.String(32), nullable=False)  # generated/edited/reviewed/confirmed
    actor = db.Column(db.String(64), nullable=False, default="system")
    notes = db.Column(db.Text, nullable=True)
    content_snapshot = db.Column(db.Text, nullable=True)
    meta_json = db.Column(db.JSON, nullable=False, default=dict)


class RetrievalEvalRecord(TimestampMixin, db.Model):
    __tablename__ = "retrieval_eval_records"

    id = db.Column(db.Integer, primary_key=True)
    query_text = db.Column(db.Text, nullable=False)
    retrieval_mode = db.Column(db.String(32), nullable=False, default="semantic")
    total_results = db.Column(db.Integer, nullable=False, default=0)
    top5_hit = db.Column(db.Boolean, nullable=True)
    citation_coverage = db.Column(db.Float, nullable=False, default=0.0)
    latency_ms = db.Column(db.Integer, nullable=False, default=0)
    expected_source_refs = db.Column(db.JSON, nullable=True, default=list)
    observed_top5_refs = db.Column(db.JSON, nullable=True, default=list)


class ScoreEvalRecord(TimestampMixin, db.Model):
    __tablename__ = "score_eval_records"

    id = db.Column(db.Integer, primary_key=True)
    expected_total = db.Column(db.Float, nullable=False)
    actual_total = db.Column(db.Float, nullable=False)
    abs_error = db.Column(db.Float, nullable=False)
    tolerance = db.Column(db.Float, nullable=False, default=0.1)
    passed = db.Column(db.Boolean, nullable=False, default=False)
    route_count = db.Column(db.Integer, nullable=False, default=0)
    notes = db.Column(db.Text, nullable=True)


class IngestQualityRecord(TimestampMixin, db.Model):
    __tablename__ = "ingest_quality_records"

    id = db.Column(db.Integer, primary_key=True)
    job_id = db.Column(db.String(64), nullable=False)
    total_count = db.Column(db.Integer, nullable=False, default=0)
    success_count = db.Column(db.Integer, nullable=False, default=0)
    duplicate_count = db.Column(db.Integer, nullable=False, default=0)
    failed_count = db.Column(db.Integer, nullable=False, default=0)
    completeness_rate = db.Column(db.Float, nullable=False, default=0.0)
    dedupe_accuracy = db.Column(db.Float, nullable=False, default=0.0)


class AcceptanceReport(TimestampMixin, db.Model):
    __tablename__ = "acceptance_reports"

    id = db.Column(db.Integer, primary_key=True)
    report_id = db.Column(db.String(64), unique=True, nullable=False)
    window_days = db.Column(db.Integer, nullable=False, default=30)
    overall_status = db.Column(db.String(16), nullable=False, default="partial")
    pass_count = db.Column(db.Integer, nullable=False, default=0)
    fail_count = db.Column(db.Integer, nullable=False, default=0)
    na_count = db.Column(db.Integer, nullable=False, default=0)
    report_json = db.Column(db.JSON, nullable=False, default=dict)


class TrendWeeklySnapshot(TimestampMixin, db.Model):
    __tablename__ = "trend_weekly_snapshots"

    id = db.Column(db.Integer, primary_key=True)
    run_id = db.Column(db.String(64), nullable=False, index=True)
    topic = db.Column(db.String(128), nullable=False, default="all", index=True)
    time_window = db.Column(db.String(16), nullable=False, default="12m")
    status = db.Column(db.String(16), nullable=False, default="success")
    fallback_used = db.Column(db.Boolean, nullable=False, default=False)
    fallback_reason = db.Column(db.Text, nullable=True)
    source = db.Column(db.String(32), nullable=False, default="api")
    snapshot_json = db.Column(db.JSON, nullable=False, default=dict)


class KpiMeasurement(TimestampMixin, db.Model):
    __tablename__ = "kpi_measurements"

    id = db.Column(db.Integer, primary_key=True)
    kpi_id = db.Column(db.String(16), nullable=False, index=True)  # K1~K7
    value = db.Column(db.Float, nullable=False)
    sample_size = db.Column(db.Integer, nullable=False, default=0)
    unit = db.Column(db.String(16), nullable=True)
    window_start = db.Column(db.DateTime, nullable=True)
    window_end = db.Column(db.DateTime, nullable=True)
    source = db.Column(db.String(64), nullable=False, default="manual")
    notes = db.Column(db.Text, nullable=True)
    meta_json = db.Column(db.JSON, nullable=False, default=dict)


class KpiSyncState(TimestampMixin, db.Model):
    __tablename__ = "kpi_sync_states"

    id = db.Column(db.Integer, primary_key=True)
    source_name = db.Column(db.String(64), unique=True, nullable=False, index=True)
    last_cursor = db.Column(db.String(256), nullable=True)
    last_synced_at = db.Column(db.DateTime, nullable=True)
    last_status = db.Column(db.String(16), nullable=False, default="never")
    meta_json = db.Column(db.JSON, nullable=False, default=dict)


class BaselineSnapshot(TimestampMixin, db.Model):
    __tablename__ = "baseline_snapshots"

    id = db.Column(db.Integer, primary_key=True)
    snapshot_id = db.Column(db.String(64), unique=True, nullable=False)
    name = db.Column(db.String(128), nullable=False, default="mvp-baseline")
    freeze_date = db.Column(db.DateTime, nullable=False, default=_utc_now)
    window_start = db.Column(db.DateTime, nullable=True)
    window_end = db.Column(db.DateTime, nullable=True)
    metrics_json = db.Column(db.JSON, nullable=False, default=dict)
    formula_json = db.Column(db.JSON, nullable=False, default=dict)
    approved_by = db.Column(db.JSON, nullable=False, default=list)
    status = db.Column(db.String(16), nullable=False, default="draft")  # draft/frozen/reviewed
    checksum = db.Column(db.String(128), nullable=True)


class GoNoGoReport(TimestampMixin, db.Model):
    __tablename__ = "go_no_go_reports"

    id = db.Column(db.Integer, primary_key=True)
    report_id = db.Column(db.String(64), unique=True, nullable=False)
    status = db.Column(db.String(16), nullable=False, default="no-go")
    rule_results = db.Column(db.JSON, nullable=False, default=dict)
    kpi_results = db.Column(db.JSON, nullable=False, default=dict)
    signoff_json = db.Column(db.JSON, nullable=False, default=dict)
    stats_json = db.Column(db.JSON, nullable=False, default=dict)
    report_json = db.Column(db.JSON, nullable=False, default=dict)


class DedupeEvalRecord(TimestampMixin, db.Model):
    __tablename__ = "dedupe_eval_records"

    id = db.Column(db.Integer, primary_key=True)
    run_id = db.Column(db.String(64), nullable=False, index=True)
    dataset_id = db.Column(db.String(64), nullable=True)
    total_pairs = db.Column(db.Integer, nullable=False, default=0)
    tp = db.Column(db.Integer, nullable=False, default=0)
    tn = db.Column(db.Integer, nullable=False, default=0)
    fp = db.Column(db.Integer, nullable=False, default=0)
    fn = db.Column(db.Integer, nullable=False, default=0)
    accuracy = db.Column(db.Float, nullable=False, default=0.0)
    precision = db.Column(db.Float, nullable=False, default=0.0)
    recall = db.Column(db.Float, nullable=False, default=0.0)
    f1 = db.Column(db.Float, nullable=False, default=0.0)
    detail_json = db.Column(db.JSON, nullable=False, default=dict)


class ProposalCostRecord(TimestampMixin, db.Model):
    __tablename__ = "proposal_cost_records"

    id = db.Column(db.Integer, primary_key=True)
    proposal_id = db.Column(db.Integer, db.ForeignKey("proposals.id"), nullable=False)
    proposal_code = db.Column(db.String(64), nullable=False, index=True)
    model_strategy = db.Column(db.String(32), nullable=False, default="standard")
    token_units = db.Column(db.Float, nullable=False, default=0.0)
    retrieval_units = db.Column(db.Float, nullable=False, default=0.0)
    inference_units = db.Column(db.Float, nullable=False, default=0.0)
    token_cost = db.Column(db.Float, nullable=False, default=0.0)
    retrieval_cost = db.Column(db.Float, nullable=False, default=0.0)
    inference_cost = db.Column(db.Float, nullable=False, default=0.0)
    total_cost = db.Column(db.Float, nullable=False, default=0.0)
    currency = db.Column(db.String(8), nullable=False, default="CNY")
    reason = db.Column(db.Text, nullable=True)
    meta_json = db.Column(db.JSON, nullable=False, default=dict)


class AsyncTask(TimestampMixin, db.Model):
    __tablename__ = "async_tasks"

    id = db.Column(db.Integer, primary_key=True)
    task_id = db.Column(db.String(64), unique=True, nullable=False, index=True)
    task_type = db.Column(db.String(64), nullable=False, index=True)
    payload_json = db.Column(db.JSON, nullable=False, default=dict)
    status = db.Column(db.String(32), nullable=False, default="queued")  # queued/running/success/failed
    retry_count = db.Column(db.Integer, nullable=False, default=0)
    max_retries = db.Column(db.Integer, nullable=False, default=2)
    result_json = db.Column(db.JSON, nullable=True, default=dict)
    error_message = db.Column(db.Text, nullable=True)
    picked_at = db.Column(db.DateTime, nullable=True)
    finished_at = db.Column(db.DateTime, nullable=True)


class ExternalSourceState(TimestampMixin, db.Model):
    __tablename__ = "external_source_states"

    id = db.Column(db.Integer, primary_key=True)
    source_type = db.Column(db.String(32), unique=True, nullable=False, index=True)
    last_cursor = db.Column(db.String(256), nullable=True)
    last_published_at = db.Column(db.DateTime, nullable=True)
    last_run_at = db.Column(db.DateTime, nullable=True)
    meta_json = db.Column(db.JSON, nullable=False, default=dict)


class ExternalIngestRun(TimestampMixin, db.Model):
    __tablename__ = "external_ingest_runs"

    id = db.Column(db.Integer, primary_key=True)
    run_id = db.Column(db.String(64), unique=True, nullable=False, index=True)
    trigger_source = db.Column(db.String(32), nullable=False, default="manual")
    status = db.Column(db.String(16), nullable=False, default="success")  # success/partial/failed
    total_sources = db.Column(db.Integer, nullable=False, default=0)
    success_sources = db.Column(db.Integer, nullable=False, default=0)
    failed_sources = db.Column(db.Integer, nullable=False, default=0)
    total_fetched = db.Column(db.Integer, nullable=False, default=0)
    total_ingested = db.Column(db.Integer, nullable=False, default=0)
    total_failed = db.Column(db.Integer, nullable=False, default=0)
    retry_cases = db.Column(db.Integer, nullable=False, default=0)
    retry_successes = db.Column(db.Integer, nullable=False, default=0)
    latency_p95_ms = db.Column(db.Integer, nullable=False, default=0)
    started_at = db.Column(db.DateTime, nullable=False, default=_utc_now)
    finished_at = db.Column(db.DateTime, nullable=True)
    report_json = db.Column(db.JSON, nullable=False, default=dict)
