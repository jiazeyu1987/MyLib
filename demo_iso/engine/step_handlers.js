export function createStepExecutor(deps = {}) {
  const {
    setTenantById,
    setFrameworkById,
    setPackageById,
    setRole,
    setMode,
    setReqMode,
    loadSample,
    approveAllEvidence,
    syncLatest,
    approveReq,
    runEvidenceScan,
    doReview,
    signReview,
    exportReviewPack,
    openDoc,
    openRequirement,
    openCheckpointTrace,
    runAuditSample,
    mutateEvidence,
    addAudit
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") fn(...args);
  };

  return function executeScenarioStep(step) {
    if (!step || !step.action) return;
    if (step.action === "set_tenant") safeCall(setTenantById, step.tenant_id);
    else if (step.action === "set_framework") safeCall(setFrameworkById, step.framework_id);
    else if (step.action === "set_package") safeCall(setPackageById, step.package_id);
    else if (step.action === "set_role") safeCall(setRole, step.role);
    else if (step.action === "set_mode") safeCall(setMode, step.mode);
    else if (step.action === "set_req_mode") safeCall(setReqMode, step.mode);
    else if (step.action === "load_sample") safeCall(loadSample);
    else if (step.action === "approve_all") safeCall(approveAllEvidence);
    else if (step.action === "sync_latest") safeCall(syncLatest);
    else if (step.action === "approve_req") safeCall(approveReq);
    else if (step.action === "scan") safeCall(runEvidenceScan);
    else if (step.action === "review") safeCall(doReview);
    else if (step.action === "sign") safeCall(signReview);
    else if (step.action === "export") safeCall(exportReviewPack);
    else if (step.action === "open_evidence") safeCall(openDoc, step.doc_id);
    else if (step.action === "open_requirement") safeCall(openRequirement, step.checkpoint_id);
    else if (step.action === "open_checkpoint_trace") safeCall(openCheckpointTrace, step.checkpoint_id);
    else if (step.action === "audit_sample") safeCall(runAuditSample, step);
    else if (step.action === "mutate") safeCall(mutateEvidence, step);
    else safeCall(addAudit, "flow_step_unknown", { step });
  };
}
