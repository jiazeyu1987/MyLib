export function createTenantStore(deps = {}) {
  const {
    state,
    api,
    deepClone,
    defaultEvidencePolicy,
    defaultDocgenState,
    defaultEvaluationState,
    cacheLocalDocContentToBrowser,
    cacheDocgenReferenceToBrowser,
    hydrateLocalDocContentFromBrowser,
    hydrateDocgenReferenceFromBrowser,
    scheduleRemotePersist,
    apiFetchJson,
    ensureEvidencePolicy
  } = deps;

  function ensureTenantStore(tenantId) {
    if (!tenantId) return;
    if (!state.tenant_store[tenantId]) {
      state.tenant_store[tenantId] = {
        req_gov: {},
        req_mode: "approved",
        action_items: [],
        review_history: [],
        run_diff: null,
        req_diff: null,
        scan_findings: [],
        evidence_overrides: {},
        evidence_policy: defaultEvidencePolicy(),
        templates: [],
        template_prefs: {},
        ui_prefs: {},
        audit: [],
        audit_chain_last: "GENESIS",
        audit_sample: null,
        usecase_results: {},
        docgen: defaultDocgenState(),
        evaluation: defaultEvaluationState()
      };
    }
  }

  function saveTenantState() {
    const tenantId = state.selectedTenant?.tenant_id;
    if (!tenantId) return;
    ensureTenantStore(tenantId);
    const store = state.tenant_store[tenantId];
    store.req_gov = deepClone(state.req_gov);
    store.req_mode = state.req_mode;
    store.action_items = deepClone(state.action_items);
    store.review_history = deepClone(state.review_history);
    store.run_diff = deepClone(state.run_diff);
    store.req_diff = deepClone(state.req_diff);
    store.scan_findings = deepClone(state.scan_findings);
    store.evidence_overrides = deepClone(state.evidence_overrides);
    store.evidence_policy = deepClone(state.evidence_policy);
    store.templates = deepClone(state.templates);
    store.template_prefs = deepClone(state.template_prefs);
    store.ui_prefs = deepClone(state.ui_prefs);
    store.audit = deepClone(state.audit);
    store.audit_chain_last = state.audit_chain_last;
    store.audit_sample = deepClone(state.audit_sample);
    store.usecase_results = deepClone(state.usecase_results);
    store.docgen = deepClone(state.docgen);
    store.evaluation = deepClone(state.evaluation);

    // Keep local doc content on this machine (browser storage).
    cacheLocalDocContentToBrowser(tenantId, store.evidence_overrides);
    cacheDocgenReferenceToBrowser(tenantId, store.docgen);

    scheduleRemotePersist();
  }

  async function loadTenantState(tenantId) {
    ensureTenantStore(tenantId);

    if (api.enabled) {
      try {
        const remote = await apiFetchJson(`/api/state/${encodeURIComponent(tenantId)}`, { method: "GET" });
        if (remote?.state) {
          state.tenant_store[tenantId] = remote.state;
          hydrateLocalDocContentFromBrowser(tenantId, state.tenant_store[tenantId]);
          hydrateDocgenReferenceFromBrowser(tenantId, state.tenant_store[tenantId]);
        }
      } catch {
        // ignore remote failures; fall back to in-memory store
      }
      try {
        const remoteMap = await apiFetchJson(`/api/mapping/${encodeURIComponent(tenantId)}`, { method: "GET" });
        if (remoteMap && remoteMap.mapping) state.tenant_mappings[tenantId] = remoteMap.mapping;
      } catch {
        // ignore
      }
    }

    const store = state.tenant_store[tenantId];
    state.req_gov = deepClone(store.req_gov || {});
    state.req_mode = store.req_mode || "approved";
    state.action_items = deepClone(store.action_items || []);
    state.review_history = deepClone(store.review_history || []);
    state.run_diff = deepClone(store.run_diff || null);
    state.req_diff = deepClone(store.req_diff || null);
    state.scan_findings = deepClone(store.scan_findings || []);
    state.evidence_overrides = deepClone(store.evidence_overrides || {});
    state.evidence_policy = deepClone(store.evidence_policy || defaultEvidencePolicy());
    state.templates = deepClone(store.templates || []);
    state.template_prefs = deepClone(store.template_prefs || {});
    state.ui_prefs = deepClone(store.ui_prefs || {});
    state.audit = deepClone(store.audit || []);
    state.audit_chain_last = store.audit_chain_last || "GENESIS";
    state.audit_sample = deepClone(store.audit_sample || null);
    state.usecase_results = deepClone(store.usecase_results || {});
    state.docgen = deepClone(store.docgen || defaultDocgenState());
    state.evaluation = deepClone(store.evaluation || defaultEvaluationState());
    ensureEvidencePolicy();
  }

  return { ensureTenantStore, saveTenantState, loadTenantState };
}
