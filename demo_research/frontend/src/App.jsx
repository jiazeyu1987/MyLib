import { useEffect, useMemo, useState } from "react";
import { callApi, getApiBase, setCurrentRole } from "./api";

const ROLE_OPTIONS = [
  { id: "rnd_manager", label: "研发经理" },
  { id: "process_lead", label: "工艺负责人" },
  { id: "committee", label: "立项委员" },
  { id: "intel_analyst", label: "情报分析师" },
  { id: "product_owner", label: "产品负责人" }
];

const VIEW_OPTIONS = [
  { id: "console", label: "研发控制台" },
  { id: "workflow", label: "评审工作流" },
  { id: "board", label: "项目看板" },
  { id: "weekly", label: "周报专题" },
  { id: "ops", label: "运维观测" }
];

const ROLE_PERMISSIONS = {
  rnd_manager: {
    views: ["console", "workflow", "board", "weekly"],
    actions: ["ingest", "query", "evidence", "score", "proposal_manage", "feedback"]
  },
  process_lead: {
    views: ["console", "workflow", "board"],
    actions: ["query", "evidence", "score", "proposal_manage"]
  },
  committee: {
    views: ["workflow", "board"],
    actions: ["proposal_manage", "feedback"]
  },
  intel_analyst: {
    views: ["console", "weekly", "board"],
    actions: ["ingest", "query", "weekly"]
  },
  product_owner: {
    views: ["workflow", "board", "weekly", "ops"],
    actions: ["proposal_manage", "feedback", "weight_manage", "weekly", "ops"]
  }
};

function parseRoutes(input) {
  return input
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((name, idx) => ({
      route_code: `R${idx + 1}`,
      route_name: name
    }));
}

function pretty(value) {
  return JSON.stringify(value, null, 2);
}

function statusText(status, degradeLevel) {
  if (degradeLevel && degradeLevel !== "none") {
    return `${status} (cost-degrade:${degradeLevel})`;
  }
  return status;
}

export default function App() {
  const [activeRole, setActiveRole] = useState("rnd_manager");
  const [activeView, setActiveView] = useState("console");
  const [status, setStatus] = useState({ type: "idle", message: "Ready" });

  const [ingestTitle, setIngestTitle] = useState("Thermal report from OCR");
  const [ingestFormat, setIngestFormat] = useState("ocr");
  const [ingestContent, setIngestContent] = useState("OCR extracted content with process and cost notes.");
  const [ingestResult, setIngestResult] = useState(null);
  const [ingestFile, setIngestFile] = useState(null);

  const [queryText, setQueryText] = useState("high thermal conductivity composite");
  const [queryResults, setQueryResults] = useState([]);
  const [queryPage, setQueryPage] = useState(1);
  const [queryNextCursor, setQueryNextCursor] = useState("");
  const [queryRetrievalMode, setQueryRetrievalMode] = useState("");
  const [queryConflictViews, setQueryConflictViews] = useState([]);
  const [queryDegradeLevel, setQueryDegradeLevel] = useState("none");

  const [evidenceClaim, setEvidenceClaim] = useState("Route B is easier to manufacture on existing line");
  const [evidence, setEvidence] = useState([]);
  const [evidenceCoverage, setEvidenceCoverage] = useState(0);

  const [objective, setObjective] = useState("Thermal performance +20% with manufacturable process");
  const [scoreRoutesInput, setScoreRoutesInput] = useState("Route A,Route B,Route C");
  const [scoreTargetCost, setScoreTargetCost] = useState("1.10");
  const [scoreResult, setScoreResult] = useState(null);
  const [scoreConfig, setScoreConfig] = useState(null);

  const [proposalId, setProposalId] = useState(`P-${Date.now()}`);
  const [proposalMarkdown, setProposalMarkdown] = useState("");
  const [proposalEditedMd, setProposalEditedMd] = useState("");
  const [proposalReviewApproved, setProposalReviewApproved] = useState(false);
  const [proposalReviewer, setProposalReviewer] = useState("reviewer_A");

  const [trendTopic, setTrendTopic] = useState("thermal");
  const [trendData, setTrendData] = useState([]);
  const [weeklySummary, setWeeklySummary] = useState(null);
  const [weeklyTopics, setWeeklyTopics] = useState("thermal,battery,packaging");
  const [weeklyRunResult, setWeeklyRunResult] = useState(null);
  const [weeklySnapshots, setWeeklySnapshots] = useState([]);

  const [feedbackReviewId, setFeedbackReviewId] = useState(`R-${Date.now()}`);
  const [feedbackReason, setFeedbackReason] = useState("Need one more process validation cycle before final approval.");
  const [feedbackAdopted, setFeedbackAdopted] = useState(false);
  const [weightSuggestion, setWeightSuggestion] = useState(null);
  const [weightProposal, setWeightProposal] = useState(null);
  const [weightHistory, setWeightHistory] = useState([]);

  const [metricsSummary, setMetricsSummary] = useState(null);
  const [acceptanceReport, setAcceptanceReport] = useState(null);
  const [nfrPerformance, setNfrPerformance] = useState(null);
  const [nfrStability, setNfrStability] = useState(null);
  const [costSummary, setCostSummary] = useState(null);
  const [costAlerts, setCostAlerts] = useState([]);
  const [obsSummary, setObsSummary] = useState(null);
  const [obsAlerts, setObsAlerts] = useState([]);
  const rolePermission = ROLE_PERMISSIONS[activeRole] || ROLE_PERMISSIONS.rnd_manager;
  const visibleViews = VIEW_OPTIONS.filter((view) => rolePermission.views.includes(view.id));
  const can = (action) => rolePermission.actions.includes(action);

  useEffect(() => {
    if (!rolePermission.views.includes(activeView)) {
      setActiveView(rolePermission.views[0]);
    }
  }, [activeRole, activeView, rolePermission.views]);

  useEffect(() => {
    setCurrentRole(activeRole);
  }, [activeRole]);

  const evidenceBundle = useMemo(
    () =>
      evidence.map((item) => ({
        source_id: item.source_id,
        snippet: item.snippet,
        confidence: item.confidence
      })),
    [evidence]
  );

  const boardSummary = useMemo(
    () => ({
      role: ROLE_OPTIONS.find((x) => x.id === activeRole)?.label || "未知角色",
      bestRoute: scoreResult?.best_route || "N/A",
      decision: scoreResult?.decision || "N/A",
      acceptance: acceptanceReport?.overall_status || "N/A",
      queryP95: nfrPerformance?.query_p95_ms ?? "N/A",
      availability: nfrStability?.availability_rate ?? "N/A",
      costDailyRatio: costSummary?.daily_budget_usage_ratio ?? "N/A",
      degradeLevel: costSummary?.degrade_level || "none"
    }),
    [activeRole, scoreResult, acceptanceReport, nfrPerformance, nfrStability, costSummary]
  );

  async function runIngest() {
    try {
      setStatus({ type: "loading", message: "Ingesting document..." });
      const data = await callApi("/ingest/jobs", {
        source_type: "external_intel",
        documents: [
          {
            source_format: ingestFormat,
            title: ingestTitle,
            content: ingestContent,
            ocr_text: ingestFormat === "ocr" ? ingestContent : undefined,
            html: ingestFormat === "web" ? ingestContent : undefined,
            url_or_ref: "manual://console"
          }
        ]
      });
      setIngestResult(data);
      setStatus({ type: "success", message: `Ingest done (${data.success_count} success)` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function runIngestFile() {
    if (!ingestFile) {
      setStatus({ type: "error", message: "Please choose a file first" });
      return;
    }
    try {
      setStatus({ type: "loading", message: "Uploading file..." });
      const formData = new FormData();
      formData.append("source_type", "external_intel");
      formData.append("source_format", ingestFormat);
      formData.append("title", ingestTitle);
      formData.append("files", ingestFile);
      const data = await callApi("/ingest/files", null, { formData });
      setIngestResult(data);
      setStatus({ type: "success", message: `File ingest done (${data.success_count} success)` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function runQuery({ useCursor = false } = {}) {
    try {
      setStatus({ type: "loading", message: "Running query..." });
      const data = await callApi("/query", {
        query_text: queryText,
        top_k: 50,
        source_types: ["paper", "patent", "competitor", "peer", "external_intel"],
        time_window: "12m",
        filters: { topic: "thermal", min_confidence: 0.5 },
        page: useCursor ? 1 : queryPage,
        page_size: 8,
        cursor: useCursor ? queryNextCursor : undefined
      });
      setQueryResults(data.results || []);
      setQueryRetrievalMode(data.retrieval_mode || "");
      setQueryConflictViews(data.conflict_views || []);
      setQueryNextCursor(data.next_cursor || "");
      setQueryDegradeLevel(data.degrade_level || "none");
      setStatus({ type: "success", message: `Query done (${data.total || 0} ranked)` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function runEvidence() {
    try {
      setStatus({ type: "loading", message: "Collecting evidence..." });
      const data = await callApi("/evidence", { claim_text: evidenceClaim, min_coverage: 0.8, strict_mode: false });
      setEvidence(data.evidence_bundle || []);
      setEvidenceCoverage(data.coverage_rate || 0);
      setStatus({ type: "success", message: `Evidence ready (coverage ${data.coverage_rate})` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function generateRoutesAndScore() {
    try {
      setStatus({ type: "loading", message: "Generating routes..." });
      const generated = await callApi("/routes/generate", {
        objective,
        constraints: { target_unit_cost: Number(scoreTargetCost) },
        evidence_bundle: evidenceBundle,
        min_routes: 3
      });
      const data = await callApi("/score", {
        objective,
        route_candidates: generated.route_candidates || [],
        constraints: { target_unit_cost: Number(scoreTargetCost) },
        evidence_bundle: evidenceBundle
      });
      setScoreResult(data);
      setScoreRoutesInput((generated.route_candidates || []).map((item) => item.route_name).join(","));
      setStatus({ type: "success", message: `Score done (best ${data.best_route})` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function runScoreFromManual() {
    try {
      setStatus({ type: "loading", message: "Scoring manual routes..." });
      const data = await callApi("/score", {
        objective,
        route_candidates: parseRoutes(scoreRoutesInput),
        constraints: { target_unit_cost: Number(scoreTargetCost) },
        evidence_bundle: evidenceBundle
      });
      setScoreResult(data);
      setStatus({ type: "success", message: `Score done (best ${data.best_route})` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function loadScoreConfig() {
    try {
      setStatus({ type: "loading", message: "Loading score config..." });
      const data = await callApi("/score/config", null, { method: "GET" });
      setScoreConfig(data.config || null);
      setStatus({ type: "success", message: "Score config loaded" });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function runProposal() {
    try {
      setStatus({ type: "loading", message: "Generating proposal..." });
      const data = await callApi("/proposals", {
        proposal_id: proposalId,
        objective,
        route_analysis: { objective, constraints: { target_unit_cost: Number(scoreTargetCost) } },
        score_result: scoreResult,
        evidence_bundle: evidenceBundle
      });
      setProposalMarkdown(data.proposal_md || "");
      setProposalEditedMd(data.proposal_md || "");
      setStatus({
        type: "success",
        message: `Proposal generated (${Math.round((data.template_completeness || 0) * 100)}%)`
      });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function editProposal() {
    try {
      setStatus({ type: "loading", message: "Saving edited proposal..." });
      const data = await callApi("/proposals/edit", {
        proposal_id: proposalId,
        edited_md: proposalEditedMd,
        editor: "product_owner",
        notes: "manual refinement"
      });
      setStatus({ type: "success", message: `Proposal ${data.event}` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function confirmProposal() {
    try {
      setStatus({ type: "loading", message: "Confirming proposal..." });
      const data = await callApi("/proposals/confirm", {
        proposal_id: proposalId,
        reviewer: proposalReviewer,
        approved: proposalReviewApproved,
        notes: proposalReviewApproved ? "approved for execution" : "needs more review"
      });
      setStatus({ type: "success", message: `Proposal ${data.review_status}` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function runTrend() {
    try {
      setStatus({ type: "loading", message: "Analyzing trend..." });
      const data = await callApi("/trend", { topic: trendTopic, time_window: "12m", allow_fallback: true });
      setTrendData(data.trend_series || []);
      setWeeklySummary(data.weekly_summary || null);
      setStatus({
        type: "success",
        message: `Trend updated (${statusText(data.snapshot_mode || "live", costSummary?.degrade_level)})`
      });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function runWeeklyTrendJob() {
    try {
      setStatus({ type: "loading", message: "Running weekly trend aggregation..." });
      const topics = weeklyTopics
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
      const data = await callApi("/trend/weekly/run", { topics, time_window: "12m", allow_fallback: true });
      setWeeklyRunResult(data);
      setStatus({ type: "success", message: `Weekly run ${data.status}` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function loadWeeklySnapshots() {
    try {
      setStatus({ type: "loading", message: "Loading weekly snapshots..." });
      const data = await callApi(`/trend/weekly/snapshots?limit=20&topic=${encodeURIComponent(trendTopic)}`, null, {
        method: "GET"
      });
      setWeeklySnapshots(data.items || []);
      setStatus({ type: "success", message: `Snapshots loaded (${data.count || 0})` });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function submitFeedback() {
    try {
      setStatus({ type: "loading", message: "Submitting feedback..." });
      const data = await callApi("/feedback", {
        proposal_id: proposalId,
        review_id: feedbackReviewId,
        adopted: feedbackAdopted,
        reason: feedbackReason,
        stage_result: feedbackAdopted ? "approved" : "hold"
      });
      setWeightSuggestion(data.weight_adjustment_suggestion || null);
      setStatus({ type: "success", message: "Feedback submitted" });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function buildWeightProposal() {
    try {
      setStatus({ type: "loading", message: "Building weight proposal..." });
      const data = await callApi("/feedback/weights/proposal", { limit: 50 });
      setWeightProposal(data.proposal || null);
      setStatus({ type: "success", message: "Weight proposal generated" });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function approveWeightProposal() {
    if (!weightProposal) {
      setStatus({ type: "error", message: "Build proposal first" });
      return;
    }
    try {
      setStatus({ type: "loading", message: "Applying approved weights..." });
      const data = await callApi("/feedback/weights/approve", {
        approver: "product_owner",
        reason: "close-loop calibration",
        proposal: weightProposal
      });
      setStatus({ type: "success", message: `Weight config applied: ${data.result?.new_version || "unknown"}` });
      await loadScoreConfig();
      await loadWeightHistory();
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function rollbackWeights() {
    try {
      setStatus({ type: "loading", message: "Rolling back weight config..." });
      const data = await callApi("/feedback/weights/rollback", {
        operator: "product_owner",
        reason: "manual rollback from console"
      });
      setStatus({ type: "success", message: `Weight rollback: ${data.result?.new_version || "done"}` });
      await loadScoreConfig();
      await loadWeightHistory();
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function loadWeightHistory() {
    try {
      const data = await callApi("/feedback/weights/history?limit=20", null, { method: "GET" });
      setWeightHistory(data.items || []);
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function loadMetrics() {
    try {
      setStatus({ type: "loading", message: "Loading metrics..." });
      const data = await callApi("/metrics/summary?days=30", null, { method: "GET" });
      setMetricsSummary(data.summary || null);
      setStatus({ type: "success", message: "Metrics loaded" });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function loadAcceptance() {
    try {
      setStatus({ type: "loading", message: "Loading acceptance report..." });
      const data = await callApi("/metrics/acceptance?days=30", null, { method: "GET" });
      setAcceptanceReport(data.report || null);
      setStatus({ type: "success", message: "Acceptance report loaded" });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  async function loadOps() {
    try {
      setStatus({ type: "loading", message: "Loading NFR + cost + observability..." });
      const [perf, stability, cost, costAlert, obs, obsAlert] = await Promise.all([
        callApi("/metrics/nfr/performance?days=30", null, { method: "GET" }),
        callApi("/metrics/nfr/stability?days=30", null, { method: "GET" }),
        callApi("/metrics/cost/summary?days=30", null, { method: "GET" }),
        callApi("/metrics/cost/alerts?days=30&limit=20", null, { method: "GET" }),
        callApi("/metrics/observability/summary?days=30", null, { method: "GET" }),
        callApi("/metrics/observability/alerts?days=30&limit=20", null, { method: "GET" })
      ]);
      setNfrPerformance(perf.summary || null);
      setNfrStability(stability.summary || null);
      setCostSummary(cost.summary || null);
      setCostAlerts(costAlert.items || []);
      setObsSummary(obs.summary || null);
      setObsAlerts(obsAlert.items || []);
      setStatus({ type: "success", message: "Ops telemetry loaded" });
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    }
  }

  function renderConsoleView() {
    return (
      <main className="grid">
        <section className="card">
          <h2>0. Ingest</h2>
          <label>Title</label>
          <input value={ingestTitle} onChange={(e) => setIngestTitle(e.target.value)} />
          <label>Format</label>
          <input value={ingestFormat} onChange={(e) => setIngestFormat(e.target.value)} />
          <label>Content / OCR / HTML</label>
          <textarea value={ingestContent} onChange={(e) => setIngestContent(e.target.value)} rows={4} />
          <button onClick={runIngest} disabled={!can("ingest")}>Run Ingest</button>
          <label>Upload File</label>
          <input type="file" onChange={(e) => setIngestFile(e.target.files?.[0] || null)} />
          <button onClick={runIngestFile} disabled={!can("ingest")}>Run File Ingest</button>
          {ingestResult ? <pre>{pretty(ingestResult)}</pre> : null}
        </section>

        <section className="card">
          <h2>1. Query + Evidence</h2>
          <label>Query</label>
          <textarea value={queryText} onChange={(e) => setQueryText(e.target.value)} rows={3} />
          <label>Page</label>
          <input value={queryPage} onChange={(e) => setQueryPage(Number(e.target.value || 1))} />
          <button onClick={() => runQuery({ useCursor: false })} disabled={!can("query")}>Run Query (Page)</button>
          <button onClick={() => runQuery({ useCursor: true })} disabled={!queryNextCursor || !can("query")}>
            Next by Cursor
          </button>
          <p>Retrieval Mode: {queryRetrievalMode || "n/a"}</p>
          <p>Cost Degrade: {queryDegradeLevel}</p>
          <ul>
            {queryResults.map((item) => (
              <li key={`${item.source_ref}-${item.semantic_score}`}>
                <strong>{item.title}</strong>
                <div>{item.evidence_snippet}</div>
              </li>
            ))}
          </ul>
          {queryConflictViews.length > 0 ? <pre>{pretty(queryConflictViews)}</pre> : null}
          <hr />
          <label>Claim</label>
          <textarea value={evidenceClaim} onChange={(e) => setEvidenceClaim(e.target.value)} rows={2} />
          <button onClick={runEvidence} disabled={!can("evidence")}>Get Evidence</button>
          <p>Coverage: {evidenceCoverage}</p>
        </section>

        <section className="card">
          <h2>2. Route + Score</h2>
          <label>Objective</label>
          <textarea value={objective} onChange={(e) => setObjective(e.target.value)} rows={2} />
          <label>Routes (comma separated)</label>
          <input value={scoreRoutesInput} onChange={(e) => setScoreRoutesInput(e.target.value)} />
          <label>Target Unit Cost</label>
          <input value={scoreTargetCost} onChange={(e) => setScoreTargetCost(e.target.value)} />
          <button onClick={generateRoutesAndScore} disabled={!can("score")}>Auto Generate & Score</button>
          <button onClick={runScoreFromManual} disabled={!can("score")}>Score Manual Routes</button>
          <button onClick={loadScoreConfig}>Load Score Config</button>
          {scoreResult ? <pre>{pretty(scoreResult)}</pre> : null}
          {scoreConfig ? <pre>{pretty(scoreConfig)}</pre> : null}
        </section>

        <section className="card">
          <h2>3. Metrics</h2>
          <button onClick={loadMetrics}>Load Metrics Summary</button>
          <button onClick={loadAcceptance}>Load Acceptance Report</button>
          {metricsSummary ? <pre>{pretty(metricsSummary)}</pre> : null}
          {acceptanceReport ? <pre>{pretty(acceptanceReport)}</pre> : null}
        </section>
      </main>
    );
  }

  function renderWorkflowView() {
    return (
      <main className="grid">
        <section className="card">
          <h2>Proposal Workflow</h2>
          <label>Proposal ID</label>
          <input value={proposalId} onChange={(e) => setProposalId(e.target.value)} />
          <button onClick={runProposal} disabled={!scoreResult || !can("proposal_manage")}>
            Generate Proposal
          </button>
          <label>Edited Markdown</label>
          <textarea value={proposalEditedMd || proposalMarkdown} onChange={(e) => setProposalEditedMd(e.target.value)} rows={8} />
          <button onClick={editProposal} disabled={!proposalEditedMd || !can("proposal_manage")}>
            Save Edit
          </button>
          <label>Reviewer</label>
          <input value={proposalReviewer} onChange={(e) => setProposalReviewer(e.target.value)} />
          <label className="inline">
            <input type="checkbox" checked={proposalReviewApproved} onChange={(e) => setProposalReviewApproved(e.target.checked)} />
            Approved
          </label>
          <button onClick={confirmProposal} disabled={!can("proposal_manage")}>Confirm / Review</button>
        </section>

        <section className="card">
          <h2>Feedback Close Loop</h2>
          <label>Review ID</label>
          <input value={feedbackReviewId} onChange={(e) => setFeedbackReviewId(e.target.value)} />
          <label>Reason</label>
          <textarea value={feedbackReason} onChange={(e) => setFeedbackReason(e.target.value)} rows={3} />
          <label className="inline">
            <input type="checkbox" checked={feedbackAdopted} onChange={(e) => setFeedbackAdopted(e.target.checked)} />
            Adopted
          </label>
          <button onClick={submitFeedback} disabled={!can("feedback")}>Submit Feedback</button>
          {weightSuggestion ? <pre>{pretty(weightSuggestion)}</pre> : null}
        </section>

        <section className="card">
          <h2>Weight Governance</h2>
          <button onClick={buildWeightProposal} disabled={!can("weight_manage")}>Build Proposal</button>
          <button onClick={approveWeightProposal} disabled={!can("weight_manage")}>Approve & Apply</button>
          <button onClick={rollbackWeights} disabled={!can("weight_manage")}>Rollback</button>
          <button onClick={loadWeightHistory}>Load History</button>
          {weightProposal ? <pre>{pretty(weightProposal)}</pre> : null}
          {weightHistory.length > 0 ? <pre>{pretty(weightHistory)}</pre> : null}
        </section>
      </main>
    );
  }

  function renderBoardView() {
    return (
      <main className="grid">
        <section className="card">
          <h2>Role Snapshot</h2>
          <div className="kpi-grid">
            <div><span>角色</span><strong>{boardSummary.role}</strong></div>
            <div><span>最佳路线</span><strong>{boardSummary.bestRoute}</strong></div>
            <div><span>推荐结论</span><strong>{boardSummary.decision}</strong></div>
            <div><span>验收状态</span><strong>{boardSummary.acceptance}</strong></div>
            <div><span>Query P95</span><strong>{boardSummary.queryP95}</strong></div>
            <div><span>可用性</span><strong>{boardSummary.availability}</strong></div>
            <div><span>日成本占比</span><strong>{boardSummary.costDailyRatio}</strong></div>
            <div><span>降级等级</span><strong>{boardSummary.degradeLevel}</strong></div>
          </div>
        </section>

        <section className="card">
          <h2>Board Actions</h2>
          <button onClick={loadMetrics}>Refresh Metrics</button>
          <button onClick={loadAcceptance}>Refresh Acceptance</button>
          <button onClick={loadOps} disabled={!can("ops")}>Refresh Ops</button>
          {metricsSummary ? <pre>{pretty(metricsSummary)}</pre> : null}
        </section>
      </main>
    );
  }

  function renderWeeklyView() {
    return (
      <main className="grid">
        <section className="card">
          <h2>Weekly Intelligence Run</h2>
          <label>Topics (comma separated)</label>
          <input value={weeklyTopics} onChange={(e) => setWeeklyTopics(e.target.value)} />
          <button onClick={runWeeklyTrendJob} disabled={!can("weekly")}>Run Weekly Aggregation</button>
          <button onClick={loadWeeklySnapshots}>Load Snapshots</button>
          {weeklyRunResult ? <pre>{pretty(weeklyRunResult)}</pre> : null}
        </section>

        <section className="card">
          <h2>Topic Trend</h2>
          <label>Topic</label>
          <input value={trendTopic} onChange={(e) => setTrendTopic(e.target.value)} />
          <button onClick={runTrend} disabled={!can("weekly")}>Analyze Trend</button>
          <ul>
            {trendData.map((item) => (
              <li key={item.month}>
                {item.month}: {item.count}
              </li>
            ))}
          </ul>
          {weeklySummary ? <pre>{pretty(weeklySummary)}</pre> : null}
        </section>

        <section className="card">
          <h2>Snapshot History</h2>
          {weeklySnapshots.length > 0 ? <pre>{pretty(weeklySnapshots)}</pre> : <p>No snapshots loaded</p>}
        </section>
      </main>
    );
  }

  function renderOpsView() {
    return (
      <main className="grid">
        <section className="card">
          <h2>Ops Telemetry</h2>
          <button onClick={loadOps} disabled={!can("ops")}>Load NFR/Cost/Observability</button>
          {nfrPerformance ? <pre>{pretty(nfrPerformance)}</pre> : null}
          {nfrStability ? <pre>{pretty(nfrStability)}</pre> : null}
          {costSummary ? <pre>{pretty(costSummary)}</pre> : null}
          {obsSummary ? <pre>{pretty(obsSummary)}</pre> : null}
        </section>

        <section className="card">
          <h2>Cost Alerts</h2>
          {costAlerts.length > 0 ? <pre>{pretty(costAlerts)}</pre> : <p>No cost alerts in current window.</p>}
        </section>

        <section className="card">
          <h2>Observability Alerts</h2>
          {obsAlerts.length > 0 ? <pre>{pretty(obsAlerts)}</pre> : <p>No observability alerts in current window.</p>}
        </section>
      </main>
    );
  }

  return (
    <div className="page">
      <header className="hero">
        <p className="eyebrow">MVP / R&D Decision Assistant</p>
        <h1>Role-Oriented R&D Copilot Console</h1>
        <p className="subtitle">API Base: <code>{getApiBase()}</code></p>
        <div className="toolbar">
          <div>
            <label>Role</label>
            <select value={activeRole} onChange={(e) => setActiveRole(e.target.value)}>
              {ROLE_OPTIONS.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.label}
                </option>
              ))}
            </select>
          </div>
          <div className="view-switch">
            {visibleViews.map((view) => (
              <button
                key={view.id}
                className={activeView === view.id ? "is-active" : ""}
                onClick={() => setActiveView(view.id)}
              >
                {view.label}
              </button>
            ))}
          </div>
        </div>
        <div className={`status ${status.type}`}>{status.message}</div>
      </header>

      {activeView === "console" && renderConsoleView()}
      {activeView === "workflow" && renderWorkflowView()}
      {activeView === "board" && renderBoardView()}
      {activeView === "weekly" && renderWeeklyView()}
      {activeView === "ops" && renderOpsView()}
    </div>
  );
}
