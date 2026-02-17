export function createMainRenderer(deps = {}) {
  const {
    $,
    getReview,
    getReqGovEntry,
    getReqModeLabel,
    getSelectedFrameworkId,
    canSign,
    setOutVisible,
    renderSummary,
    renderMatrix,
    renderAuditSample,
    renderGaps,
    renderActions,
    renderReqDiff,
    renderRunDiff,
    renderHistory,
    renderScan,
    renderCompatibility,
    renderEvaluation
  } = deps;

  function renderOutput() {
    const r = typeof getReview === "function" ? getReview() : null;
    if (!r) return;
    if (typeof setOutVisible === "function") setOutVisible(true);

    const statusChip = typeof $ === "function" ? $("statusChip") : null;
    if (statusChip) statusChip.textContent = `状态：${r.status === "signed" ? "已签发" : "草稿"}`;

    const frameworkChip = typeof $ === "function" ? $("frameworkChip") : null;
    if (frameworkChip) frameworkChip.textContent = `框架：${r.framework.name}`;

    const fw = typeof getSelectedFrameworkId === "function" ? getSelectedFrameworkId() : null;
    const gov = typeof getReqGovEntry === "function" ? getReqGovEntry(fw) : {};
    const modeLabel = typeof getReqModeLabel === "function" ? getReqModeLabel() : "已批准";
    const staged = gov?.staged_version ? `，待批准=${gov.staged_version}` : "";
    const reqVerChip = typeof $ === "function" ? $("reqVerChip") : null;
    if (reqVerChip) {
      reqVerChip.textContent = `要求库：${modeLabel}=${r.requirement_bank.version}（已批准=${gov?.approved_version || "?"}${staged}）`;
    }

    const pkgVerChip = typeof $ === "function" ? $("pkgVerChip") : null;
    if (pkgVerChip) pkgVerChip.textContent = `资料包版本：${r.evidence_package.version}`;

    const signedChip = typeof $ === "function" ? $("signedChip") : null;
    if (signedChip) {
      if (r.status === "signed") {
        const name = r.signed_by_profile?.name || r.signed_by || "n/a";
        const ts = r.signed_at ? new Date(r.signed_at).toLocaleString() : "";
        signedChip.textContent = `签发：${name}${ts ? " · " + ts : ""}`;
        signedChip.style.display = "inline-flex";
      } else {
        signedChip.textContent = "";
        signedChip.style.display = "none";
      }
    }

    if (typeof renderSummary === "function") renderSummary();
    if (typeof renderMatrix === "function") renderMatrix(r.coverage_rows);
    if (typeof renderAuditSample === "function") renderAuditSample();
    if (typeof renderGaps === "function") renderGaps(r.gaps || []);
    if (typeof renderActions === "function") renderActions();
    if (typeof renderReqDiff === "function") renderReqDiff();
    if (typeof renderRunDiff === "function") renderRunDiff();
    if (typeof renderHistory === "function") renderHistory();
    if (typeof renderScan === "function") renderScan();
    if (typeof renderCompatibility === "function") renderCompatibility();
    if (typeof renderEvaluation === "function") renderEvaluation();

    const exportBtn = typeof $ === "function" ? $("exportBtn") : null;
    if (exportBtn) exportBtn.disabled = r.status !== "signed";
    const deliveryBtn = typeof $ === "function" ? $("deliveryBtn") : null;
    if (deliveryBtn) deliveryBtn.disabled = r.status !== "signed";
    const signBtn = typeof $ === "function" ? $("signBtn") : null;
    if (signBtn) signBtn.disabled = typeof canSign === "function" ? !canSign() : true;
  }

  return { renderOutput };
}
