const $ = (id) => document.getElementById(id);
import { createStepExecutor } from "./engine/step_handlers.js";
import { createFlowRunner } from "./engine/flow_engine.js";
import { createUseCaseRunner } from "./engine/usecase_engine.js";
import { createFlowRenderer } from "./ui/render_flow.js";
import { createUseCaseRenderer } from "./ui/render_usecase.js";
import { createReviewRenderer } from "./ui/render_review.js";
import { createMainRenderer } from "./ui/render_main.js";
import { createTenantStore } from "./store/tenant_store.js";
import { createDocgenRenderer } from "./docgen/render_docgen.js";
import { createDocgenTemplateRenderer } from "./docgen/ui/render_docgen_templates.js";
import { createDocgenValueRenderer } from "./docgen/ui/render_docgen_values.js";
import { createDocgenEvidenceRenderer } from "./docgen/ui/render_docgen_evidence.js";
import { createDocgenDictionaryRenderer } from "./docgen/ui/render_docgen_dictionary.js";
import { createDocgenValidationRenderer } from "./docgen/ui/render_docgen_validation.js";
import { createDocgenComplianceRenderer } from "./docgen/ui/render_docgen_compliance.js";
import { createTemplateExtractor } from "./docgen/extract/template_extractor.js";
import {
  createInitialState,
  nowIso,
  defaultDocgenState,
  defaultEvaluationState,
  defaultEvidencePolicy,
  defaultFieldDictionaryMeta
} from "./store/state.js";

const api = {
  enabled: false,
  auth_required: false,
  product_name: null,
  user: null,
  server_version: null,
  llm_mode: null,
  llm_model: null,
  llm_endpoint: null
};

const remotePersist = {
  pending: 0,
  last_ok_at: null,
  last_error: null
};

let _traceSeq = 0;
function newTraceId(prefix = "t") {
  _traceSeq = (_traceSeq + 1) % 1_000_000;
  return `${prefix}-${Date.now().toString(16)}-${_traceSeq.toString(16)}-${Math.random().toString(16).slice(2, 6)}`;
}

const state = createInitialState();

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

const REQBANK_UPDATE_FREQUENCIES = ["monthly", "quarterly", "semiannual", "annual", "manual"];

function defaultReqbankUpdatePolicy() {
  return {
    frequency: "quarterly",
    owner: "",
    source: "",
    source_evidence: [],
    last_checked_at: null,
    last_review_at: null,
    last_review_by: "",
    last_review_decision: "",
    note: ""
  };
}

function defaultReqbankFreeze() {
  return {
    on: false,
    reason: "",
    at: null,
    by: ""
  };
}

function ensureEvidencePolicy() {
  if (!state.evidence_policy || typeof state.evidence_policy !== "object") {
    state.evidence_policy = defaultEvidencePolicy();
    return state.evidence_policy;
  }
  state.evidence_policy = { ...defaultEvidencePolicy(), ...state.evidence_policy };
  return state.evidence_policy;
}

function ensureReqbankGovernanceEntry(frameworkId) {
  const vers = availableReqbankVersions();
  const defaultVer = vers[0] || "v1";
  if (!state.req_gov[frameworkId]) {
    state.req_gov[frameworkId] = {
      approved_version: defaultVer,
      staged_version: null,
      last_pull_at: null,
      approved_at: null,
      update_policy: defaultReqbankUpdatePolicy(),
      freeze: defaultReqbankFreeze(),
      update_history: []
    };
  }
  const gov = state.req_gov[frameworkId];
  gov.update_policy = { ...defaultReqbankUpdatePolicy(), ...(gov.update_policy || {}) };
  gov.freeze = { ...defaultReqbankFreeze(), ...(gov.freeze || {}) };
  if (!Array.isArray(gov.update_history)) gov.update_history = [];
  return gov;
}

function availableReqbankVersions() {
  const vs = state.reqbank?.meta?.versions;
  const idsRaw = Array.isArray(vs) ? vs.map((v) => String(v?.id || "").trim()).filter(Boolean) : [];
  if (idsRaw.length > 0) {
    const seen = new Set();
    const ordered = [];
    for (const id of idsRaw) {
      if (seen.has(id)) continue;
      seen.add(id);
      ordered.push(id);
    }
    return ordered;
  }
  const set = new Set((state.reqbank?.checkpoints || []).map((c) => String(c?.version_introduced || "").trim()).filter(Boolean));
  return Array.from(set).sort();
}

function reqbankVersionIndex(verId) {
  const v = String(verId || "").trim();
  const vers = availableReqbankVersions();
  const idx = vers.indexOf(v);
  if (idx >= 0) return idx;
  if (vers.length === 0) return 0;
  // Unknown versions are treated as latest (conservative include).
  return vers.length - 1;
}

function localDocContentKey(tenantId, packageId, docId) {
  return `demo_iso_local_doc_content_v1::${tenantId}::${packageId}::${docId}`;
}

function localDocManifestKey(tenantId, packageId) {
  return `demo_iso_local_doc_manifest_v1::${tenantId}::${packageId}`;
}

function localDocgenReferenceKey(tenantId) {
  return `demo_iso_docgen_ref_v1::${tenantId}`;
}

function cacheDocgenReferenceToBrowser(tenantId, docgen) {
  try {
    if (!tenantId || !docgen) return;
    const text = String(docgen.reference_text || "");
    const key = localDocgenReferenceKey(tenantId);
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function hydrateDocgenReferenceFromBrowser(tenantId, store) {
  try {
    if (!tenantId || !store?.docgen) return;
    const text = String(store.docgen.reference_text || "");
    if (text) return;
    const key = localDocgenReferenceKey(tenantId);
    const cached = localStorage.getItem(key);
    if (cached) {
      store.docgen.reference_text = cached;
      store.docgen.reference_local_only = true;
    }
  } catch {
    // ignore
  }
}

function cacheLocalDocContentToBrowser(tenantId, evidenceOverrides) {
  try {
    if (!tenantId) return;
    const eo = evidenceOverrides && typeof evidenceOverrides === "object" ? evidenceOverrides : {};

    for (const [pkgId, ov] of Object.entries(eo)) {
      const locals = Array.isArray(ov?.local_docs) ? ov.local_docs : [];
      const ids = locals.map((d) => String(d?.doc_id || "")).filter(Boolean);

      // Prune removed docs (best-effort).
      const manifestK = localDocManifestKey(tenantId, pkgId);
      const prevRaw = localStorage.getItem(manifestK);
      const prevIds = prevRaw ? JSON.parse(prevRaw) : [];
      if (Array.isArray(prevIds)) {
        for (const id of prevIds) {
          if (!ids.includes(id)) localStorage.removeItem(localDocContentKey(tenantId, pkgId, id));
        }
      }

      for (const d of locals) {
        const docId = String(d?.doc_id || "");
        if (!docId) continue;
        const excerpt = String(d?.excerpt || "");
        if (!excerpt) continue;
        localStorage.setItem(localDocContentKey(tenantId, pkgId, docId), excerpt);
      }
      localStorage.setItem(manifestK, JSON.stringify(ids));
    }
  } catch {
    // ignore (storage may be disabled)
  }
}

function hydrateLocalDocContentFromBrowser(tenantId, store) {
  try {
    if (!tenantId || !store) return;
    const eo = store.evidence_overrides && typeof store.evidence_overrides === "object" ? store.evidence_overrides : null;
    if (!eo) return;

    for (const [pkgId, ov] of Object.entries(eo)) {
      const locals = Array.isArray(ov?.local_docs) ? ov.local_docs : null;
      if (!locals) continue;
      for (const d of locals) {
        const docId = String(d?.doc_id || "");
        if (!docId) continue;
        const excerpt = String(d?.excerpt || "");
        if (excerpt && excerpt.length > 0) continue; // already has content
        const cached = localStorage.getItem(localDocContentKey(tenantId, pkgId, docId));
        if (cached) {
          d.excerpt = cached;
          d.excerpt_local_only = true;
        } else {
          d.excerpt_local_only_missing = true;
        }
      }
    }
  } catch {
    // ignore
  }
}

function sanitizeTenantStoreForServer(store) {
  // Product safety: do not send local-doc excerpts to server by default.
  const out = deepClone(store || {});
  const eo = out.evidence_overrides && typeof out.evidence_overrides === "object" ? out.evidence_overrides : null;
  if (eo) {
    for (const ov of Object.values(eo)) {
      if (!ov || typeof ov !== "object") continue;
      if (!Array.isArray(ov.local_docs)) continue;
      ov.local_docs = ov.local_docs.map((d) => {
        if (!d || typeof d !== "object") return d;
        const { excerpt, ...rest } = d;
        return { ...rest, excerpt: "", excerpt_redacted: true, content_location: "client" };
      });
    }
  }
  if (out.docgen && typeof out.docgen === "object") {
    if (typeof out.docgen.reference_text === "string" && out.docgen.reference_text.length > 0) {
      out.docgen.reference_text = "";
      out.docgen.reference_local_only = true;
    }
  }
  return out;
}

function scanLocalDocCache(tenantId) {
  const tid = String(tenantId || "").trim();
  if (!tid) return { ok: false, error: "missing_tenant" };
  try {
    const contentPrefix = `demo_iso_local_doc_content_v1::${tid}::`;
    const manifestPrefix = `demo_iso_local_doc_manifest_v1::${tid}::`;
    const content = [];
    const manifests = [];

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(contentPrefix)) {
        const rest = k.slice(contentPrefix.length);
        const parts = rest.split("::");
        const package_id = parts[0] || "unknown_pkg";
        const doc_id = parts[1] || "unknown_doc";
        const val = localStorage.getItem(k) || "";
        content.push({ package_id, doc_id, approx_chars: val.length });
      } else if (k.startsWith(manifestPrefix)) {
        const package_id = k.slice(manifestPrefix.length) || "unknown_pkg";
        let ids = [];
        try {
          const raw = localStorage.getItem(k);
          const parsed = raw ? JSON.parse(raw) : [];
          ids = Array.isArray(parsed) ? parsed.map((x) => String(x || "")).filter(Boolean) : [];
        } catch {
          ids = [];
        }
        manifests.push({ package_id, doc_ids: ids });
      }
    }

    const approx_total_chars = content.reduce((a, b) => a + (b.approx_chars || 0), 0);
    return { ok: true, tenant_id: tid, content, manifests, approx_total_chars };
  } catch (e) {
    return { ok: false, tenant_id: tid, error: "localstorage_unavailable", detail: String(e) };
  }
}

function localCacheReportText(tenantId) {
  const scan = scanLocalDocCache(tenantId);
  if (!scan.ok) return `localStorage 不可用：${scan.error || "unknown"}`;

  const byPkg = {};
  for (const it of scan.content || []) {
    const pkg = it.package_id || "unknown_pkg";
    if (!byPkg[pkg]) byPkg[pkg] = { docs: [], chars: 0 };
    byPkg[pkg].docs.push(it);
    byPkg[pkg].chars += it.approx_chars || 0;
  }

  const lines = [];
  lines.push(`tenant=${scan.tenant_id}`);
  lines.push(`cached_docs=${scan.content.length}  approx_chars=${scan.approx_total_chars}`);
  lines.push("");
  const pkgs = Object.keys(byPkg).sort();
  if (pkgs.length === 0) {
    lines.push("（未检测到本机原文缓存内容）");
  } else {
    for (const pkg of pkgs) {
      const entry = byPkg[pkg];
      const docs = entry.docs.slice().sort((a, b) => String(a.doc_id).localeCompare(String(b.doc_id)));
      lines.push(`package=${pkg}  docs=${docs.length}  approx_chars=${entry.chars}`);
      for (const d of docs.slice(0, 12)) lines.push(`- ${d.doc_id}  chars≈${d.approx_chars || 0}`);
      if (docs.length > 12) lines.push(`- … (${docs.length - 12} more)`);
      lines.push("");
    }
  }

  const missing = [];
  const pkgId = state.selectedPackage?.package_id || null;
  if (pkgId) {
    for (const d of evidenceDocs() || []) {
      if (d.excerpt_local_only_missing) missing.push(d.doc_id);
    }
  }
  if (missing.length > 0) {
    lines.push("提示：当前资料包存在“本机缺失原文”的证据：");
    lines.push(missing.slice(0, 10).join(", ") + (missing.length > 10 ? " …" : ""));
  }

  return lines.join("\n");
}

function clearLocalDocCacheStorage(tenantId, packageId = null) {
  const tid = String(tenantId || "").trim();
  if (!tid) return { ok: false, error: "missing_tenant" };
  try {
    const keys = [];
    const contentPrefix = `demo_iso_local_doc_content_v1::${tid}::`;
    const manifestPrefix = `demo_iso_local_doc_manifest_v1::${tid}::`;

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(contentPrefix)) {
        if (!packageId) keys.push(k);
        else if (k.startsWith(`${contentPrefix}${packageId}::`)) keys.push(k);
      } else if (k.startsWith(manifestPrefix)) {
        if (!packageId) keys.push(k);
        else if (k === `${manifestPrefix}${packageId}`) keys.push(k);
      }
    }

    for (const k of keys) localStorage.removeItem(k);
    return { ok: true, removed: keys.length };
  } catch (e) {
    return { ok: false, error: "localstorage_unavailable", detail: String(e) };
  }
}

function purgeLocalDocExcerptsInMemory(packageId = null) {
  const affectedIds = new Set();
  for (const [pkgId, ov] of Object.entries(state.evidence_overrides || {})) {
    if (packageId && pkgId !== packageId) continue;
    const locals = Array.isArray(ov?.local_docs) ? ov.local_docs : [];
    for (const d of locals) {
      if (!d || !d.doc_id) continue;
      affectedIds.add(d.doc_id);
      d.excerpt = "";
      d.excerpt_local_only = false;
      d.excerpt_local_only_missing = true;
      d.excerpt_redacted = true;
      d.content_location = "client";
    }
  }

  if (affectedIds.size === 0) return { ok: true, affected: 0 };

  for (const pkg of state.packages || []) {
    if (packageId && pkg.package_id !== packageId) continue;
    for (const d of pkg.docs || []) {
      if (!d || !d.doc_id) continue;
      if (!affectedIds.has(d.doc_id)) continue;
      d.excerpt = "";
      d.excerpt_local_only = false;
      d.excerpt_local_only_missing = true;
      d.excerpt_redacted = true;
    }
  }

  // Re-sync override for current package so the server-persisted metadata is consistent.
  syncEvidenceOverrideFromSelectedPackage();
  saveTenantState();
  renderEvidence();
  if (state.review) renderOutput();
  return { ok: true, affected: affectedIds.size };
}

function refreshLocalCacheDialog() {
  const tid = state.selectedTenant?.tenant_id;
  const pre = $("localCacheText");
  if (!pre || !tid) return;
  pre.textContent = localCacheReportText(tid);
}

function openLocalCacheDialog() {
  const dlg = $("localCacheDialog");
  if (!dlg) return;
  refreshLocalCacheDialog();
  dlg.showModal();
}

function clearLocalCache(scope) {
  const tid = state.selectedTenant?.tenant_id;
  const pkgId = state.selectedPackage?.package_id || null;
  if (!tid) return;
  const isPkg = scope === "package";
  if (isPkg && !pkgId) return;

  const confirmMsg = isPkg
    ? `确认清理本机原文缓存？（范围=资料包 ${pkgId}；不会删除证据元数据，只清除本机保存的原文）`
    : `确认清理本机原文缓存？（范围=租户 ${tid} 全部资料包；不会删除证据元数据，只清除本机保存的原文）`;
  if (!confirm(confirmMsg)) return;

  const storageRes = clearLocalDocCacheStorage(tid, isPkg ? pkgId : null);
  if (!storageRes.ok) {
    alert(`清理失败：${storageRes.error || "unknown"}`);
    addAudit("local_cache_clear_failed", { scope, error: storageRes.error || "unknown" });
    return;
  }

  const memRes = purgeLocalDocExcerptsInMemory(isPkg ? pkgId : null);
  addAudit("local_cache_cleared", {
    scope,
    tenant_id: tid,
    package_id: isPkg ? pkgId : null,
    removed_keys: storageRes.removed || 0,
    affected_docs: memRes?.affected || 0
  });

  refreshLocalCacheDialog();
  alert("已清理本机原文缓存。");
}

const { ensureTenantStore, saveTenantState, loadTenantState } = createTenantStore({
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
});

let _persistTimer = null;
function scheduleRemotePersist() {
  if (!api.enabled) return;
  if (isReadOnlyRole()) return;
  if (_persistTimer) clearTimeout(_persistTimer);
  _persistTimer = setTimeout(() => persistTenantToServer().catch(() => {}), 800);
}

async function persistTenantToServer() {
  const tenantId = state.selectedTenant?.tenant_id;
  if (!tenantId) return;
  if (isReadOnlyRole()) return;
  ensureTenantStore(tenantId);
  const store = state.tenant_store[tenantId];

  remotePersist.pending++;
  remotePersist.last_error = null;
  renderPersistChip();

  const doPersist = async () => {
    const safeStore = sanitizeTenantStoreForServer(store);
    await apiFetchJson(`/api/state/${encodeURIComponent(tenantId)}`, { method: "PUT", body: JSON.stringify(safeStore) });
    const mapping = currentTenantMapping();
    if (mapping) await apiFetchJson(`/api/mapping/${encodeURIComponent(tenantId)}`, { method: "PUT", body: JSON.stringify(mapping) });
  };

  try {
    await doPersist();
    remotePersist.last_ok_at = Date.now();
  } catch (e) {
    if (e?.status === 401) {
      await ensureLoggedInIfNeeded();
      try {
        await doPersist();
        remotePersist.last_ok_at = Date.now();
        return;
      } catch (e2) {
        remotePersist.last_error = String(e2?.body?.error || e2?.status || "save_failed");
        throw e2;
      }
    }
    remotePersist.last_error = String(e?.body?.error || e?.status || "save_failed");
    throw e;
  } finally {
    remotePersist.pending = Math.max(0, remotePersist.pending - 1);
    renderPersistChip();
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(ms) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, cancel: () => clearTimeout(id) };
}

function appUrl(p) {
  // Allow deploying the UI under a sub-path (e.g. via reverse proxy).
  // If callers pass "/api/xxx", convert it to app-relative "api/xxx".
  const s = String(p || "");
  const rel = s.startsWith("/") ? s.slice(1) : s;
  return new URL(rel, window.location.href).toString();
}

async function apiFetchJson(path, opts = {}) {
  const traceId = opts.trace_id || newTraceId("api");
  const res = await fetch(appUrl(path), {
    credentials: "include",
    headers: { "content-type": "application/json", "x-trace-id": traceId, ...(opts.headers || {}) },
    ...opts
  });
  const txt = await res.text();
  let json = null;
  try {
    json = txt ? JSON.parse(txt) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const err = new Error(`api ${path} failed: ${res.status}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

async function apiFetchForm(path, formData, opts = {}) {
  const traceId = opts.trace_id || newTraceId("api");
  const res = await fetch(appUrl(path), {
    method: "POST",
    credentials: "include",
    headers: { "x-trace-id": traceId, ...(opts.headers || {}) },
    body: formData
  });
  const txt = await res.text();
  let json = null;
  try {
    json = txt ? JSON.parse(txt) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const err = new Error(`api ${path} failed: ${res.status}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

async function apiFetchBlob(path, opts = {}) {
  const traceId = opts.trace_id || newTraceId("api");
  const res = await fetch(appUrl(path), {
    credentials: "include",
    headers: { "content-type": "application/json", "x-trace-id": traceId, ...(opts.headers || {}) },
    ...opts
  });
  if (!res.ok) {
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    const err = new Error(`api ${path} failed: ${res.status}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return res;
}

function validateReqbankShape(obj) {
  if (!obj || typeof obj !== "object") return { ok: false, reason: "not_object" };
  if (!obj.meta || typeof obj.meta !== "object") return { ok: false, reason: "missing_meta" };
  const bankId = String(obj.meta.bank_id || "").trim();
  if (!bankId) return { ok: false, reason: "missing_bank_id" };
  if (!Array.isArray(obj.checkpoints) || obj.checkpoints.length === 0) return { ok: false, reason: "missing_checkpoints" };
  return { ok: true };
}

async function loadReqbankPreferServer() {
  if (api.enabled) {
    try {
      const r = await apiFetchJson("/api/reqbank", { method: "GET" });
      if (r?.reqbank) {
        state.reqbank = r.reqbank;
        state.reqbank_source = r.source || "server";
        state.reqbank_integrity = r.integrity_sha256 || null;
        return;
      }
    } catch {
      // fall back to static
    }
  }
  state.reqbank = await loadJson("./data/requirement_bank.json");
  state.reqbank_source = "static";
  state.reqbank_integrity = null;
}

function reconcileReqGovWithReqbank() {
  const vers = availableReqbankVersions();
  const defaultVer = vers[0] || "v1";
  for (const fw of state.frameworks || []) {
    const gov = ensureReqbankGovernanceEntry(fw.id);
    if (!gov.approved_version || !vers.includes(gov.approved_version)) gov.approved_version = defaultVer;
    if (gov.staged_version && !vers.includes(gov.staged_version)) gov.staged_version = null;
  }
  const fwId = state.selectedFramework?.id;
  if (fwId && state.req_gov?.[fwId]?.approved_version) state.selectedReqVer = state.req_gov[fwId].approved_version;
}

async function detectBackend() {
  try {
    const t = withTimeout(1200);
    const res = await fetch("/api/health", { signal: t.signal, credentials: "include" });
    t.cancel();
    if (!res.ok) return false;
    api.enabled = true;
    try {
      const cfg = await apiFetchJson("/api/config", { method: "GET" });
      api.auth_required = !!cfg?.auth_required;
      api.product_name = cfg?.product_name || null;
      api.server_version = cfg?.server_version || null;
      api.llm_mode = cfg?.llm_mode || null;
      api.llm_model = cfg?.llm_model || null;
      api.llm_endpoint = cfg?.llm_endpoint || null;
    } catch {
      api.auth_required = false;
      api.product_name = null;
      api.server_version = null;
      api.llm_mode = null;
      api.llm_model = null;
      api.llm_endpoint = null;
    }
    return true;
  } catch {
    api.enabled = false;
    api.auth_required = false;
    api.product_name = null;
    api.server_version = null;
    api.llm_mode = null;
    api.llm_model = null;
    api.llm_endpoint = null;
    return false;
  }
}

async function ensureLoggedInIfNeeded() {
  if (!api.enabled || !api.auth_required) return;
  const dlg = $("loginDialog");
  const btn = $("loginBtn");
  const status = $("loginStatus");
  const userEl = $("loginUser");
  const passEl = $("loginPass");
  const form = $("loginForm");
  if (!dlg || !btn || !status || !userEl || !passEl || !form) return;

  const submit = async (ev) => {
    ev.preventDefault();
    btn.disabled = true;
    status.textContent = "正在登录…";
    try {
      const username = userEl.value.trim();
      const password = passEl.value;
      const me = await apiFetchJson("/api/login", { method: "POST", body: JSON.stringify({ username, password }) });
      api.user = me?.user || null;
      status.textContent = "登录成功。";
      dlg.close();
    } catch (err) {
      status.textContent = `登录失败：${String(err?.body?.error || err?.status || err)}`;
    } finally {
      btn.disabled = false;
    }
  };

  if (!form.dataset.bound) {
    form.addEventListener("submit", submit);
    form.dataset.bound = "1";
  }

  // Block until a valid session exists (product mode).
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const me = await apiFetchJson("/api/me", { method: "GET" });
      api.user = me?.user || null;
      return;
    } catch (e) {
      if (e?.status !== 401) return;
    }

    status.textContent = "需要登录才能继续使用（产品模式）。";
    userEl.value = userEl.value || "admin";
    passEl.value = passEl.value || "";
    dlg.showModal();
    await new Promise((resolve) => dlg.addEventListener("close", resolve, { once: true }));
  }
}

function renderPersistChip() {
  const el = $("persistChip");
  if (!el) return;
  if (!api.enabled) {
    el.style.display = "none";
    return;
  }
  el.style.display = "inline-flex";
  if (remotePersist.pending > 0) {
    el.textContent = "保存中…";
    return;
  }
  if (remotePersist.last_ok_at) {
    el.textContent = `已保存 ${new Date(remotePersist.last_ok_at).toLocaleTimeString()}`;
    return;
  }
  if (remotePersist.last_error) {
    el.textContent = `未保存（${remotePersist.last_error}）`;
    return;
  }
  el.textContent = "未保存";
}

function renderServerChip() {
  const el = $("serverChip");
  if (!el) return;
  if (!api.enabled) {
    el.style.display = "none";
    return;
  }
  el.style.display = "inline-flex";
  const v = api.server_version || "unknown";
  const auth = api.auth_required ? "auth=on" : "auth=off";
  const src = state.reqbank_source ? `reqbank=${state.reqbank_source}` : "";
  el.textContent = `server=on v=${v} ${auth} ${src}`.trim();
}

function currentServerAuditTarget() {
  const sel = $("serverAuditScope");
  const mode = sel ? sel.value : "tenant";
  if (mode === "global") return { id: "global", label: "global" };
  const tid = state.selectedTenant?.tenant_id || null;
  return { id: tid, label: tid || "n/a" };
}

function canManageBackupServer() {
  if (!api.enabled) return false;
  if (!api.auth_required) return true;
  const roles = Array.isArray(api.user?.roles) ? api.user.roles : [];
  return roles.includes("qa_manager") || roles.includes("ra_manager");
}

function renderUserChip() {
  const chipEl = $("userChip");
  const logoutBtn = $("logoutBtn");
  const exportBtn = $("serverExportBtn");
  const auditBtn = $("serverAuditBtn");
  const auditExportBtn = $("serverAuditExportBtn");
  const opsBtn = $("opsHandoffBtn");
  const importBtn = $("serverImportBtn");
  const userMgrBtn = $("userManagerBtn");
  const backupRunBtn = $("backupRunBtn");
  const backupListBtn = $("backupListBtn");
  const u = api.user;
  const roles = Array.isArray(u?.roles) ? u.roles : [];
  const canServerExport = roles.includes("qa_manager") || roles.includes("ra_manager") || roles.includes("auditor");
  const canServerImport = roles.includes("qa_manager") || roles.includes("ra_manager");
  const canManageUsers = roles.includes("qa_manager") || roles.includes("ra_manager");
  const canOpsExport = roles.includes("qa_manager") || roles.includes("ra_manager");
  const canManageBackup = canManageBackupServer();
  const setBackupVisibility = (on) => {
    if (backupRunBtn) backupRunBtn.style.display = on ? "inline-flex" : "none";
    if (backupListBtn) backupListBtn.style.display = on ? "inline-flex" : "none";
  };

  if (!chipEl || !logoutBtn) return;
  if (!api.enabled || !api.auth_required) {
    chipEl.style.display = "none";
    logoutBtn.style.display = "none";
    if (userMgrBtn) userMgrBtn.style.display = "none";
    if (exportBtn) exportBtn.style.display = api.enabled ? "inline-flex" : "none";
    if (auditBtn) auditBtn.style.display = api.enabled ? "inline-flex" : "none";
    if (auditExportBtn) auditExportBtn.style.display = api.enabled ? "inline-flex" : "none";
    if (opsBtn) opsBtn.style.display = api.enabled ? "inline-flex" : "none";
    if (importBtn) importBtn.style.display = api.enabled ? "inline-flex" : "none";
    setBackupVisibility(canManageBackup);
    renderPersistChip();
    renderServerChip();
    return;
  }
  chipEl.style.display = "inline-flex";
  logoutBtn.style.display = "inline-flex";
  if (userMgrBtn) userMgrBtn.style.display = canManageUsers ? "inline-flex" : "none";
  if (exportBtn) exportBtn.style.display = canServerExport ? "inline-flex" : "none";
  if (auditBtn) auditBtn.style.display = "inline-flex";
  if (auditExportBtn) auditExportBtn.style.display = canServerExport ? "inline-flex" : "none";
  if (opsBtn) opsBtn.style.display = canOpsExport ? "inline-flex" : "none";
  if (importBtn) importBtn.style.display = canServerImport ? "inline-flex" : "none";
  setBackupVisibility(canManageBackup);
  const name = u?.display_name || u?.username || "unknown";
  chipEl.textContent = `user=${name} roles=${roles.join(",") || "n/a"}`;
  renderPersistChip();
  renderServerChip();
}

function allowedTenantsFromMe() {
  const allowed = api.user?.allowed_tenants;
  if (!Array.isArray(allowed) || allowed.length === 0) return ["*"];
  return allowed;
}

function applyTenantFilter() {
  const sel = $("tenantSelect");
  if (!sel) return;
  const allowed = allowedTenantsFromMe();
  const all = state.tenants || [];
  const filtered = allowed.includes("*") ? all : all.filter((t) => allowed.includes(t.tenant_id));
  const keep = state.selectedTenant?.tenant_id;
  setSelectOptions(sel, filtered, (x) => x.tenant_id, (x) => x.name);
  const next = keep && filtered.some((t) => t.tenant_id === keep) ? keep : filtered[0]?.tenant_id;
  if (next) sel.value = next;
  const tenant = filtered.find((t) => t.tenant_id === next) || filtered[0] || null;
  if (tenant) state.selectedTenant = tenant;
}

function applyRoleOptionsFromMe() {
  const sel = $("roleSelect");
  if (!sel) return;
  const allRoles = [
    { v: "ra_manager", t: "ra_manager（法规）" },
    { v: "qa_manager", t: "qa_manager（质量）" },
    { v: "engineer", t: "engineer（工程）" },
    { v: "auditor", t: "auditor（审计只读）" }
  ];
  const allowed = Array.isArray(api.user?.roles) && api.user.roles.length > 0 ? api.user.roles : allRoles.map((r) => r.v);
  const nextRoles = allRoles.filter((r) => allowed.includes(r.v));
  sel.innerHTML = "";
  for (const r of nextRoles) {
    const opt = document.createElement("option");
    opt.value = r.v;
    opt.textContent = r.t;
    sel.appendChild(opt);
  }
  if (!nextRoles.some((r) => r.v === state.role)) state.role = nextRoles[0]?.v || state.role;
  sel.value = state.role;
}

function isReadOnlyRole() {
  return state.role === "auditor";
}

function applyRoleGates() {
  const ro = isReadOnlyRole();
  const setDisabled = (id, disabled) => {
    const el = $(id);
    if (el) el.disabled = disabled;
  };

  // Read-only role cannot mutate state (approvals/imports/resets/governance).
  setDisabled("loadSampleBtn", ro);
  setDisabled("approveBtn", ro);
  setDisabled("reviewBtn", ro);
  setDisabled("syncBtn", ro);
  setDisabled("approveReqBtn", ro || !canApproveReqbank());
  setDisabled("reqbankPullBtn", ro);
  setDisabled("reqbankApproveBtn", ro || !canApproveReqbank());
  setDisabled("reqbankGovernSaveBtn", ro);
  setDisabled("reqbankReviewSaveBtn", ro);
  setDisabled("reqbankImportBtn", ro);
  setDisabled("reqbankResetBtn", ro);
  setDisabled("reqbankCheckBtn", ro);
  setDisabled("reqbankSourceAddBtn", ro);
  setDisabled("reqbankSourceFileBtn", ro);
  setDisabled("reqbankSourceUrl", ro);
  setDisabled("reqbankSourceFile", ro);
  setDisabled("signTemplateBtn", ro);
  setDisabled("importBtn", ro);
  setDisabled("importEvidenceBtn", ro);
  setDisabled("importPackBtn", ro);
  setDisabled("deliveryPackImportBtn", false);
  setDisabled("resetTenantBtn", ro);
  setDisabled("resetAllBtn", ro);
  setDisabled("clearLocalCachePkgBtn", ro);
  setDisabled("clearLocalCacheTenantBtn", ro);
  setDisabled("importMappingBtn", ro);
  setDisabled("serverImportBtn", ro);
  setDisabled("opsHandoffBtn", ro);
  setDisabled("backupRunBtn", ro);
  setDisabled("backupRunNowBtn", ro);
  setDisabled("genActionsBtn", ro);
  setDisabled("clearActionsBtn", ro);
  setDisabled("clearHistoryBtn", ro);
  setDisabled("useCaseClearBtn", ro);
  setDisabled("useCaseRunAllBtn", ro);
  setDisabled("newTemplateBtn", ro);
  setDisabled("editTemplateBtn", ro);
  setDisabled("templateGovernBtn", ro);
  setDisabled("templateCloneBtn", ro);
  setDisabled("templateGovernSaveBtn", ro);
  setDisabled("importTemplateBtn", ro);
  setDisabled("extractFromDocBtn", ro);
  setDisabled("extractFromFileBtn", ro);
  setDisabled("generateSkeletonBtn", false);
  setDisabled("createEvidenceFromTemplateBtn", ro);
  setDisabled("compareFromDocBtn", false);
  setDisabled("compareFromFileBtn", false);
  setDisabled("compareRegBtn", false);
  setDisabled("docgenTypeNewBtn", ro);
  setDisabled("docgenTypeSaveBtn", ro);
  setDisabled("docgenTypeDeleteBtn", ro);
  setDisabled("docgenExtractBtn", ro);
  setDisabled("docgenExtractFileBtn", ro);
  setDisabled("docgenRefUseBtn", ro);
  setDisabled("docgenRefFileBtn", ro);
  setDisabled("docgenMapRefBtn", ro);
  setDisabled("docgenRefClearBtn", ro);
  setDisabled("docgenAutoFillBtn", ro);
  setDisabled("docgenAutoLinkEvidenceBtn", ro);
  setDisabled("docgenNormalizeBtn", ro);
  setDisabled("docgenDeliveryMode", ro);
  setDisabled("docgenDeliveryThreshold", ro);
  setDisabled("docgenGateTemplateApproved", ro);
  setDisabled("docgenGateTemplatePolicy", ro);
  setDisabled("docgenGateDictApproved", ro);
  setDisabled("docgenGateEvidence", ro);
  setDisabled("docgenGateProductEvidence", ro);
  setDisabled("docgenGateQuality", ro);
  setDisabled("docgenGateDocxTags", ro);
  setDisabled("docgenGateBundleApproved", ro);
  setDisabled("docgenApprovalRoleQa", ro);
  setDisabled("docgenApprovalRoleRa", ro);
  setDisabled("docgenApprovalRoleEng", ro);
  setDisabled("docgenBatchImportBtn", ro);
  setDisabled("docgenBatchMode", ro);
  setDisabled("docgenEvidenceMatrixExportBtn", false);
  setDisabled("docgenEvidenceMatrixJsonBtn", false);
  setDisabled("docgenEvidenceGapExportBtn", false);
  setDisabled("docgenEvidenceTraceExportBtn", false);
  setDisabled("docgenEvidenceConflictBtn", false);
  setDisabled("docgenEvidenceConflictAutoBtn", ro);
  setDisabled("docgenEvidenceConflictExportBtn", false);
  setDisabled("docgenEvidenceConflictExportCsvBtn", false);
  setDisabled("docgenEvidenceConflictHistoryBtn", false);
  setDisabled("docgenConflictSignBtn", ro);
  setDisabled("docgenEvidenceConfirmBtn", ro);
  setDisabled("docgenEvidenceResolveApplyBtn", ro);
  setDisabled("docgenEvidenceClearBtn", ro);
  setDisabled("docgenEvidenceSelectAllBtn", ro);
  setDisabled("docgenSaveDraftBtn", ro);
  setDisabled("docgenRenderBtn", ro);
  setDisabled("docgenComplianceBtn", ro);
  setDisabled("docgenGenerateBtn", ro);
  setDisabled("docgenGenerateOverwrite", ro);
  setDisabled("docgenPackImportBtn", ro);
  setDisabled("docgenDocxUploadBtn", ro);
  setDisabled("docgenDocxDeleteBtn", ro);
  setDisabled("docgenBundleCreateBtn", ro);
  setDisabled("docgenBundleSubmitBtn", ro);
  setDisabled("docgenBundleApproveBtn", ro);
  setDisabled("docgenBundleRejectBtn", ro);
  setDisabled("docgenBundleExportBtn", false);
  setDisabled("docgenBundleImportBtn", ro);
  setDisabled("docgenBundleApprovalConfirmBtn", ro);
  setDisabled("docgenDictFromTemplateBtn", ro);
  setDisabled("docgenDictApplyBtn", ro);
  setDisabled("docgenDictEditBtn", ro);
  setDisabled("docgenDictGovernBtn", ro);
  setDisabled("docgenDictImportBtn", ro);
  setDisabled("docgenDictSaveBtn", ro);
  setDisabled("docgenDictGovernSaveBtn", ro);
  setDisabled("docgenDictCheckBtn", false);
  setDisabled("evalCreateBtn", ro);
  setDisabled("evalImportBtn", ro);
  setDisabled("evPolicySaveBtn", ro);
  setDisabled("evPolicyRequireStatus", ro);
  setDisabled("evPolicyRequireAnchor", ro);
  setDisabled("evPolicyRequireVersion", ro);
  setDisabled("evPolicyRequireEffectiveDate", ro);
  setDisabled("evPolicyRequireApplicable", ro);
  setDisabled("evPolicyRequireContent", ro);
  setDisabled("evPolicyMinPerType", ro);
  setDisabled("evPolicyStrictEnforce", ro);

  // Flow runner buttons are generated dynamically.
  document.querySelectorAll(".flowRunBtn").forEach((b) => (b.disabled = ro));
  setDisabled("playRecommendedBtn", ro);
  setDisabled("playDemoBtn", ro);
  setDisabled("playCommonBtn", ro);
  setDisabled("playAllBtn", ro);
}

async function sha256Hex(text) {
  const enc = new TextEncoder();
  const data = enc.encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256HexFromBuffer(buffer) {
  if (!buffer || !globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function csvEscape(val) {
  const s = String(val ?? "");
  if (/[",\n]/.test(s)) return `"${s.replaceAll("\"", "\"\"")}"`;
  return s;
}

function roleCheckboxes() {
  return [
    { id: "roleRa", value: "ra_manager" },
    { id: "roleQa", value: "qa_manager" },
    { id: "roleEng", value: "engineer" },
    { id: "roleAud", value: "auditor" }
  ];
}

function collectRolesFromForm() {
  const roles = [];
  for (const r of roleCheckboxes()) {
    const el = $(r.id);
    if (el && el.checked) roles.push(r.value);
  }
  return roles;
}

function applyRolesToForm(roles = []) {
  const set = new Set(roles || []);
  for (const r of roleCheckboxes()) {
    const el = $(r.id);
    if (el) el.checked = set.has(r.value);
  }
}

function parseAllowedTenantsInput(text) {
  const raw = String(text || "").trim();
  if (!raw) return ["*"];
  if (raw === "*") return ["*"];
  return raw
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

async function refreshUserList() {
  const list = $("userList");
  const status = $("userManagerStatus");
  if (!list || !status) return;
  list.innerHTML = "";
  status.textContent = "加载中…";
  if (!api.enabled) {
    status.textContent = "需要在产品模式（服务器）下使用。";
    return;
  }
  try {
    const res = await apiFetchJson("/api/users", { method: "GET" });
    const users = Array.isArray(res?.users) ? res.users : [];
    status.textContent = `已加载 ${users.length} 个用户。`;

    for (const u of users) {
      const card = document.createElement("div");
      card.className = "card";

      const top = document.createElement("div");
      top.className = "cardTop";
      const title = document.createElement("div");
      title.className = "cardTitle";
      title.textContent = `${u.username}${u.display_name ? " · " + u.display_name : ""}`;
      const pill = document.createElement("div");
      pill.className = `pill ${u.disabled ? "warn" : ""}`;
      pill.textContent = u.disabled ? "禁用" : "启用";
      top.appendChild(title);
      top.appendChild(pill);
      card.appendChild(top);

      const body = document.createElement("div");
      body.className = "cardBody";
      body.textContent = `roles=${(u.roles || []).join(",") || "n/a"} · tenants=${(u.allowed_tenants || []).join(",") || "*"}`;
      card.appendChild(body);

      const row = document.createElement("div");
      row.className = "evRow";
      const editBtn = document.createElement("button");
      editBtn.className = "evBtn";
      editBtn.textContent = "编辑";
      editBtn.addEventListener("click", () => {
        $("userEditUsername").value = u.username || "";
        $("userEditDisplay").value = u.display_name || "";
        $("userEditPassword").value = "";
        $("userEditTenants").value = (u.allowed_tenants || []).join(",");
        $("userEditDisabled").checked = !!u.disabled;
        applyRolesToForm(u.roles || []);
      });
      row.appendChild(editBtn);

      const toggleBtn = document.createElement("button");
      toggleBtn.className = "evBtn";
      toggleBtn.textContent = u.disabled ? "启用" : "禁用";
      toggleBtn.addEventListener("click", async () => {
        await upsertUser({
          username: u.username,
          display_name: u.display_name || "",
          roles: u.roles || [],
          allowed_tenants: u.allowed_tenants || ["*"],
          disabled: !u.disabled
        });
        await refreshUserList();
      });
      row.appendChild(toggleBtn);
      card.appendChild(row);

      list.appendChild(card);
    }
  } catch (err) {
    status.textContent = `加载失败：${String(err?.body?.error || err?.status || err)}`;
  }
}

async function upsertUser(payload) {
  if (!api.enabled) return;
  const username = String(payload.username || "").trim();
  if (!username) {
    $("userManagerStatus").textContent = "用户名不能为空。";
    return;
  }
  const res = await apiFetchJson(`/api/users/${encodeURIComponent(username)}`, { method: "PUT", body: JSON.stringify(payload) });
  addAudit("user_upserted", { username, roles: payload.roles || [], disabled: payload.disabled || false });
  return res;
}

function clearUserForm() {
  $("userEditUsername").value = "";
  $("userEditDisplay").value = "";
  $("userEditPassword").value = "";
  $("userEditTenants").value = "*";
  $("userEditDisabled").checked = false;
  applyRolesToForm(["ra_manager"]);
  $("userManagerStatus").textContent = "";
}

async function loadHealthStatus() {
  const pre = $("healthText");
  if (!pre) return;
  if (!api.enabled) {
    pre.textContent = "当前为纯前端模式：未检测到服务器。请使用 LAN 产品模式启动。";
    if ($("healthSummary")) $("healthSummary").innerHTML = "";
    if ($("healthWarnings")) {
      $("healthWarnings").textContent = "";
      $("healthWarnings").style.display = "none";
    }
    return;
  }
  pre.textContent = "加载中…";
  try {
    const detail = await apiFetchJson("/api/health/detail", { method: "GET" });
    pre.textContent = JSON.stringify(detail, null, 2);
    renderHealthSummary(detail);
  } catch (err) {
    pre.textContent = `读取失败：${String(err?.body?.error || err?.status || err)}`;
    if ($("healthSummary")) $("healthSummary").innerHTML = "";
    if ($("healthWarnings")) {
      $("healthWarnings").textContent = "";
      $("healthWarnings").style.display = "none";
    }
  }
}

function openHealthDialog() {
  const dlg = $("healthDialog");
  if (!dlg) return;
  dlg.showModal();
  loadHealthStatus().catch(() => {});
}

function renderHealthSummary(detail) {
  const wrap = $("healthSummary");
  const warn = $("healthWarnings");
  if (!wrap || !warn) return;
  wrap.innerHTML = "";
  warn.textContent = "";
  warn.style.display = "none";

  if (!detail || typeof detail !== "object") return;

  const server = detail.server || {};
  const storage = detail.storage || {};
  const reqbank = detail.reqbank || {};
  const users = detail.users || {};
  const tenants = detail.tenants || {};
  const backup = detail.backup || {};
  const security = detail.security || {};
  const audit = detail.audit || {};
  const llm = detail.llm || {};
  const metrics = detail.metrics || {};

  wrap.appendChild(pill(`server v=${server.version || "?"}`, "ok"));
  wrap.appendChild(pill(`auth=${server.auth_enabled ? "on" : "off"}`, server.auth_enabled ? "ok" : "warn"));
  wrap.appendChild(pill(`users=${Number.isFinite(users.count) ? users.count : "?"}`));
  wrap.appendChild(pill(`tenants=${Number.isFinite(tenants.count) ? tenants.count : "?"}`));
  wrap.appendChild(pill(`reqbank=${reqbank.source || "?"}`));
  if (Number.isFinite(audit.max_files) || Number.isFinite(audit.max_bytes)) {
    const parts = [];
    if (Number.isFinite(audit.max_files)) parts.push(`${audit.max_files} files`);
    if (Number.isFinite(audit.max_bytes)) parts.push(formatBytes(audit.max_bytes));
    wrap.appendChild(pill(`audit=${parts.join("/")}`));
  }
  wrap.appendChild(pill(`backup=${backup.enabled ? "on" : "off"}`, backup.enabled ? "ok" : "warn"));
  if (llm.mode) wrap.appendChild(pill(`llm=${llm.mode}${llm.model ? `/${llm.model}` : ""}`, llm.mode === "mock" ? "warn" : "ok"));
  if (Number.isFinite(metrics.requests_total)) wrap.appendChild(pill(`req=${metrics.requests_total}`));
  if (Number.isFinite(metrics.errors_total)) wrap.appendChild(pill(`err=${metrics.errors_total}`, metrics.errors_total > 0 ? "warn" : "ok"));
  if (Number.isFinite(metrics.latency_ms?.p95)) wrap.appendChild(pill(`p95=${metrics.latency_ms.p95}ms`));

  const warnings = [];
  if (storage.storage_writable === false) warnings.push("存储目录不可写（storage）。");
  if (storage.sessions_writable === false) warnings.push("会话目录不可写（sessions）。");
  if (storage.backup_writable === false) warnings.push("备份目录不可写（backups）。");
  if (security.session_secret_default) warnings.push("Session Secret 仍为默认值，请立即修改。");
  if (backup.enabled && Number.isFinite(backup.total_files) && backup.total_files === 0) {
    warnings.push("自动备份已开启但尚未生成备份文件。");
  }
  if (!backup.enabled) warnings.push("自动备份未开启。");
  if (server.auth_enabled === false) warnings.push("认证已关闭（auth=off）。");
  if (llm.mode === "http" && !llm.endpoint) warnings.push("LLM 模式为 http，但未配置 endpoint。");
  if (Number.isFinite(audit.max_files) && audit.max_files < 2) warnings.push("审计保留文件数过少，建议至少保留 2 份以上。");

  if (warnings.length > 0) {
    warn.style.display = "block";
    for (const w of warnings) {
      const line = document.createElement("div");
      line.textContent = `• ${w}`;
      warn.appendChild(line);
    }
  }
}

async function exportMetricsSnapshot() {
  if (!api.enabled) {
    alert("当前为纯前端模式，无法获取服务器指标。");
    return;
  }
  const res = await apiFetchJson("/api/metrics", { method: "GET" });
  const payload = res?.metrics ? res : { ok: true, metrics: res };
  downloadText(`metrics_${Date.now()}.json`, JSON.stringify(payload, null, 2), "application/json");
  addAudit("metrics_exported", { tenant_id: state.selectedTenant?.tenant_id || null });
}

async function exportDeliveryManifest() {
  if (!api.enabled) {
    alert("当前为纯前端模式，无法导出交付清单。请使用 LAN 产品模式启动。");
    return;
  }
  try {
    window.location.href = appUrl("/api/export/delivery-manifest");
    addAudit("delivery_manifest_export_requested", { tenant_id: state.selectedTenant?.tenant_id || null });
  } catch {
    // ignore
  }
}

function formatBackupList(res, highlightFile = null) {
  const files = Array.isArray(res?.files) ? res.files : [];
  const total = Number.isFinite(res?.total) ? res.total : files.length;
  const lines = [];
  if (highlightFile) lines.push(`last_created=${highlightFile}`);
  lines.push(`total=${total}`);
  lines.push("");
  if (files.length === 0) {
    lines.push("（暂无备份文件）");
  } else {
    for (const f of files.slice(0, 20)) lines.push(`- ${f}`);
    if (files.length > 20) lines.push(`- … (${files.length - 20} more)`);
  }
  return lines.join("\n");
}

function backupTimestampLabel(filename) {
  const name = String(filename || "");
  const raw = name.replace(/^server_backup_/, "").replace(/\.json$/i, "");
  if (raw.length < 15 || raw[8] !== "T") return null;
  const y = raw.slice(0, 4);
  const m = raw.slice(4, 6);
  const d = raw.slice(6, 8);
  const hh = raw.slice(9, 11);
  const mm = raw.slice(11, 13);
  const ss = raw.slice(13, 15);
  const iso = `${y}-${m}-${d}T${hh}:${mm}:${ss}Z`;
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toLocaleString();
}

function downloadBackupFile(filename) {
  const name = String(filename || "").trim();
  if (!name) return;
  const url = appUrl(`/api/backup/download/${encodeURIComponent(name)}`);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function renderBackupList(files = [], highlightFile = null) {
  const list = $("backupList");
  if (!list) return;
  list.innerHTML = "";
  const items = Array.isArray(files) ? files : [];
  if (items.length === 0) {
    const card = document.createElement("div");
    card.className = "card";
    card.textContent = "暂无备份文件。";
    list.appendChild(card);
    return;
  }
  for (const f of items.slice(0, 20)) {
    const card = document.createElement("div");
    card.className = "card";

    const top = document.createElement("div");
    top.className = "cardTop";
    const title = document.createElement("div");
    title.className = "cardTitle";
    title.textContent = f;
    const pill = document.createElement("div");
    pill.className = `pill ${highlightFile && f === highlightFile ? "ok" : ""}`;
    pill.textContent = highlightFile && f === highlightFile ? "最新" : "备份";
    top.appendChild(title);
    top.appendChild(pill);
    card.appendChild(top);

    const body = document.createElement("div");
    body.className = "cardBody";
    const ts = backupTimestampLabel(f);
    body.textContent = ts ? `创建时间：${ts}` : "创建时间：未知";
    card.appendChild(body);

    const row = document.createElement("div");
    row.className = "evRow";
    const dl = document.createElement("button");
    dl.className = "evBtn";
    dl.textContent = "下载";
    dl.addEventListener("click", () => downloadBackupFile(f));
    row.appendChild(dl);
    card.appendChild(row);

    list.appendChild(card);
  }
}

async function loadBackupList(highlightFile = null) {
  const pre = $("backupText");
  const list = $("backupList");
  if (!pre) return;
  if (!api.enabled) {
    pre.textContent = "当前为纯前端模式：未检测到服务器。";
    if (list) list.innerHTML = "";
    return;
  }
  if (!canManageBackupServer()) {
    pre.textContent = "当前账号无备份权限。";
    if (list) list.innerHTML = "";
    return;
  }
  pre.textContent = "加载中…";
  try {
    const res = await apiFetchJson("/api/backup/list", { method: "GET" });
    pre.textContent = formatBackupList(res, highlightFile);
    renderBackupList(res?.files || [], highlightFile);
  } catch (err) {
    pre.textContent = `读取失败：${String(err?.body?.error || err?.status || err)}`;
    if (list) list.innerHTML = "";
  }
}

function openBackupDialog() {
  const dlg = $("backupDialog");
  if (!dlg) return;
  dlg.showModal();
  loadBackupList().catch(() => {});
}

async function runBackupNow() {
  if (!api.enabled) {
    alert("当前为纯前端模式：未检测到服务器。");
    return;
  }
  if (!canManageBackupServer()) {
    alert("当前账号无备份权限。");
    return;
  }
  const pre = $("backupText");
  if (pre) pre.textContent = "创建中…";
  try {
    const res = await apiFetchJson("/api/backup/run", { method: "POST", body: JSON.stringify({}) });
    addAudit("backup_created", { file: res?.file || null });
    await loadBackupList(res?.file || null);
    await loadHealthStatus();
  } catch (err) {
    if (pre) pre.textContent = `备份失败：${String(err?.body?.error || err?.status || err)}`;
    else alert(`备份失败：${String(err?.body?.error || err?.status || err)}`);
  }
}

function generateConfigJson() {
  const cfg = {
    host: ($("cfgHost").value || "0.0.0.0").trim(),
    port: Number(($("cfgPort").value || "8081").trim()),
    authEnabled: ($("cfgAuth").value || "1").trim(),
    sessionSecret: ($("cfgSessionSecret").value || "").trim(),
    productName: ($("cfgProductName").value || "法规符合性审阅助手").trim(),
    tenantsFile: ($("cfgTenantsFile").value || "data/tenants.json").trim(),
    serverAuditMaxBytes: Number(($("cfgAuditBytes").value || "10485760").trim()),
    serverAuditMaxFiles: Number(($("cfgAuditFiles").value || "8").trim()),
    autoBackupEnabled: ($("cfgBackupEnabled").value || "1").trim(),
    autoBackupIntervalMinutes: Number(($("cfgBackupMinutes").value || "60").trim()),
    autoBackupMaxFiles: Number(($("cfgBackupMaxFiles").value || "24").trim())
  };
  $("cfgOutput").textContent = JSON.stringify(cfg, null, 2);
  return cfg;
}

function openConfigWizard() {
  const dlg = $("configWizardDialog");
  if (!dlg) return;
  $("cfgHost").value = "0.0.0.0";
  $("cfgPort").value = "8081";
  $("cfgProductName").value = api.product_name || "法规符合性审阅助手";
  $("cfgSessionSecret").value = "";
  $("cfgTenantsFile").value = "data/tenants.json";
  $("cfgAuth").value = api.auth_required ? "1" : "1";
  $("cfgAuditFiles").value = "8";
  $("cfgAuditBytes").value = "10485760";
  $("cfgBackupEnabled").value = "1";
  $("cfgBackupMinutes").value = "60";
  $("cfgBackupMaxFiles").value = "24";
  $("cfgOutput").textContent = "";
  dlg.showModal();
}

function downloadText(filename, text, mime = "text/plain") {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function filenameFromDisposition(header) {
  if (!header) return null;
  const match = /filename=\"?([^\";]+)\"?/i.exec(header);
  if (!match) return null;
  return match[1];
}

async function sha256HexOrNull(text) {
  if (!globalThis.crypto?.subtle) return null;
  return await sha256Hex(text);
}

function exportContentMode() {
  return $("exportContentMode")?.value || "redacted";
}

function setUiPref(key, value) {
  state.ui_prefs = state.ui_prefs || {};
  if (value === null || value === undefined || value === "") delete state.ui_prefs[key];
  else state.ui_prefs[key] = value;
  saveTenantState();
}

function applyUiPrefsToControls() {
  const fwId = state.ui_prefs?.selected_framework_id;
  if (fwId && state.frameworks?.some((f) => f.id === fwId) && $("frameworkSelect")) {
    $("frameworkSelect").value = fwId;
    state.selectedFramework = state.frameworks.find((x) => x.id === fwId);
  }

  const pkgId = state.ui_prefs?.selected_package_id;
  if (pkgId && state.packages?.some((p) => p.package_id === pkgId) && $("packageSelect")) {
    $("packageSelect").value = pkgId;
    state.selectedPackage = state.packages.find((x) => x.package_id === pkgId);
  }

  const strict = state.ui_prefs?.strict_mode;
  if (strict && $("strictMode")) $("strictMode").value = strict;

  const cm = state.ui_prefs?.export_content_mode;
  if (cm && $("exportContentMode")) $("exportContentMode").value = cm;
}

function canExportFull() {
  return state.role === "ra_manager" || state.role === "qa_manager";
}

function onExportContentModeChange() {
  const sel = $("exportContentMode");
  if (!sel) return;
  const next = sel.value;

  if (next === "full" && !canExportFull()) {
    sel.value = "redacted";
    addAudit("export_content_mode_denied", { requested: "full", role: state.role });
    alert("当前角色不允许选择“原文导出”：仅 ra_manager / qa_manager。");
    return;
  }

  if (next === "full") {
    const ok = confirm("确认开启“原文（敏感）”导出？这可能包含敏感信息，建议仅在受控环境使用。");
    if (!ok) {
      sel.value = "redacted";
      addAudit("export_content_mode_changed", { mode: "redacted", canceled_full: true });
      return;
    }
  }

  addAudit("export_content_mode_changed", { mode: sel.value });
  renderExportBanner();
  setUiPref("export_content_mode", exportContentMode());
}

function renderExportBanner() {
  const el = $("exportBanner");
  if (!el) return;
  const mode = exportContentMode();
  // Keep UI clean: hide banner in default mode.
  el.classList.toggle("hidden", mode === "redacted");
  el.classList.toggle("danger", mode === "full");
  if (mode === "metadata") {
    el.textContent = "export_content_mode=metadata（仅元数据）：导出不包含文本细节（notes/detail/excerpt）。";
    return;
  }
  if (mode === "redacted") {
    el.textContent = "export_content_mode=redacted（脱敏）：导出会对文本细节做简单脱敏处理。";
    return;
  }
  el.textContent = "export_content_mode=full（原文/敏感）：导出可能包含敏感信息，请仅在受控环境使用。";
}

function redactText(text) {
  // Simple redaction. Not a compliance-grade DLP solution.
  let t = String(text || "");
  t = t.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]");
  t = t.replace(/\b(\+?\d[\d\s-]{7,}\d)\b/g, "[REDACTED_PHONE]");
  t = t.replace(/\b\d{15,}\b/g, "[REDACTED_ID]");
  return t;
}

function exportSafeText(text) {
  const mode = exportContentMode();
  if (mode === "metadata") return null;
  if (mode === "redacted") return redactText(text);
  return String(text ?? "");
}

function actionItemsForExport() {
  return (state.action_items || []).map((a) => ({
    ...a,
    notes: exportSafeText(a.notes || "")
  }));
}

function buildMatrixCsvText() {
  if (!state.review) return null;
  const rows = state.review.coverage_rows || [];
  const filtered = applyMatrixFilters(rows);

  const headers = [
    "checkpoint_id",
    "title",
    "severity",
    "status",
    "reason",
    "evidence_1",
    "evidence_2",
    "evidence_3"
  ];
  const lines = [headers.join(",")];

  for (const r of filtered) {
    const evs = (r.evidence || []).map((e) => {
      const ver = e.version || "n/a";
      const status = e.status || "n/a";
      const anchor = e.anchor_hint ? `#${e.anchor_hint}` : "";
      return `${e.doc_id}@${ver}(${status})${anchor}`;
    });
    while (evs.length < 3) evs.push("");
    const row = [
      r.checkpoint_id,
      r.title,
      r.severity,
      r.status,
      r.reason || "",
      evs[0],
      evs[1],
      evs[2]
    ].map(csvEscape);
    lines.push(row.join(","));
  }

  return lines.join("\n");
}

function buildActionsCsvText() {
  if (!state.review) return null;
  const headers = ["checkpoint_id", "title", "severity", "status", "owner_role", "notes"];
  const lines = [headers.join(",")];

  for (const a of actionItemsForExport() || []) {
    const row = [a.checkpoint_id, a.title, a.severity, a.status, a.owner_role, a.notes || ""].map(csvEscape);
    lines.push(row.join(","));
  }
  return lines.join("\n");
}

function buildCompatibilityCsvText() {
  const rows = computeCompatibilityRows();
  const headers = [
    "tenant_id",
    "framework_id",
    "req_mode",
    "req_version",
    "strict_mode",
    "evidence_type",
    "needed",
    "explicit_mapping",
    "status",
    "reason",
    "mapped_doc_types",
    "docs",
    "effective_count"
  ];
  const strict = $("strictMode")?.value === "strict";
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const fw = state.selectedFramework?.id || "no_framework";
  const reqVer = getReqBankVersion();

  const lines = [headers.join(",")];
  for (const r of rows) {
    const docs = (r.docs || []).map((d) => `${d.doc_id}@${d.version}(${d.status})`).join(" | ");
    const line = [
      tid,
      fw,
      state.req_mode,
      reqVer,
      strict ? "strict" : "assistive",
      r.evidence_type,
      r.needed ? "yes" : "no",
      r.explicit_mapping ? "yes" : "no",
      r.status,
      r.reason,
      (r.mapped_doc_types || []).join(" | "),
      docs,
      String((r.effective || []).length)
    ].map(csvEscape);
    lines.push(line.join(","));
  }

  return lines.join("\n");
}

function evidenceDocsForExport() {
  const mode = exportContentMode();
  const docs = deepClone(evidenceDocs());
  for (const d of docs) {
    if (mode === "metadata") {
      delete d.excerpt;
      d.excerpt_redacted = true;
      continue;
    }
    if (mode === "redacted") {
      d.excerpt = redactText(d.excerpt || "").slice(0, 8000);
      d.excerpt_redacted = true;
      continue;
    }
    // full
    d.excerpt = String(d.excerpt || "").slice(0, 12000);
    d.excerpt_redacted = false;
  }
  return docs;
}

function shortHash(h) {
  if (!h || typeof h !== "string") return String(h);
  return `${h.slice(0, 10)}…${h.slice(-6)}`;
}

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "0B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = n;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  const fixed = val >= 10 || idx === 0 ? 0 : 1;
  return `${val.toFixed(fixed)}${units[idx]}`;
}

function addAudit(event, details = {}) {
  const entry = { ts: nowIso(), event, details: { tenant_id: state.selectedTenant?.tenant_id || null, ...details } };
  const prev = state.audit_chain_last || "GENESIS";
  const payload = JSON.stringify({ prev, entry });
  Promise.resolve()
    .then(() => (globalThis.crypto?.subtle ? sha256Hex(payload) : `no_crypto_${Date.now()}`))
    .then((h) => {
      entry.chain_prev = prev;
      entry.chain_hash = h;
      state.audit_chain_last = h;
      state.audit.unshift(entry);
      renderAudit();
      saveTenantState();
    })
    .catch(() => {
      state.audit.unshift(entry);
      renderAudit();
      saveTenantState();
    });
}

function setSelectOptions(selectEl, items, getValue, getLabel) {
  selectEl.innerHTML = "";
  for (const item of items) {
    const opt = document.createElement("option");
    opt.value = getValue(item);
    opt.textContent = getLabel(item);
    selectEl.appendChild(opt);
  }
}

async function loadJson(path) {
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to load ${path}: ${res.status}`);
  return await res.json();
}

function currentTenantMapping() {
  const tid = state.selectedTenant?.tenant_id;
  if (!tid) return null;
  return resolveTenantMapping(tid);
}

function mergeMappingObjects(base, override) {
  const out = deepClone(base || {});
  const o = override || {};
  const mergeMap = (key) => {
    out[key] = out[key] && typeof out[key] === "object" ? deepClone(out[key]) : {};
    const src = o[key] && typeof o[key] === "object" ? o[key] : {};
    for (const [k, v] of Object.entries(src)) out[key][k] = deepClone(v);
  };
  mergeMap("evidence_type_map");
  mergeMap("qms_action_map");
  return { ...out, ...deepClone(o), evidence_type_map: out.evidence_type_map, qms_action_map: out.qms_action_map };
}

function resolveTenantMapping(tid) {
  const mapping = state.tenant_mappings?.[tid] || null;
  if (!mapping) return null;
  const baseId = mapping.base_mapping_id || null;
  const shared = state.tenant_mappings?.[baseId] || state.tenant_mappings?.["_shared"] || null;
  if (!shared) return mapping;
  return mergeMappingObjects(shared, mapping);
}

function mappedDocTypesForEvidenceTypes(evidenceTypes) {
  const mapping = currentTenantMapping();
  const m = mapping?.evidence_type_map || {};
  const set = new Set();
  for (const t of evidenceTypes || []) {
    const mapped = m[t] || [t];
    for (const dt of mapped) set.add(dt);
  }
  return Array.from(set);
}

function hasExplicitMappingForEvidenceType(evidenceType) {
  const mapping = currentTenantMapping();
  const m = mapping?.evidence_type_map || {};
  return Array.isArray(m?.[evidenceType]) && m[evidenceType].length > 0;
}

function isDocControlDoc(doc) {
  if (!doc) return false;
  const dt = doc.doc_type;
  if (!dt) return false;
  const allowed = mappedDocTypesForEvidenceTypes(["doc_control"]);
  return allowed.includes(dt);
}

function tenantEvidenceTypes() {
  const mapping = currentTenantMapping();
  const keys = Object.keys(mapping?.evidence_type_map || {});
  return keys.sort();
}

function neededEvidenceTypesForCurrentFramework() {
  const ver = getReqBankVersion();
  const cps = currentCheckpoints(ver);
  const set = new Set();
  for (const cp of cps) for (const t of cp.evidence_types || []) set.add(t);
  return Array.from(set).sort();
}

function evidenceDocsByDocTypes(docTypes) {
  const set = new Set(docTypes || []);
  return evidenceDocs().filter((d) => set.has(d.doc_type));
}

function computeCompatibilityRows() {
  const strict = $("strictMode")?.value === "strict";
  const onlyNeeded = $("compatOnlyNeeded")?.value !== "no";
  const needed = new Set(neededEvidenceTypesForCurrentFramework());
  const mappingTypes = tenantEvidenceTypes();
  const all = new Set([...mappingTypes, ...Array.from(needed)]);
  const allTypes = Array.from(all).sort();
  const types = onlyNeeded ? allTypes.filter((t) => needed.has(t)) : allTypes;

  const rows = [];
  for (const t of types) {
    const explicit = hasExplicitMappingForEvidenceType(t);
    const mappedDocTypes = mappedDocTypesForEvidenceTypes([t]);
    const docs = evidenceDocsByDocTypes(mappedDocTypes);
    const effective = docs.filter((d) => d.status === "effective");

    let status = "ok";
    let reason = explicit ? "OK" : "映射缺失（fallback=同名doc_type）";
    if (docs.length === 0) {
      status = "missing";
      reason = explicit ? "未命中任何证据" : "未命中任何证据（映射缺失，fallback=同名doc_type）";
    } else if (strict && effective.length === 0) {
      status = "draft_only";
      reason = "仅draft，严格模式不可用于结论";
    }

    rows.push({
      evidence_type: t,
      needed: needed.has(t),
      explicit_mapping: explicit,
      mapped_doc_types: mappedDocTypes,
      docs,
      effective,
      status,
      reason
    });
  }
  return rows;
}

function renderCompatibilitySummary(rows) {
  const ok = rows.filter((r) => r.status === "ok").length;
  const draftOnly = rows.filter((r) => r.status === "draft_only").length;
  const missing = rows.filter((r) => r.status === "missing").length;
  const needMapping = rows.filter((r) => r.status === "ok" && !r.explicit_mapping).length;

  if ($("compatSumOk")) $("compatSumOk").textContent = `OK：${ok}`;
  if ($("compatSumDraftOnly")) $("compatSumDraftOnly").textContent = `草稿阻断：${draftOnly}`;
  if ($("compatSumMissing")) $("compatSumMissing").textContent = `缺失：${missing}`;
  if ($("compatSumNeedMapping")) $("compatSumNeedMapping").textContent = `可用(需映射)：${needMapping}`;
}

function renderCompatibility() {
  const list = $("compatList");
  if (!list) return;
  list.innerHTML = "";

  const rows = computeCompatibilityRows();
  if (rows.length === 0) {
    const card = document.createElement("div");
    card.className = "card";
    card.textContent = "当前租户没有配置 evidence_type_map（或为空）。";
    list.appendChild(card);
    return;
  }

  renderCompatibilitySummary(rows);

  for (const r of rows) {
    const sev = r.needed ? "high" : "low";

    const card = document.createElement("div");
    card.className = "card";

    const top = document.createElement("div");
    top.className = "cardTop";
    const title = document.createElement("div");
    title.className = "cardTitle";
    title.textContent = `evidence_type: ${r.evidence_type}${r.needed ? "（needed）" : ""}`;
    const pill = document.createElement("div");
    const ok = r.status === "ok";
    const warn = ok && !r.explicit_mapping;
    pill.className = `pill ${ok && !warn ? "" : sev === "high" ? "bad" : "warn"}`;
    pill.textContent = ok ? (warn ? "可用(需映射)" : "OK") : r.status === "draft_only" ? "草稿阻断" : "缺失";
    top.appendChild(title);
    top.appendChild(pill);
    card.appendChild(top);

    const body = document.createElement("div");
    body.className = "cardBody";
    const lines = [];
    lines.push(`reason: ${r.reason}`);
    lines.push(`mapped_doc_type: ${r.mapped_doc_types.join(", ") || "n/a"}`);
    lines.push(
      `docs: ${r.docs.map((d) => `${d.doc_id}@${d.version}(${d.status})`).join(" , ") || "none"}`
    );
    lines.push(`effective_count: ${r.effective.length}`);
    body.textContent = lines.join("\n");
    card.appendChild(body);

    const row = document.createElement("div");
    row.className = "evRow";
    if (r.docs[0]) {
      const btn = document.createElement("button");
      btn.className = r.docs[0].status === "effective" ? "evBtn" : "evBtn blocked";
      btn.textContent = "打开首个证据";
      btn.addEventListener("click", () => openDoc(r.docs[0].doc_id));
      row.appendChild(btn);
    }
    card.appendChild(row);

    list.appendChild(card);
  }
}

function exportCompatibilityCsv() {
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const fw = state.selectedFramework?.id || "no_framework";
  const text = buildCompatibilityCsvText();
  downloadText(`compat_${tid}_${fw}_${Date.now()}.csv`, text, "text/csv");
  addAudit("compat_csv_exported", { tenant_id: tid, framework: fw, rows: computeCompatibilityRows().length });
}

function exportSupportBundle() {
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const fw = state.selectedFramework?.id || null;
  const bundle = {
    exported_at: nowIso(),
    tenant: state.selectedTenant ? { tenant_id: state.selectedTenant.tenant_id, name: state.selectedTenant.name } : null,
    connectors: state.selectedTenant?.connectors || null,
    tenant_mapping: currentTenantMapping(),
    templates: deepClone(state.templates || []).slice(0, 50),
    template_prefs: deepClone(state.template_prefs || {}),
    export_policy: { content_mode: exportContentMode() },
    runtime: {
      user_agent: navigator.userAgent,
      strict_mode: $("strictMode")?.value || null,
      req_mode: state.req_mode,
      req_version_effective: getReqBankVersion(),
      framework_id: fw,
      package_id: state.selectedPackage?.package_id || null,
      package_version: state.selectedPackage?.version || null
    },
    stats: {
      evidence_docs: evidenceDocs().length,
      effective_docs: approvedEvidenceDocs().length,
      action_items: state.action_items.length,
      history: state.review_history.length,
      audit_events: state.audit.length
    },
    last_review: state.review
      ? { review_id: state.review.review_id, status: state.review.status, gaps: (state.review.gaps || []).length }
      : null,
    action_items: actionItemsForExport(),
    latest_scan: (state.scan_findings || []).map((f) => ({
      severity: f.severity,
      code: f.code,
      title: f.title,
      detail: exportSafeText(f.detail || ""),
      doc_id: f.doc_id || null,
      checkpoint_id: f.checkpoint_id || null
    })),
    compat_rows: computeCompatibilityRows().map((r) => ({
      evidence_type: r.evidence_type,
      needed: r.needed,
      explicit_mapping: r.explicit_mapping,
      status: r.status,
      reason: r.reason,
      mapped_doc_types: r.mapped_doc_types
    })),
    mapping_recommendations: computeMappingRecommendations(),
    reqbank_governance: fw ? { framework_id: fw, ...(state.req_gov[fw] || {}) } : null,
    reqbank_diff: state.req_diff,
    run_diff: state.run_diff,
    audit_chain_last_hash: state.audit_chain_last
  };

  downloadText(`support-bundle_${tid}_${Date.now()}.json`, JSON.stringify(bundle, null, 2), "application/json");
  addAudit("support_bundle_exported", { tenant_id: tid });
}

async function exportDeliveryPack() {
    if (!state.review) {
      alert("请先生成一次审阅结果。");
      return;
    }
    if (state.review.status !== "signed") {
      alert("交付包用于对外/跨部门交付：请先签发（已签发）再导出。");
      return;
    }
    const deliveryPolicy = state.docgen?.prefs?.delivery_rules || {};
    if (deliveryPolicy.require_bundle_approved) {
      const bundleId = state.docgen?.prefs?.selected_bundle_id || null;
      const bundle = bundleId ? (state.docgen?.doc_bundles || []).find((b) => b.bundle_id === bundleId) : null;
      if (!bundle || bundle.status !== "approved") {
        alert("交付包导出已阻止：当前产品级文档包未批准。请先完成包审批。");
        addAudit("delivery_pack_blocked", { reason: "bundle_not_approved", bundle_id: bundleId || null });
        return;
      }
    }
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const fw = state.selectedFramework?.id || "no_framework";
  const docgenInstances = Array.isArray(state.docgen?.doc_instances) ? state.docgen.doc_instances : [];
  const latestDocgen =
    docgenInstances.length > 0
      ? docgenInstances.slice().sort((a, b) => new Date(b.updated_at || 0) - new Date(a.updated_at || 0))[0]
      : null;

  const pack = {
    exported_at: nowIso(),
    export_policy: { content_mode: exportContentMode() },
    tenant: state.selectedTenant ? { tenant_id: state.selectedTenant.tenant_id, name: state.selectedTenant.name } : null,
    connectors: state.selectedTenant?.connectors || null,
    tenant_mapping: currentTenantMapping(),
    mapping_recommendations: computeMappingRecommendations(),
    templates: deepClone(state.templates || []).slice(0, 50),
    template_prefs: deepClone(state.template_prefs || {}),
    context: {
      framework: state.selectedFramework ? { id: state.selectedFramework.id, name: state.selectedFramework.name } : null,
      requirement_bank: { mode: state.req_mode, version: getReqBankVersion() },
      evidence_package: state.selectedPackage
        ? { id: state.selectedPackage.package_id, name: state.selectedPackage.name, version: state.selectedPackage.version }
        : null
    },
    review: state.review,
    action_items: actionItemsForExport(),
    report_md: buildReportMarkdownText(),
    matrix_csv: buildMatrixCsvText(),
    actions_csv: buildActionsCsvText(),
    compat_csv: buildCompatibilityCsvText(),
    latest_scan: (state.scan_findings || []).map((f) => ({
      severity: f.severity,
      code: f.code,
      title: f.title,
      detail: exportSafeText(f.detail || ""),
      doc_id: f.doc_id || null,
      checkpoint_id: f.checkpoint_id || null
    })),
    docgen: state.docgen
      ? {
          doc_instances_count: docgenInstances.length,
          latest_instance: latestDocgen
            ? {
                doc_instance_id: latestDocgen.doc_instance_id,
                title: latestDocgen.title,
                version: latestDocgen.version,
                status: latestDocgen.status,
                updated_at: latestDocgen.updated_at,
                quality_score: latestDocgen.quality_score,
                quality_grade: latestDocgen.quality_grade
              }
            : null,
          approval_roles_required: state.docgen.prefs?.approval_roles || [],
          delivery_threshold: state.docgen.prefs?.delivery_threshold ?? 85
        }
      : null,
    support_bundle_meta: {
      audit_chain_last_hash: state.audit_chain_last,
      reqbank_diff: state.req_diff,
      run_diff: state.run_diff,
      review_history_len: state.review_history.length
    }
  };

  const txt = JSON.stringify(pack, null, 2);
  const integrity = await sha256HexOrNull(txt);
  const wrapped = JSON.stringify({ version: "v1", integrity_sha256: integrity, pack }, null, 2);
  downloadText(`delivery-pack_${tid}_${fw}_${Date.now()}.json`, wrapped, "application/json");
  addAudit("delivery_pack_exported", { tenant_id: tid, framework: fw, integrity: integrity ? shortHash(integrity) : null });
}

function renderLocalEvidenceTypeOptions() {
  const sel = $("localEvidenceType");
  if (!sel) return;
  const types = tenantEvidenceTypes();
  setSelectOptions(sel, types, (x) => x, (x) => x);
  if (types.length > 0) sel.value = types[0];
}

function newTemplateId() {
  return `TPL-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 6)}`.toUpperCase();
}

const TEMPLATE_VERSION_RE = /^\d+\.\d+(?:\.\d+)?$/;
const TEMPLATE_KEY_RE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/;
const TEMPLATE_STATUS_SET = new Set(["draft", "approved", "retired"]);
const DICT_STATUS_SET = new Set(["draft", "approved", "retired"]);

function normalizeTemplateMeta(tpl) {
  if (!tpl || typeof tpl !== "object") return tpl;
  if (!tpl.status) tpl.status = "draft";
  if (!tpl.owner) tpl.owner = "";
  if (!Array.isArray(tpl.approvals)) tpl.approvals = [];
  if (!Array.isArray(tpl.change_log)) tpl.change_log = [];
  if (!("doc_type_id" in tpl)) tpl.doc_type_id = null;
  return tpl;
}

function bumpTemplateVersion(ver) {
  const v = String(ver || "").trim();
  if (!v) return "1.0";
  const parts = v.split(".").map((x) => Number(x));
  if (parts.length >= 2 && parts.every((n) => Number.isFinite(n))) {
    if (parts.length === 2) return `${parts[0]}.${parts[1] + 1}`;
    return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  }
  return `${v}.1`;
}

function validateTemplateShape(tpl) {
  if (!tpl || typeof tpl !== "object") return { ok: false, error: "template must be an object" };
  if (!tpl.template_id || typeof tpl.template_id !== "string") return { ok: false, error: "missing template_id" };
  if (!tpl.name || typeof tpl.name !== "string") return { ok: false, error: "missing name" };
  if (!tpl.version || typeof tpl.version !== "string") return { ok: false, error: "missing version" };
  if (!Array.isArray(tpl.sections)) return { ok: false, error: "sections must be array" };
  if (!Array.isArray(tpl.fields)) return { ok: false, error: "fields must be array" };
  for (const s of tpl.sections) {
    if (!s || typeof s !== "object") return { ok: false, error: "section must be object" };
    if (!s.title || typeof s.title !== "string") return { ok: false, error: "section.title required" };
  }
  for (const f of tpl.fields) {
    if (!f || typeof f !== "object") return { ok: false, error: "field must be object" };
    if (!f.label || typeof f.label !== "string") return { ok: false, error: "field.label required" };
  }
  return { ok: true };
}

function defaultTemplateSkeleton() {
  const ts = nowIso();
  return {
    template_id: newTemplateId(),
    name: "新模板",
    version: "1.0",
    created_at: ts,
    updated_at: ts,
    status: "draft",
    owner: "",
    approvals: [],
    change_log: [],
    doc_type_id: null,
    source: { kind: "manual" },
    sections: [
      { section_id: "S-1", title: "目的与范围", required: true, notes: "" },
      { section_id: "S-2", title: "产品与预期用途", required: true, notes: "" },
      { section_id: "S-3", title: "法规路径与适用标准清单", required: true, notes: "" },
      { section_id: "S-4", title: "风险管理与关键危害", required: true, notes: "" },
      { section_id: "S-5", title: "验证/确认与临床/性能证据", required: true, notes: "" },
      { section_id: "S-6", title: "标签/说明书与可追溯性", required: true, notes: "" },
      { section_id: "S-7", title: "变更与一致性说明", required: false, notes: "" }
    ],
    fields: [
      { field_id: "F-1", label: "产品名称", required: true, hint: "", example: "" },
      { field_id: "F-2", label: "型号/规格", required: false, hint: "", example: "" },
      { field_id: "F-3", label: "预期用途/适用范围", required: true, hint: "", example: "" },
      { field_id: "F-4", label: "适用人群/禁忌症", required: false, hint: "", example: "" },
      { field_id: "F-5", label: "版本/变更号", required: true, hint: "", example: "" }
    ]
  };
}

function currentTemplateId() {
  return state.template_prefs?.selected_template_id || null;
}

function currentTemplate() {
  const id = currentTemplateId();
  if (!id) return null;
  return (state.templates || []).find((t) => t && t.template_id === id) || null;
}

function setCurrentTemplate(id) {
  state.template_prefs = state.template_prefs || {};
  state.template_prefs.selected_template_id = id || null;
  saveTenantState();
  renderTemplateStudio();
}

function upsertTemplate(tpl) {
  normalizeTemplateMeta(tpl);
  state.templates = Array.isArray(state.templates) ? state.templates : [];
  const idx = state.templates.findIndex((t) => t && t.template_id === tpl.template_id);
  if (idx >= 0) state.templates[idx] = tpl;
  else state.templates.unshift(tpl);
  setCurrentTemplate(tpl.template_id);
  if (tpl.doc_type_id) {
    ensureDocgenState();
    const dt = state.docgen.doc_types.find((d) => d.doc_type_id === tpl.doc_type_id);
    if (dt) dt.template_id = tpl.template_id;
  }
  addAudit("template_saved", { template_id: tpl.template_id, name: tpl.name, version: tpl.version });
  renderDocgen();
}

function ensureDefaultTemplateIfEmpty() {
  state.templates = Array.isArray(state.templates) ? state.templates : [];
  if (state.templates.length > 0) return;
  const tpl = defaultTemplateSkeleton();
  tpl.name = "通用审评文档模板（示例）";
  tpl.source = { kind: "builtin" };
  normalizeTemplateMeta(tpl);
  state.templates = [tpl];
  state.template_prefs = state.template_prefs || {};
  state.template_prefs.selected_template_id = tpl.template_id;
  if (!isReadOnlyRole()) {
    saveTenantState();
    addAudit("template_seeded", { template_id: tpl.template_id, name: tpl.name });
  }
}

function renderExtractDocOptions() {
  const sels = [$("extractDocSelect"), $("docgenExtractDocSelect"), $("docgenRefDocSelect")].filter(Boolean);
  if (sels.length === 0) return;
  const docs = evidenceDocs().slice(0, 80).map((d) => ({ id: d.doc_id, title: `${d.doc_id} · ${d.title}` }));
  for (const sel of sels) {
    sel.innerHTML = "";
    for (const d of docs) {
      const opt = document.createElement("option");
      opt.value = d.id;
      opt.textContent = d.title;
      sel.appendChild(opt);
    }
    if (docs.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "（无证据文档）";
      sel.appendChild(opt);
    }
  }
}

function renderTemplateStudio() {
  const sel = $("templateSelect");
  const preview = $("templatePreview");
  if (!sel || !preview) return;

  const templates = Array.isArray(state.templates) ? state.templates : [];
  const currentId = currentTemplateId();
  sel.innerHTML = "";
  for (const t of templates) {
    if (!t || !t.template_id) continue;
    const opt = document.createElement("option");
    opt.value = t.template_id;
    opt.textContent = `${t.name} · v${t.version}`;
    sel.appendChild(opt);
  }
  if (templates.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "（暂无模板）";
    sel.appendChild(opt);
  }

  const next = currentId && templates.some((t) => t.template_id === currentId) ? currentId : templates[0]?.template_id || "";
  sel.value = next || "";
  if (next && next !== currentId) {
    state.template_prefs = state.template_prefs || {};
    state.template_prefs.selected_template_id = next;
    saveTenantState();
  }

  const tpl = currentTemplate();
  if (tpl) normalizeTemplateMeta(tpl);
  const sections = tpl?.sections?.length || 0;
  const fields = tpl?.fields?.length || 0;
  const src = tpl?.source?.kind ? `source=${tpl.source.kind}` : "source=n/a";
  const approvals = Array.isArray(tpl?.approvals) ? tpl.approvals : [];
  const statusText = tpl ? `status=${tpl.status || "draft"}${approvals.length ? ` · approvals=${approvals.length}` : ""}` : "status=n/a";
  const ownerText = tpl ? `owner=${tpl.owner || "n/a"}` : "owner=n/a";
  if ($("templateSumSections")) $("templateSumSections").textContent = `sections=${sections}`;
  if ($("templateSumFields")) $("templateSumFields").textContent = `fields=${fields}`;
  if ($("templateSumSource")) $("templateSumSource").textContent = src;
  if ($("templateSumStatus")) $("templateSumStatus").textContent = statusText;
  if ($("templateSumOwner")) $("templateSumOwner").textContent = ownerText;

  preview.textContent = tpl ? JSON.stringify(tpl, null, 2) : "（暂无模板。可点击“新建模板”或“从证据提取”。）";

  applyRoleGates();
  renderDocgen();
}

let _templateGovernTargetId = null;

function templateGovernanceSummary(tpl) {
  if (!tpl) return "";
  const approvals = Array.isArray(tpl.approvals) ? tpl.approvals : [];
  const lastApproval = approvals[0] || null;
  const changeLog = Array.isArray(tpl.change_log) ? tpl.change_log : [];
  const lastChange = changeLog[0] || null;
  const lines = [];
  lines.push(`模板状态：${tpl.status || "draft"}`);
  lines.push(`Owner：${tpl.owner || "n/a"}`);
  lines.push(`审批记录：${approvals.length}`);
  lines.push(`最近审批：${lastApproval ? `${lastApproval.decision} · ${lastApproval.name || "n/a"} · ${lastApproval.at || ""}` : "无"}`);
  lines.push(`最近变更：${lastChange ? `${lastChange.action || "update"} · ${lastChange.by || "n/a"} · ${lastChange.at || ""}` : "无"}`);
  return lines.join("\n");
}

function openTemplateGovernDialog() {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许执行模板治理。");
    return;
  }
  const tpl = currentTemplate();
  if (!tpl) {
    alert("未选择模板。");
    return;
  }
  normalizeTemplateMeta(tpl);
  const dlg = $("templateGovernDialog");
  if (!dlg) return;
  _templateGovernTargetId = tpl.template_id;
  $("templateGovernName").value = tpl.name || "";
  $("templateGovernVersion").value = tpl.version || "";
  $("templateGovernStatus").value = tpl.status || "draft";
  $("templateGovernOwner").value = tpl.owner || "";
  const profile = getDefaultSignProfile();
  $("templateGovernApprover").value = profile.name || api.user?.display_name || api.user?.username || "";
  const roleSel = $("templateGovernRole");
  if (roleSel) {
    const defaultRole = api.user?.roles && api.user.roles.length > 0 ? api.user.roles[0] : "qa_manager";
    roleSel.value = defaultRole;
  }
  $("templateGovernDept").value = profile.dept || "";
  $("templateGovernNote").value = "";
  const statusText = $("templateGovernStatusText");
  if (statusText) statusText.textContent = templateGovernanceSummary(tpl);
  dlg.showModal();
}

function submitTemplateGovernDialog() {
  if (isReadOnlyRole()) return;
  const statusText = $("templateGovernStatusText");
  const tid = _templateGovernTargetId || currentTemplateId();
  const tpl = (state.templates || []).find((t) => t?.template_id === tid) || currentTemplate();
  if (!tpl) {
    if (statusText) statusText.textContent = "未找到模板。";
    return;
  }
  normalizeTemplateMeta(tpl);
  const status = $("templateGovernStatus")?.value || "draft";
  const owner = $("templateGovernOwner")?.value?.trim() || "";
  const approver = $("templateGovernApprover")?.value?.trim() || "";
  const role = $("templateGovernRole")?.value || "";
  const dept = $("templateGovernDept")?.value?.trim() || "";
  const note = $("templateGovernNote")?.value?.trim() || "";
  if (status === "approved" && !approver) {
    if (statusText) statusText.textContent = "批准状态必须填写审批人姓名。";
    return;
  }
  const prevStatus = tpl.status || "draft";
  const prevOwner = tpl.owner || "";
  tpl.status = status;
  tpl.owner = owner;
  tpl.updated_at = nowIso();
  tpl.approvals = Array.isArray(tpl.approvals) ? tpl.approvals : [];
  tpl.change_log = Array.isArray(tpl.change_log) ? tpl.change_log : [];
  if (approver) {
    tpl.approvals.unshift({
      decision: status,
      name: approver,
      role,
      dept,
      note,
      at: nowIso()
    });
    if (status === "approved") {
      tpl.approved_at = nowIso();
      tpl.approved_by = approver;
    }
  }
  if (prevStatus !== status || prevOwner !== owner || note) {
    tpl.change_log.unshift({
      action: "govern",
      from_status: prevStatus,
      to_status: status,
      owner,
      by: approver || api.user?.display_name || api.user?.username || "",
      note,
      at: nowIso()
    });
  }
  upsertTemplate(tpl);
  addAudit("template_governed", { template_id: tpl.template_id, status, owner, approver });
  if (statusText) statusText.textContent = "已保存模板治理信息。";
  $("templateGovernDialog")?.close();
  _templateGovernTargetId = null;
}

function cloneTemplateAsNewVersion() {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许复制模板版本。");
    return;
  }
  const tpl = currentTemplate();
  if (!tpl) {
    alert("未选择模板。");
    return;
  }
  const nextVersion = prompt("请输入新版本号", bumpTemplateVersion(tpl.version));
  if (!nextVersion) return;
  const cloned = deepClone(tpl);
  cloned.template_id = newTemplateId();
  cloned.version = String(nextVersion).trim() || bumpTemplateVersion(tpl.version);
  cloned.status = "draft";
  cloned.approvals = [];
  cloned.change_log = [];
  cloned.created_at = nowIso();
  cloned.updated_at = nowIso();
  cloned.source = {
    kind: "clone",
    from_template_id: tpl.template_id,
    from_version: tpl.version,
    at: nowIso()
  };
  const by = api.user?.display_name || api.user?.username || "";
  cloned.change_log.unshift({
    action: "cloned_from",
    from_template_id: tpl.template_id,
    from_version: tpl.version,
    by,
    at: nowIso()
  });
  upsertTemplate(cloned);
  addAudit("template_cloned", { from: tpl.template_id, to: cloned.template_id, version: cloned.version });
  alert(`已复制为新版本：${cloned.version}`);
}

function openTemplateEditor(tplObj) {
  const dlg = $("templateEditorDialog");
  const ta = $("templateEditorText");
  const st = $("templateEditorStatus");
  if (!dlg || !ta || !st) return;
  st.textContent = "";
  ta.value = JSON.stringify(tplObj || defaultTemplateSkeleton(), null, 2);
  dlg.showModal();
}

function templateSourceLabel(src) {
  if (!src || typeof src !== "object") return "未知";
  if (src.kind === "extracted") {
    if (src.doc_id) return `证据文档 ${src.doc_id}`;
    if (src.file_name) return `本地文件 ${src.file_name}`;
    return "提取得到";
  }
  if (src.kind === "clone") return `克隆自 ${src.from_template_id || ""}`;
  if (src.kind === "manual") return "手工创建";
  if (src.kind) return src.kind;
  return "未知";
}

function buildTemplateExtractionSummary(tpl) {
  if (!tpl) return "未选择模板。";
  const lines = [];
  const name = tpl.name || "未命名模板";
  const ver = tpl.version || "?";
  const secCount = Array.isArray(tpl.sections) ? tpl.sections.length : 0;
  const fieldCount = Array.isArray(tpl.fields) ? tpl.fields.length : 0;
  lines.push(`模板：${name} · v${ver}`);
  lines.push(`章节=${secCount}，字段=${fieldCount}`);
  lines.push(`来源：${templateSourceLabel(tpl.source)}`);

  const extraction = tpl.extraction;
  if (!extraction) {
    lines.push("未包含提取摘要（可能是手工模板或旧版本）。");
    return lines.join("\n");
  }

  const stats = extraction.stats || {};
  if (stats.lines != null || stats.headings != null || stats.sections != null || stats.fields != null) {
    lines.push(`提取统计：行数 ${stats.lines ?? "?"}，标题 ${stats.headings ?? "?"}，章节 ${stats.sections ?? "?"}，字段 ${stats.fields ?? "?"}`);
  }

  if (Array.isArray(extraction.warnings) && extraction.warnings.length > 0) {
    lines.push("提醒：");
    for (const w of extraction.warnings) lines.push(`- ${w}`);
  }

  const conflicts = extraction.conflicts || {};
  if (Array.isArray(conflicts.duplicate_headings) && conflicts.duplicate_headings.length > 0) {
    lines.push("重复章节：");
    const items = conflicts.duplicate_headings.slice(0, 6);
    for (const item of items) {
      const titles = Array.isArray(item.titles) && item.titles.length > 0 ? item.titles.join(" / ") : item.key || "重复";
      lines.push(`- ${titles}`);
    }
    if (conflicts.duplicate_headings.length > 6) lines.push(`- … 另有 ${conflicts.duplicate_headings.length - 6} 项`);
  }
  if (Array.isArray(conflicts.duplicate_fields) && conflicts.duplicate_fields.length > 0) {
    lines.push("重复字段：");
    const items = conflicts.duplicate_fields.slice(0, 6);
    for (const item of items) {
      const titles = Array.isArray(item.titles) && item.titles.length > 0 ? item.titles.join(" / ") : item.key || "重复";
      lines.push(`- ${titles}`);
    }
    if (conflicts.duplicate_fields.length > 6) lines.push(`- … 另有 ${conflicts.duplicate_fields.length - 6} 项`);
  }

  const samples = extraction.samples || {};
  if (Array.isArray(samples.headings) && samples.headings.length > 0) {
    lines.push(`标题示例：${samples.headings.join("，")}`);
  }
  if (Array.isArray(samples.fields) && samples.fields.length > 0) {
    lines.push(`字段示例：${samples.fields.join("，")}`);
  }
  return lines.join("\n");
}

function readTemplateFromEditor() {
  const ta = $("templateEditorText");
  if (!ta) return null;
  try {
    return JSON.parse(ta.value);
  } catch {
    return null;
  }
}

let _templateExtractDialogMode = "current";
let _templateExtractPreviewPlan = null;
let _templateExtractUndoSnapshot = null;

function getTemplateForExtractMode() {
  if (_templateExtractDialogMode === "editor") {
    return readTemplateFromEditor();
  }
  return currentTemplate();
}

function updateTemplateExtractionMetadata(tpl) {
  if (!tpl || !tpl.extraction) return;
  const secTitles = Array.isArray(tpl.sections) ? tpl.sections.map((s) => s?.title).filter(Boolean) : [];
  const fieldTitles = Array.isArray(tpl.fields) ? tpl.fields.map((f) => f?.label).filter(Boolean) : [];

  const buildDupList = (titles) => {
    const counter = {};
    const titleMap = {};
    for (const t of titles) {
      const k = normalizeLooseKey(t);
      counter[k] = (counter[k] || 0) + 1;
      titleMap[k] = titleMap[k] || [];
      titleMap[k].push(t);
    }
    const out = [];
    for (const [k, c] of Object.entries(counter)) {
      if (c > 1) out.push({ key: k, titles: Array.from(new Set(titleMap[k] || [])) });
    }
    return out;
  };

  const stats = tpl.extraction.stats || {};
  stats.sections = secTitles.length;
  stats.fields = fieldTitles.length;
  stats.headings = secTitles.length;
  tpl.extraction.stats = stats;
  tpl.extraction.conflicts = {
    duplicate_headings: buildDupList(secTitles),
    duplicate_fields: buildDupList(fieldTitles)
  };
  tpl.extraction.samples = {
    headings: secTitles.slice(0, 8),
    fields: fieldTitles.slice(0, 8)
  };
}

function commitTemplateAfterEdit(tpl, message) {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改模板或字典。");
    return;
  }
  if (!tpl) return;
  if (_templateExtractDialogMode === "editor") {
    const ta = $("templateEditorText");
    if (ta) ta.value = JSON.stringify(tpl, null, 2);
    if (message) {
      const st = $("templateEditorStatus");
      if (st) st.textContent = message;
    }
    return;
  }
  upsertTemplate(tpl);
  renderTemplateStudio();
  if (message) addAudit("template_extract_edit", { template_id: tpl.template_id, note: message });
}

function takeTemplateUndoSnapshot(tpl) {
  if (!tpl) return null;
  return {
    ts: nowIso(),
    mode: _templateExtractDialogMode,
    template: deepClone(tpl),
    dict: deepClone(docgenFieldDictionary())
  };
}

function restoreTemplateUndoSnapshot(snapshot) {
  if (!snapshot) return;
  const tpl = snapshot.template;
  const dict = snapshot.dict;
  if (tpl) {
    if (snapshot.mode === "editor") {
      const ta = $("templateEditorText");
      if (ta) ta.value = JSON.stringify(tpl, null, 2);
    } else {
      upsertTemplate(tpl);
      renderTemplateStudio();
    }
  }
  if (dict) {
    state.docgen.field_dictionary = dict;
    saveTenantState();
    renderDocgenFieldDictionarySummary();
  }
  updateTemplateExtractionMetadata(tpl);
  refreshTemplateExtractDialog();
}

function dedupeTemplateSections(tpl, targetKey = null) {
  if (!tpl || !Array.isArray(tpl.sections)) return { removed: 0 };
  const target = targetKey ? normalizeLooseKey(targetKey) : null;
  const groups = new Map();
  tpl.sections.forEach((s, idx) => {
    const key = normalizeLooseKey(s?.title || "");
    if (!key) return;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ s, idx });
  });
  const keepIdx = new Map();
  for (const [key, items] of groups.entries()) {
    if (items.length <= 1) continue;
    let best = items.find((it) => it.s?.required);
    if (!best) best = items[0];
    keepIdx.set(key, best.idx);
  }
  const next = tpl.sections.filter((s, idx) => {
    const key = normalizeLooseKey(s?.title || "");
    if (!key) return true;
    if (target && key !== target) return true;
    if (!keepIdx.has(key)) return true;
    return keepIdx.get(key) === idx;
  });
  const removed = tpl.sections.length - next.length;
  tpl.sections = next;
  return { removed };
}

function dedupeTemplateFields(tpl, targetKey = null) {
  if (!tpl || !Array.isArray(tpl.fields)) return { removed: 0 };
  const target = targetKey ? normalizeLooseKey(targetKey) : null;
  const groups = new Map();
  tpl.fields.forEach((f, idx) => {
    const key = normalizeLooseKey(f?.label || "");
    if (!key) return;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ f, idx });
  });
  const keepIdx = new Map();
  for (const [key, items] of groups.entries()) {
    if (items.length <= 1) continue;
    let best = items.find((it) => it.f?.required);
    if (!best) best = items[0];
    keepIdx.set(key, best.idx);
  }
  const next = tpl.fields.filter((f, idx) => {
    const key = normalizeLooseKey(f?.label || "");
    if (!key) return true;
    if (target && key !== target) return true;
    if (!keepIdx.has(key)) return true;
    return keepIdx.get(key) === idx;
  });
  const removed = tpl.fields.length - next.length;
  tpl.fields = next;
  return { removed };
}

function applyTemplateDedupe(kind, key = null) {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改模板。");
    return;
  }
  const tpl = getTemplateForExtractMode();
  if (!tpl) {
    alert("未选择模板。");
    return;
  }
  const res = kind === "section" ? dedupeTemplateSections(tpl, key) : dedupeTemplateFields(tpl, key);
  if (!res || res.removed === 0) {
    alert("未发现可去重项。");
    return;
  }
  tpl.updated_at = nowIso();
  updateTemplateExtractionMetadata(tpl);
  const msg = kind === "section" ? `已去重章节 ${res.removed} 项。` : `已去重字段 ${res.removed} 项。`;
  commitTemplateAfterEdit(tpl, msg);
  refreshTemplateExtractDialog();
}

function pickCanonicalLabelFromGroup(tpl, dict, titles = []) {
  const uniq = Array.from(new Set((titles || []).filter(Boolean)));
  if (uniq.length === 0) return "";
  const norm = (x) => normalizeFieldLabel(x);
  const standard = Array.isArray(dict?.standard_fields) ? dict.standard_fields : [];
  const standardMatch = standard.find((f) => norm(f?.label) && uniq.some((t) => norm(t) === norm(f.label)));
  if (standardMatch) return standardMatch.label;
  const requiredField = Array.isArray(tpl?.fields)
    ? tpl.fields.find((f) => f?.required && uniq.some((t) => norm(t) === norm(f.label)))
    : null;
  if (requiredField) return requiredField.label;
  return uniq[0];
}

function ensureUniqueDictKey(dict, label) {
  const standard = Array.isArray(dict.standard_fields) ? dict.standard_fields : [];
  const used = new Set(standard.map((f) => f?.key).filter(Boolean));
  const base = docgenKeyFromLabel(label, standard.length);
  let key = base;
  let i = 1;
  while (used.has(key)) {
    key = `${base}_${i++}`;
  }
  return key;
}

function mergeFieldAliasGroup(tpl, titles = []) {
  if (titles.length < 2) return { merged: 0 };
  const dict = docgenFieldDictionary();
  const standard = Array.isArray(dict.standard_fields) ? dict.standard_fields : [];
  const aliases = dict.aliases && typeof dict.aliases === "object" ? dict.aliases : {};
  const canonical = pickCanonicalLabelFromGroup(tpl, dict, titles);
  if (!canonical) return { merged: 0 };
  const norm = (x) => normalizeFieldLabel(x);
  let entry = standard.find((f) => norm(f?.label) === norm(canonical));
  if (!entry) {
    const key = ensureUniqueDictKey(dict, canonical);
    entry = { key, label: canonical, required: false, hint: "" };
    standard.push(entry);
  }
  let merged = 0;
  for (const t of titles) {
    if (!t || norm(t) === norm(canonical)) continue;
    const aliasKey = norm(t);
    if (!aliasKey) continue;
    aliases[aliasKey] = entry.key;
    merged++;
  }
  dict.standard_fields = standard;
  dict.aliases = aliases;
  normalizeFieldDictionaryMeta(dict);
  state.docgen.field_dictionary = dict;
  saveTenantState();
  renderDocgenFieldDictionarySummary();
  return { merged, canonical: entry.label };
}

function mergeDuplicateFieldAliases(scopeKey = null, opts = {}) {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改字段字典。");
    return;
  }
  const tpl = getTemplateForExtractMode();
  if (!tpl || !tpl.extraction) {
    alert("未找到可合并的提取信息。");
    return;
  }
  const duplicates = tpl.extraction?.conflicts?.duplicate_fields || [];
  let totalMerged = 0;
  let groups = 0;
  for (const item of duplicates) {
    if (scopeKey && item.key !== scopeKey) continue;
    const titles = Array.isArray(item.titles) && item.titles.length > 0 ? item.titles : [];
    const res = mergeFieldAliasGroup(tpl, titles);
    totalMerged += res.merged || 0;
    groups += 1;
  }
  if (totalMerged === 0) {
    alert("未合并任何别名。");
    return;
  }
  updateTemplateExtractionMetadata(tpl);
  if (!opts.skipCommit) commitTemplateAfterEdit(tpl, `已合并字段别名 ${totalMerged} 项。`);
  refreshTemplateExtractDialog();
  return { totalMerged, groups };
}

function renameTemplateFieldLabel(tpl, oldLabel, newLabel) {
  if (!tpl || !Array.isArray(tpl.fields)) return 0;
  const oldKey = normalizeFieldLabel(oldLabel);
  const newKey = normalizeFieldLabel(newLabel);
  let changed = 0;
  for (const f of tpl.fields) {
    if (!f?.label) continue;
    if (normalizeFieldLabel(f.label) === oldKey) {
      f.label = newLabel;
      changed++;
    }
  }
  if (changed > 0) {
    updateTemplateExtractionMetadata(tpl);
  }
  return changed;
}

function normalizeTemplateFieldLabels(opts = {}) {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改模板。");
    return;
  }
  const tpl = getTemplateForExtractMode();
  if (!tpl || !tpl.extraction) {
    alert("未找到可规范化的模板。");
    return;
  }
  const dict = docgenFieldDictionary();
  const standard = Array.isArray(dict.standard_fields) ? dict.standard_fields : [];
  const aliases = dict.aliases || {};
  let changed = 0;
  const renames = [];

  for (const f of tpl.fields || []) {
    if (!f?.label) continue;
    const aliasKey = normalizeFieldLabel(f.label);
    const mappedKey = aliases[aliasKey];
    if (!mappedKey) continue;
    const standardField = standard.find((s) => s.key === mappedKey);
    if (standardField && standardField.label && f.label !== standardField.label) {
      renames.push({ from: f.label, to: standardField.label });
      f.label = standardField.label;
      changed++;
    }
  }

  if (changed === 0) {
    alert("未发现可标准化的字段。");
    return;
  }
  tpl.updated_at = nowIso();
  updateTemplateExtractionMetadata(tpl);
  if (!opts.skipCommit) commitTemplateAfterEdit(tpl, `字段标准化完成：${changed} 项。`);
  refreshTemplateExtractDialog();
  return { changed, renames };
}

function applyFieldCanonicalRename(scopeKey) {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改模板。");
    return;
  }
  const tpl = getTemplateForExtractMode();
  if (!tpl) {
    alert("未选择模板。");
    return;
  }
  const conflicts = tpl.extraction?.conflicts?.duplicate_fields || [];
  const item = conflicts.find((c) => c.key === scopeKey);
  const titles = item?.titles || [];
  if (!titles || titles.length === 0) {
    alert("未找到字段列表。");
    return;
  }
  const dict = docgenFieldDictionary();
  const canonical = pickCanonicalLabelFromGroup(tpl, dict, titles);
  if (!canonical) {
    alert("无法确定主字段。");
    return;
  }
  let total = 0;
  for (const t of titles) {
    if (!t || normalizeFieldLabel(t) === normalizeFieldLabel(canonical)) continue;
    total += renameTemplateFieldLabel(tpl, t, canonical);
  }
  if (total === 0) {
    alert("没有需要重命名的字段。");
    return;
  }
  tpl.updated_at = nowIso();
  commitTemplateAfterEdit(tpl, `字段重命名完成：${total} 项（主字段：${canonical}）。`);
  refreshTemplateExtractDialog();
}

function buildFieldNormalizationPlan(scopeKey = null) {
  const tpl = getTemplateForExtractMode();
  if (!tpl || !tpl.extraction) return null;
  const dict = docgenFieldDictionary();
  const duplicates = tpl.extraction?.conflicts?.duplicate_fields || [];

  const plan = {
    scopeKey,
    aliasGroups: [],
    renames: []
  };

  for (const item of duplicates) {
    if (scopeKey && item.key !== scopeKey) continue;
    const titles = Array.isArray(item.titles) ? item.titles : [];
    if (titles.length < 2) continue;
    const canonical = pickCanonicalLabelFromGroup(tpl, dict, titles);
    if (!canonical) continue;
    const aliasTargets = titles.filter((t) => t && normalizeFieldLabel(t) !== normalizeFieldLabel(canonical));
    if (aliasTargets.length > 0) {
      plan.aliasGroups.push({ canonical, aliases: aliasTargets });
    }
  }

  // Simulate alias-based renames using current dict
  const dictAliases = dict.aliases || {};
  const standard = Array.isArray(dict.standard_fields) ? dict.standard_fields : [];
  for (const f of tpl.fields || []) {
    if (!f?.label) continue;
    const aliasKey = normalizeFieldLabel(f.label);
    const mappedKey = dictAliases[aliasKey];
    if (!mappedKey) continue;
    const standardField = standard.find((s) => s.key === mappedKey);
    if (standardField && standardField.label && f.label !== standardField.label) {
      plan.renames.push({ from: f.label, to: standardField.label });
    }
  }
  return plan;
}

function renderFieldNormalizationPreview(plan) {
  const pre = $("templateExtractPreviewText");
  if (!pre) return;
  if (!plan) {
    pre.textContent = "暂无预览内容。";
    return;
  }
  const lines = [];
  lines.push("字段标准化预览：");
  if (plan.aliasGroups.length > 0) {
    lines.push(`别名合并：${plan.aliasGroups.length} 组`);
    for (const g of plan.aliasGroups.slice(0, 6)) {
      lines.push(`- 主字段：${g.canonical}  <=  ${g.aliases.join(" / ")}`);
    }
  } else {
    lines.push("别名合并：0 组");
  }
  if (plan.renames.length > 0) {
    lines.push(`字段改名：${plan.renames.length} 项`);
    for (const r of plan.renames.slice(0, 8)) {
      lines.push(`- ${r.from} -> ${r.to}`);
    }
  } else {
    lines.push("字段改名：0 项");
  }
  pre.textContent = lines.join("\n");
}

function openFieldNormalizationPreview(scopeKey = null) {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改模板。");
    return;
  }
  const plan = buildFieldNormalizationPlan(scopeKey);
  if (!plan) {
    alert("暂无可预览的标准化方案。");
    return;
  }
  _templateExtractPreviewPlan = plan;
  const dlg = $("templateExtractPreviewDialog");
  if (!dlg) return;
  const chipTotal = $("extractPreviewTotal");
  const chipAliases = $("extractPreviewAliases");
  const chipRenames = $("extractPreviewRenames");
  if (chipTotal) chipTotal.textContent = `合计 ${plan.aliasGroups.length + plan.renames.length}`;
  if (chipAliases) chipAliases.textContent = `别名合并 ${plan.aliasGroups.length}`;
  if (chipRenames) chipRenames.textContent = `字段改名 ${plan.renames.length}`;
  renderFieldNormalizationPreview(plan);
  dlg.showModal();
}

function applyFieldNormalizationPlan() {
  if (!_templateExtractPreviewPlan) {
    alert("无可应用的预览方案。");
    return;
  }
  const tplForSnapshot = getTemplateForExtractMode();
  if (!tplForSnapshot) {
    alert("未找到模板。");
    return;
  }
  _templateExtractUndoSnapshot = takeTemplateUndoSnapshot(tplForSnapshot);
  const scopeKey = _templateExtractPreviewPlan.scopeKey || null;
  const aliasRes = mergeDuplicateFieldAliases(scopeKey, { skipCommit: true });
  const renameRes = normalizeTemplateFieldLabels({ skipCommit: true });
  const tpl = getTemplateForExtractMode();
  if (tpl) {
    tpl.updated_at = nowIso();
    const merged = aliasRes?.totalMerged || 0;
    const renamed = renameRes?.changed || 0;
    updateTemplateExtractionMetadata(tpl);
    commitTemplateAfterEdit(tpl, `字段标准化应用：合并别名 ${merged} 项，改名 ${renamed} 项。`);
  }
  refreshTemplateExtractDialog();
  $("templateExtractPreviewDialog")?.close();
}

function cancelFieldNormalizationPlan() {
  _templateExtractPreviewPlan = null;
  $("templateExtractPreviewDialog")?.close();
}

function undoFieldNormalizationPlan() {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改模板。");
    return;
  }
  if (!_templateExtractUndoSnapshot) {
    alert("没有可撤销的标准化操作。");
    return;
  }
  restoreTemplateUndoSnapshot(_templateExtractUndoSnapshot);
  _templateExtractUndoSnapshot = null;
  alert("已撤销本次标准化操作。");
}

function renderTemplateExtractPanel(tpl) {
  const panel = $("templateExtractCards");
  if (!panel) return;
  panel.innerHTML = "";

  const setChip = (id, text, hidden = false) => {
    const el = $(id);
    if (!el) return;
    el.textContent = text || "";
    el.style.display = hidden ? "none" : "inline-flex";
  };

  if (!tpl) {
    panel.innerHTML = "<div class=\"empty\">未选择模板。</div>";
    setChip("extractSumLines", "", true);
    setChip("extractSumHeadings", "", true);
    setChip("extractSumSections", "", true);
    setChip("extractSumFields", "", true);
    setChip("extractSumWarnings", "", true);
    return;
  }

  const extraction = tpl.extraction;
  if (!extraction) {
    panel.innerHTML = "<div class=\"empty\">未包含提取摘要（可能是手工模板或旧版本）。</div>";
    setChip("extractSumLines", "", true);
    setChip("extractSumHeadings", "", true);
    setChip("extractSumSections", "", true);
    setChip("extractSumFields", "", true);
    setChip("extractSumWarnings", "", true);
    return;
  }

  const stats = extraction.stats || {};
  setChip("extractSumLines", `行数 ${stats.lines ?? "?"}`);
  setChip("extractSumHeadings", `标题 ${stats.headings ?? "?"}`);
  setChip("extractSumSections", `章节 ${stats.sections ?? "?"}`);
  setChip("extractSumFields", `字段 ${stats.fields ?? "?"}`);
  const warnCount = Array.isArray(extraction.warnings) ? extraction.warnings.length : 0;
  setChip("extractSumWarnings", `提醒 ${warnCount}`, warnCount === 0);

  const addCard = (title, pillText, pillClass, actions = []) => {
    const card = document.createElement("div");
    card.className = "card";
    const top = document.createElement("div");
    top.className = "cardTop";
    const h = document.createElement("div");
    h.className = "cardTitle";
    h.textContent = title;
    top.appendChild(h);
    if (pillText) {
      const pill = document.createElement("div");
      pill.className = `pill ${pillClass || ""}`.trim();
      pill.textContent = pillText;
      top.appendChild(pill);
    }
    const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
    for (const action of list) {
      if (!action || !action.label) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn ghost";
      btn.textContent = action.label;
      btn.addEventListener("click", action.onClick);
      top.appendChild(btn);
    }
    card.appendChild(top);
    const body = document.createElement("div");
    body.className = "cardBody";
    card.appendChild(body);
    panel.appendChild(card);
    return body;
  };

  if (Array.isArray(extraction.warnings) && extraction.warnings.length > 0) {
    const body = addCard("提取提醒", `${extraction.warnings.length} 项`, "warn");
    for (const w of extraction.warnings) {
      const row = document.createElement("div");
      row.textContent = w;
      body.appendChild(row);
    }
  }

  const conflicts = extraction.conflicts || {};
  if (Array.isArray(conflicts.duplicate_headings) && conflicts.duplicate_headings.length > 0) {
    const body = addCard("重复章节", `${conflicts.duplicate_headings.length} 项`, "bad", [
      { label: "一键去重", onClick: () => applyTemplateDedupe("section") }
    ]);
    for (const item of conflicts.duplicate_headings.slice(0, 12)) {
      const row = document.createElement("div");
      row.className = "evRow";
      const label = document.createElement("div");
      label.style.flex = "1";
      label.textContent = Array.isArray(item.titles) && item.titles.length > 0 ? item.titles.join(" / ") : item.key || "重复";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn ghost";
      btn.textContent = "去重";
      btn.addEventListener("click", () => applyTemplateDedupe("section", item.key));
      row.appendChild(label);
      row.appendChild(btn);
      body.appendChild(row);
    }
  }

  if (Array.isArray(conflicts.duplicate_fields) && conflicts.duplicate_fields.length > 0) {
    const body = addCard("重复字段", `${conflicts.duplicate_fields.length} 项`, "bad", [
      { label: "一键去重", onClick: () => applyTemplateDedupe("field") },
      { label: "一键合并别名", onClick: () => mergeDuplicateFieldAliases() },
      { label: "预览标准化", onClick: () => openFieldNormalizationPreview() }
    ]);
    for (const item of conflicts.duplicate_fields.slice(0, 12)) {
      const row = document.createElement("div");
      row.className = "evRow";
      const label = document.createElement("div");
      label.style.flex = "1";
      label.textContent = Array.isArray(item.titles) && item.titles.length > 0 ? item.titles.join(" / ") : item.key || "重复";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn ghost";
      btn.textContent = "去重";
      btn.addEventListener("click", () => applyTemplateDedupe("field", item.key));
      const mergeBtn = document.createElement("button");
      mergeBtn.type = "button";
      mergeBtn.className = "btn ghost";
      mergeBtn.textContent = "合并别名";
      mergeBtn.addEventListener("click", () => mergeDuplicateFieldAliases(item.key));
      const renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "btn ghost";
      renameBtn.textContent = "改为主字段";
      renameBtn.addEventListener("click", () => applyFieldCanonicalRename(item.key));
      const previewBtn = document.createElement("button");
      previewBtn.type = "button";
      previewBtn.className = "btn ghost";
      previewBtn.textContent = "预览标准化";
      previewBtn.addEventListener("click", () => openFieldNormalizationPreview(item.key));
      row.appendChild(label);
      row.appendChild(btn);
      row.appendChild(mergeBtn);
      row.appendChild(renameBtn);
      row.appendChild(previewBtn);
      body.appendChild(row);
    }
  }

  const samples = extraction.samples || {};
  if ((samples.headings && samples.headings.length > 0) || (samples.fields && samples.fields.length > 0)) {
    const body = addCard("样例预览", "抽样", "ok");
    if (Array.isArray(samples.headings) && samples.headings.length > 0) {
      const label = document.createElement("div");
      label.textContent = "标题示例：";
      body.appendChild(label);
      const row = document.createElement("div");
      row.className = "evRow";
      for (const h of samples.headings) {
        const chip = document.createElement("div");
        chip.className = "chip";
        chip.textContent = h;
        row.appendChild(chip);
      }
      body.appendChild(row);
    }
    if (Array.isArray(samples.fields) && samples.fields.length > 0) {
      const label = document.createElement("div");
      label.style.marginTop = "8px";
      label.textContent = "字段示例：";
      body.appendChild(label);
      const row = document.createElement("div");
      row.className = "evRow";
      for (const f of samples.fields) {
        const chip = document.createElement("div");
        chip.className = "chip";
        chip.textContent = f;
        row.appendChild(chip);
      }
      body.appendChild(row);
    }
  }
}

function openTemplateExtractDialog(tpl, mode = "current") {
  const dlg = $("templateExtractDialog");
  const pre = $("templateExtractText");
  if (!dlg || !pre) return;
  _templateExtractDialogMode = mode;
  pre.textContent = buildTemplateExtractionSummary(tpl);
  renderTemplateExtractPanel(tpl);
  dlg.showModal();
}

function refreshTemplateExtractDialog() {
  const pre = $("templateExtractText");
  if (!pre) return;
  if (_templateExtractDialogMode === "editor") {
    const obj = readTemplateFromEditor();
    pre.textContent = obj ? buildTemplateExtractionSummary(obj) : "模板 JSON 解析失败，请先修复格式。";
    renderTemplateExtractPanel(obj);
    return;
  }
  pre.textContent = buildTemplateExtractionSummary(currentTemplate());
  renderTemplateExtractPanel(currentTemplate());
}

function validateTemplateEditorText() {
  const ta = $("templateEditorText");
  const st = $("templateEditorStatus");
  if (!ta || !st) return { ok: false };
  try {
    const obj = JSON.parse(ta.value);
    const check = validateTemplateShape(obj);
    if (!check.ok) {
      st.textContent = `FAIL：${check.error}`;
      return { ...check, obj };
    }
    const policy = docgenValidateTemplate(obj);
    const lines = ["OK：模板格式校验通过。"];
    if (policy.errors.length > 0) lines.push(`模板错误：${policy.errors.join("；")}`);
    if (policy.policy_errors.length > 0) lines.push(`治理错误：${policy.policy_errors.join("；")}`);
    if (policy.warnings.length > 0) lines.push(`提示：${policy.warnings.join("；")}`);
    if (policy.policy_warnings.length > 0) lines.push(`治理提示：${policy.policy_warnings.join("；")}`);
    st.textContent = lines.join("\n");
    return { ...check, obj, policy };
  } catch (e) {
    st.textContent = `FAIL：JSON 解析失败：${String(e?.message || e)}`;
    return { ok: false };
  }
}

function buildTemplateSkeletonMarkdown(tpl) {
  const t = tpl || currentTemplate();
  if (!t) return "";
  const lines = [];
  lines.push(`# ${t.name}（v${t.version}）`);
  lines.push("");
  lines.push("> 注：此骨架用于起稿与自查，不包含标准原文。");
  lines.push("");

  if (Array.isArray(t.fields) && t.fields.length > 0) {
    lines.push("## 关键信息（填写区）");
    for (const f of t.fields) {
      const label = f?.label || "";
      if (!label) continue;
      const req = f.required ? "（必填）" : "";
      lines.push(`- ${label}${req}：<填写>`);
    }
    lines.push("");
  }

  let idx = 1;
  for (const s of Array.isArray(t.sections) ? t.sections : []) {
    const title = s?.title || "";
    if (!title) continue;
    lines.push(`## ${idx++}. ${title}`);
    lines.push("");
    lines.push("（在此撰写内容…）");
    lines.push("");
  }
  return lines.join("\n");
}

function normalizeLooseKey(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "")
    .replace(/[，。、“”"':：;；\(\)（）\[\]【】《》<>]/g, "");
}

function looseIncludes(haystack, needle) {
  const a = normalizeLooseKey(haystack);
  const b = normalizeLooseKey(needle);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function compareTemplateAgainstText(tpl, text, source = {}) {
  const template = tpl || currentTemplate();
  if (!template) return { ok: false, error: "no_template" };
  const docText = String(text || "");

  const templateSections = Array.isArray(template.sections) ? template.sections : [];
  const templateFields = Array.isArray(template.fields) ? template.fields : [];
  const docHeadings = extractHeadingsFromText(docText);

  const missingSections = [];
  for (const s of templateSections) {
    const title = String(s?.title || "").trim();
    if (!title) continue;
    const hit = docHeadings.some((h) => looseIncludes(h, title));
    if (!hit) missingSections.push({ title, required: !!s?.required });
  }

  const extraHeadings = [];
  for (const h of docHeadings) {
    const hit = templateSections.some((s) => looseIncludes(h, s?.title || ""));
    if (!hit) extraHeadings.push(h);
  }

  const missingFields = [];
  for (const f of templateFields) {
    const label = String(f?.label || "").trim();
    if (!label) continue;
    const parts = label
      .split(/[\/、，,]/)
      .map((x) => x.trim())
      .filter((x) => x.length >= 2);
    const hit = parts.length > 0 ? includesAny(docText, parts) : includesAny(docText, [label]);
    if (!hit) missingFields.push({ label, required: !!f?.required });
  }

  const requiredMissingSections = missingSections.filter((x) => x.required);
  const requiredMissingFields = missingFields.filter((x) => x.required);

  return {
    ok: true,
    template: { template_id: template.template_id, name: template.name, version: template.version },
    source,
    summary: {
      doc_headings: docHeadings.length,
      template_sections: templateSections.length,
      template_fields: templateFields.length,
      missing_sections: missingSections.length,
      missing_required_sections: requiredMissingSections.length,
      missing_fields: missingFields.length,
      missing_required_fields: requiredMissingFields.length,
      extra_headings: extraHeadings.length
    },
    missing_required_sections: requiredMissingSections,
    missing_sections: missingSections,
    missing_required_fields: requiredMissingFields,
    missing_fields: missingFields,
    extra_headings: extraHeadings.slice(0, 60)
  };
}

function openTemplateCompareDialog(result) {
  const dlg = $("templateCompareDialog");
  const pre = $("templateCompareText");
  if (!dlg || !pre) return;
  const r = result || {};
  const lines = [];
  if (!r.ok) {
    lines.push("对比失败。");
    lines.push(`error=${r.error || "unknown"}`);
  } else {
    lines.push(`template=${r.template?.name || "n/a"} v${r.template?.version || "n/a"}  id=${r.template?.template_id || "n/a"}`);
    const src = r.source?.kind === "evidence_doc" ? `doc_id=${r.source.doc_id}` : r.source?.kind === "file" ? `file=${r.source.file}` : "n/a";
    lines.push(`source=${src}`);
    lines.push(
      `summary: missing_required_sections=${r.summary?.missing_required_sections || 0}, missing_required_fields=${r.summary?.missing_required_fields || 0}, missing_sections=${r.summary?.missing_sections || 0}, missing_fields=${r.summary?.missing_fields || 0}, extra_headings=${r.summary?.extra_headings || 0}`
    );
    lines.push("");

    if ((r.missing_required_sections || []).length > 0) {
      lines.push("缺失（必需章节）：");
      for (const s of r.missing_required_sections.slice(0, 30)) lines.push(`- ${s.title}`);
      lines.push("");
    }
    if ((r.missing_required_fields || []).length > 0) {
      lines.push("缺失（必填字段）：");
      for (const f of r.missing_required_fields.slice(0, 30)) lines.push(`- ${f.label}`);
      lines.push("");
    }
    if ((r.missing_sections || []).length > 0) {
      lines.push("缺失（章节）：");
      for (const s of r.missing_sections.filter((x) => !x.required).slice(0, 30)) lines.push(`- ${s.title}`);
      lines.push("");
    }
    if ((r.missing_fields || []).length > 0) {
      lines.push("缺失（字段）：");
      for (const f of r.missing_fields.filter((x) => !x.required).slice(0, 30)) lines.push(`- ${f.label}`);
      lines.push("");
    }
    if ((r.extra_headings || []).length > 0) {
      lines.push("额外（文档标题中出现但模板未覆盖）：");
      for (const h of r.extra_headings.slice(0, 30)) lines.push(`- ${h}`);
      lines.push("");
    }

    lines.push("--- raw json (first view) ---");
    lines.push(JSON.stringify(r, null, 2));
  }
  pre.textContent = lines.join("\n");
  dlg.showModal();
}

function createEvidenceDraftFromTemplate() {
  if (isReadOnlyRole()) {
    addAudit("template_create_evidence_blocked", { reason: "read_only" });
    alert("当前角色为审计只读（auditor），不允许创建证据草稿。");
    return;
  }
  const tpl = currentTemplate();
  if (!tpl) {
    alert("当前没有模板。请先新建或提取一个模板。");
    return;
  }

  const needed = neededEvidenceTypesForCurrentFramework().filter((t) => t !== "doc_control");
  if (needed.length === 0) {
    alert("当前框架没有可生成的证据类型。");
    return;
  }

  const existingDocTypes = new Set((state.selectedPackage?.docs || []).map((d) => d.doc_type));
  let created = 0;
  let skipped = 0;
  const createdDocs = [];

  for (const evidenceType of needed) {
    const mapped = mappedDocTypesForEvidenceTypes([evidenceType]);
    const targetDocType = mapped[0] || evidenceType;
    if (existingDocTypes.has(targetDocType)) {
      skipped++;
      continue;
    }

    const excerpt = (`# ${tpl.name}\n\n` + `## 证据类型：${evidenceType}\n\n` + buildTemplateSkeletonMarkdown(tpl)).slice(0, 12000);
    const docId = `LOCAL-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 6)}`.toUpperCase();
    const doc = {
      doc_id: docId,
      title: `模板草稿：${evidenceType}（${tpl.name}）`,
      doc_type: targetDocType,
      evidence_type_hint: evidenceType,
      version: "TPL.1",
      status: "draft",
      anchor_hint: `template/${evidenceType}`,
      excerpt
    };
    state.selectedPackage.docs.unshift(doc);
    existingDocTypes.add(targetDocType);
    created++;
    createdDocs.push({ doc_id: docId, doc_type: targetDocType, evidence_type: evidenceType });
  }

  if (created === 0) {
    alert("未生成新的证据草稿：当前资料包已包含所需 doc_type（或映射命中）。");
    return;
  }

  syncEvidenceOverrideFromSelectedPackage();
  addAudit("template_evidence_draft_created", { template_id: tpl.template_id, created, skipped, docs: createdDocs.slice(0, 12) });
  renderEvidence();
  renderCompatibility();
  alert(`已从模板创建 ${created} 份证据草稿（draft），跳过 ${skipped} 个已存在 doc_type。`);
}

// -----------------------------
// DocGen: Quality Document Generation
// -----------------------------

let _docgenApprovalTarget = null;

const DOCGEN_DISCLAIMER = "说明：本工具输出为草稿，不构成法规/审核结论；需由责任部门复核并按照受控流程签发。";

const DOCGEN_PRODUCT_FIELDS = [
  { key: "product_name", label: "产品名称", required: true, keywords: ["产品名称", "产品", "名称"] },
  { key: "model", label: "型号/规格", required: true, keywords: ["型号", "规格", "型号/规格"] },
  { key: "classification", label: "分类", required: true, keywords: ["分类", "类别"] },
  { key: "intended_use", label: "预期用途/适用范围", required: true, keywords: ["预期用途", "适用范围", "用途"] },
  { key: "manufacturer", label: "生产商/注册人", required: true, keywords: ["生产商", "注册人", "制造商"] },
  { key: "device_family", label: "产品族/系列", required: false, keywords: ["产品族", "系列"] },
  { key: "risk_class", label: "风险等级", required: false, keywords: ["风险等级", "风险分类"] },
  { key: "regulatory_path", label: "法规路径", required: false, keywords: ["法规路径", "注册路径", "510(k)", "CE"] }
];

const DOCGEN_PRODUCT_INPUTS = [
  { key: "product_name", id: "docgenProductName" },
  { key: "model", id: "docgenProductModel" },
  { key: "classification", id: "docgenProductClass" },
  { key: "intended_use", id: "docgenProductUse" },
  { key: "manufacturer", id: "docgenProductMfr" },
  { key: "device_family", id: "docgenProductFamily" },
  { key: "risk_class", id: "docgenProductRisk" },
  { key: "regulatory_path", id: "docgenProductPath" }
];

function docgenProductLabelMap() {
  const out = {};
  for (const f of DOCGEN_PRODUCT_FIELDS) out[f.key] = f.label;
  return out;
}

function ensureDocgenState() {
  if (!state.docgen || typeof state.docgen !== "object") state.docgen = defaultDocgenState();
  if (!state.docgen.product_meta) state.docgen.product_meta = defaultDocgenState().product_meta;
  if (!state.docgen.product_sources) state.docgen.product_sources = {};
  if (!state.docgen.field_values) state.docgen.field_values = {};
  if (!state.docgen.section_values) state.docgen.section_values = {};
  if (!Array.isArray(state.docgen.doc_instances)) state.docgen.doc_instances = [];
  if (!Array.isArray(state.docgen.doc_bundles)) state.docgen.doc_bundles = [];
  if (!Array.isArray(state.docgen.doc_types)) state.docgen.doc_types = [];
  if (!Array.isArray(state.docgen.docx_templates)) state.docgen.docx_templates = [];
  if (typeof state.docgen.reference_text !== "string") state.docgen.reference_text = "";
  if (!("reference_source" in state.docgen)) state.docgen.reference_source = null;
  if (!state.docgen.generate_prefs) state.docgen.generate_prefs = { overwrite: false };
  if (!state.docgen.field_dictionary || typeof state.docgen.field_dictionary !== "object") {
    state.docgen.field_dictionary = { standard_fields: [], aliases: {}, meta: defaultFieldDictionaryMeta() };
  } else {
    if (!Array.isArray(state.docgen.field_dictionary.standard_fields)) state.docgen.field_dictionary.standard_fields = [];
    if (!state.docgen.field_dictionary.aliases || typeof state.docgen.field_dictionary.aliases !== "object") {
      state.docgen.field_dictionary.aliases = {};
    }
    normalizeFieldDictionaryMeta(state.docgen.field_dictionary);
  }
  if (!state.docgen.prefs) {
    state.docgen.prefs = {
      selected_doc_type_id: null,
      selected_doc_instance_id: null,
      selected_docx_template_id: null,
      selected_bundle_id: null,
      bundle_candidate_ids: [],
      delivery_mode: "off",
      batch_mode: "draft",
      delivery_threshold: 85,
      approval_roles: ["qa_manager", "ra_manager"],
      conflict_filters: {
        kind: "all",
        query: "",
        sort: "count_desc"
      },
      conflict_history_filters: {
        mode: "all",
        query: "",
        limit: 40
      },
      conflict_signer: {
        name: "",
        type: "primary",
        role: "",
        note: ""
      },
      evidence_strategy: {
        max_docs_per_target: 2,
        max_docs_per_type: 1,
        prefer_admissible: true,
        allow_non_admissible_fallback: true,
        weights: {
          status_effective: 18,
          status_approved: 12,
          status_controlled: 10,
          status_draft: 4,
          admissible: 10,
          effective_ok: 6,
          effective_unknown: 0,
          effective_not_yet: -6,
          effective_expired: -12,
          applicable_ok: 6,
          applicable_unknown: 0,
          applicable_not: -8,
          doc_type_match: 10,
          keyword_hit: 2,
          anchor_hint: 2,
          version_recency: 4,
          content_present: 2
        }
      },
      delivery_rules: {
        require_template_approved: true,
        require_template_policy_ok: true,
        require_dict_approved: false,
        require_evidence: true,
        require_product_evidence: true,
        require_quality_score: true,
        require_docx_core_tags: true
      }
    };
  } else {
    if (!("selected_docx_template_id" in state.docgen.prefs)) state.docgen.prefs.selected_docx_template_id = null;
    if (!("selected_bundle_id" in state.docgen.prefs)) state.docgen.prefs.selected_bundle_id = null;
    if (!Array.isArray(state.docgen.prefs.bundle_candidate_ids)) state.docgen.prefs.bundle_candidate_ids = [];
    if (!("delivery_mode" in state.docgen.prefs)) state.docgen.prefs.delivery_mode = "off";
    if (!("batch_mode" in state.docgen.prefs)) state.docgen.prefs.batch_mode = "draft";
    if (!("delivery_threshold" in state.docgen.prefs)) state.docgen.prefs.delivery_threshold = 85;
    if (!Array.isArray(state.docgen.prefs.approval_roles)) state.docgen.prefs.approval_roles = ["qa_manager", "ra_manager"];
    if (!state.docgen.prefs.conflict_filters || typeof state.docgen.prefs.conflict_filters !== "object") {
      state.docgen.prefs.conflict_filters = { kind: "all", query: "", sort: "count_desc" };
    } else {
      const f = state.docgen.prefs.conflict_filters;
      if (!f.kind) f.kind = "all";
      if (typeof f.query !== "string") f.query = "";
      if (!f.sort) f.sort = "count_desc";
    }
    if (!state.docgen.prefs.conflict_history_filters || typeof state.docgen.prefs.conflict_history_filters !== "object") {
      state.docgen.prefs.conflict_history_filters = { mode: "all", query: "", limit: 40 };
    } else {
      const h = state.docgen.prefs.conflict_history_filters;
      if (!h.mode) h.mode = "all";
      if (typeof h.query !== "string") h.query = "";
      if (!Number.isFinite(Number(h.limit))) h.limit = 40;
    }
    if (!state.docgen.prefs.conflict_signer || typeof state.docgen.prefs.conflict_signer !== "object") {
      state.docgen.prefs.conflict_signer = { name: "", type: "primary", role: "", note: "" };
    } else {
      const s = state.docgen.prefs.conflict_signer;
      if (typeof s.name !== "string") s.name = "";
      if (!s.type) s.type = "primary";
      if (typeof s.role !== "string") s.role = "";
      if (typeof s.note !== "string") s.note = "";
    }
    if (!state.docgen.prefs.evidence_strategy || typeof state.docgen.prefs.evidence_strategy !== "object") {
      state.docgen.prefs.evidence_strategy = {
        max_docs_per_target: 2,
        max_docs_per_type: 1,
        prefer_admissible: true,
        allow_non_admissible_fallback: true,
        weights: {
          status_effective: 18,
          status_approved: 12,
          status_controlled: 10,
          status_draft: 4,
          admissible: 10,
          effective_ok: 6,
          effective_unknown: 0,
          effective_not_yet: -6,
          effective_expired: -12,
          applicable_ok: 6,
          applicable_unknown: 0,
          applicable_not: -8,
          doc_type_match: 10,
          keyword_hit: 2,
          anchor_hint: 2,
          version_recency: 4,
          content_present: 2
        }
      };
    } else {
      const baseWeights = {
        status_effective: 18,
        status_approved: 12,
        status_controlled: 10,
        status_draft: 4,
        admissible: 10,
        effective_ok: 6,
        effective_unknown: 0,
        effective_not_yet: -6,
        effective_expired: -12,
        applicable_ok: 6,
        applicable_unknown: 0,
        applicable_not: -8,
        doc_type_match: 10,
        keyword_hit: 2,
        anchor_hint: 2,
        version_recency: 4,
        content_present: 2
      };
      state.docgen.prefs.evidence_strategy = {
        max_docs_per_target: 2,
        max_docs_per_type: 1,
        prefer_admissible: true,
        allow_non_admissible_fallback: true,
        ...state.docgen.prefs.evidence_strategy,
        weights: { ...baseWeights, ...(state.docgen.prefs.evidence_strategy.weights || {}) }
      };
    }
    if (!state.docgen.prefs.delivery_rules || typeof state.docgen.prefs.delivery_rules !== "object") {
      state.docgen.prefs.delivery_rules = {
        require_template_approved: true,
        require_template_policy_ok: true,
        require_dict_approved: false,
        require_evidence: true,
        require_product_evidence: true,
        require_quality_score: true,
        require_docx_core_tags: true
      };
    } else {
      state.docgen.prefs.delivery_rules = {
        require_template_approved: true,
        require_template_policy_ok: true,
        require_dict_approved: false,
        require_evidence: true,
        require_product_evidence: true,
        require_quality_score: true,
        require_docx_core_tags: true,
        ...state.docgen.prefs.delivery_rules
      };
    }
  }
}

function docgenDeliveryRules() {
  ensureDocgenState();
  const defaults = {
    require_template_approved: true,
    require_template_policy_ok: true,
    require_dict_approved: false,
    require_evidence: true,
    require_product_evidence: true,
    require_quality_score: true,
    require_docx_core_tags: true,
    require_bundle_approved: false
  };
  if (!state.docgen.prefs.delivery_rules || typeof state.docgen.prefs.delivery_rules !== "object") {
    state.docgen.prefs.delivery_rules = { ...defaults };
  } else {
    state.docgen.prefs.delivery_rules = { ...defaults, ...state.docgen.prefs.delivery_rules };
  }
  return state.docgen.prefs.delivery_rules;
}

function normalizeFieldLabel(label) {
  return String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "")
    .trim();
}

function normalizeFieldDictionaryMeta(dict) {
  if (!dict || typeof dict !== "object") return defaultFieldDictionaryMeta();
  const meta = dict.meta && typeof dict.meta === "object" ? dict.meta : {};
  const out = {
    version: String(meta.version || "1.0").trim() || "1.0",
    status: DICT_STATUS_SET.has(String(meta.status || "draft")) ? String(meta.status || "draft") : "draft",
    owner: String(meta.owner || ""),
    approvals: Array.isArray(meta.approvals) ? meta.approvals : [],
    change_log: Array.isArray(meta.change_log) ? meta.change_log : [],
    created_at: meta.created_at || nowIso(),
    updated_at: meta.updated_at || meta.created_at || nowIso(),
    approved_at: meta.approved_at || null,
    approved_by: meta.approved_by || ""
  };
  if (meta.source) out.source = meta.source;
  dict.meta = out;
  return out;
}

function docgenFieldDictionaryMeta() {
  const dict = docgenFieldDictionary();
  return normalizeFieldDictionaryMeta(dict);
}

function docgenFieldDictionary() {
  ensureDocgenState();
  const dict = state.docgen.field_dictionary || { standard_fields: [], aliases: {} };
  normalizeFieldDictionaryMeta(dict);
  return dict;
}

function fieldDictionaryGovernanceSummary(dict) {
  if (!dict) return "";
  const meta = docgenFieldDictionaryMeta();
  const approvals = Array.isArray(meta.approvals) ? meta.approvals : [];
  const lastApproval = approvals[0] || null;
  const changeLog = Array.isArray(meta.change_log) ? meta.change_log : [];
  const lastChange = changeLog[0] || null;
  const lines = [];
  lines.push(`字典状态：${meta.status || "draft"}`);
  lines.push(`版本：${meta.version || "n/a"}`);
  lines.push(`Owner：${meta.owner || "n/a"}`);
  lines.push(`审批记录：${approvals.length}`);
  lines.push(`最近审批：${lastApproval ? `${lastApproval.decision} · ${lastApproval.name || "n/a"} · ${lastApproval.at || ""}` : "无"}`);
  lines.push(`最近变更：${lastChange ? `${lastChange.action || "update"} · ${lastChange.by || "n/a"} · ${lastChange.at || ""}` : "无"}`);
  return lines.join("\n");
}

function openDocgenDictGovernDialog() {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许执行字典治理。");
    return;
  }
  const dict = docgenFieldDictionary();
  const meta = docgenFieldDictionaryMeta();
  const dlg = $("docgenDictGovernDialog");
  if (!dlg) return;
  $("docgenDictGovernVersion").value = meta.version || "";
  $("docgenDictGovernStatus").value = meta.status || "draft";
  $("docgenDictGovernOwner").value = meta.owner || "";
  const profile = getDefaultSignProfile();
  $("docgenDictGovernApprover").value = profile.name || api.user?.display_name || api.user?.username || "";
  const roleSel = $("docgenDictGovernRole");
  if (roleSel) {
    const defaultRole = api.user?.roles && api.user.roles.length > 0 ? api.user.roles[0] : "qa_manager";
    roleSel.value = defaultRole;
  }
  $("docgenDictGovernDept").value = profile.dept || "";
  $("docgenDictGovernNote").value = "";
  const statusText = $("docgenDictGovernStatusText");
  if (statusText) statusText.textContent = fieldDictionaryGovernanceSummary(dict);
  dlg.showModal();
}

function submitDocgenDictGovernDialog() {
  if (isReadOnlyRole()) return;
  const dict = docgenFieldDictionary();
  const meta = docgenFieldDictionaryMeta();
  const statusText = $("docgenDictGovernStatusText");
  const status = $("docgenDictGovernStatus")?.value || "draft";
  const owner = $("docgenDictGovernOwner")?.value?.trim() || "";
  const version = $("docgenDictGovernVersion")?.value?.trim() || meta.version || "1.0";
  const approver = $("docgenDictGovernApprover")?.value?.trim() || "";
  const role = $("docgenDictGovernRole")?.value || "";
  const dept = $("docgenDictGovernDept")?.value?.trim() || "";
  const note = $("docgenDictGovernNote")?.value?.trim() || "";
  if (status === "approved" && !approver) {
    if (statusText) statusText.textContent = "批准状态必须填写审批人姓名。";
    return;
  }

  const prevStatus = meta.status || "draft";
  const prevOwner = meta.owner || "";
  const prevVersion = meta.version || "1.0";
  meta.status = DICT_STATUS_SET.has(status) ? status : "draft";
  meta.owner = owner;
  meta.version = version;
  meta.updated_at = nowIso();
  meta.approvals = Array.isArray(meta.approvals) ? meta.approvals : [];
  meta.change_log = Array.isArray(meta.change_log) ? meta.change_log : [];

  if (approver) {
    meta.approvals.unshift({
      decision: meta.status,
      name: approver,
      role,
      dept,
      note,
      at: nowIso()
    });
    if (meta.status === "approved") {
      meta.approved_at = nowIso();
      meta.approved_by = approver;
    }
  }
  if (prevStatus !== meta.status || prevOwner !== owner || prevVersion !== version || note) {
    meta.change_log.unshift({
      action: "govern",
      from_status: prevStatus,
      to_status: meta.status,
      from_version: prevVersion,
      to_version: version,
      owner,
      by: approver || api.user?.display_name || api.user?.username || "",
      note,
      at: nowIso()
    });
  }

  dict.meta = meta;
  state.docgen.field_dictionary = dict;
  saveTenantState();
  renderDocgenFieldDictionarySummary();
  addAudit("docgen_dict_governed", { status: meta.status, owner: meta.owner, version: meta.version, approver });
  if (statusText) statusText.textContent = "已保存字段字典治理信息。";
  $("docgenDictGovernDialog")?.close();
}

function detectFieldDictionaryConflicts(dict) {
  const res = { duplicate_keys: [], duplicate_aliases: [], unmapped_fields: [] };
  const fields = Array.isArray(dict?.standard_fields) ? dict.standard_fields : [];
  const aliasMap = dict?.aliases || {};
  const keyCount = {};
  for (const f of fields) {
    const key = String(f?.key || "").trim();
    if (!key) continue;
    keyCount[key] = (keyCount[key] || 0) + 1;
  }
  res.duplicate_keys = Object.entries(keyCount)
    .filter(([, c]) => c > 1)
    .map(([k]) => k);

  const aliasCount = {};
  for (const [alias, key] of Object.entries(aliasMap || {})) {
    if (!alias) continue;
    aliasCount[alias] = (aliasCount[alias] || 0) + 1;
  }
  res.duplicate_aliases = Object.entries(aliasCount)
    .filter(([, c]) => c > 1)
    .map(([a]) => a);

  const tpl = currentTemplate();
  if (tpl && Array.isArray(tpl.fields)) {
    for (const f of tpl.fields) {
      if (!f?.label) continue;
      const alias = normalizeFieldLabel(f.label);
      const key = aliasMap[alias] || "";
      if (!key) res.unmapped_fields.push(f.label);
    }
  }
  return res;
}

function buildFieldDictionaryFromTemplate(tpl, prevMeta = null) {
  const dict = { standard_fields: [], aliases: {} };
  if (!tpl || !Array.isArray(tpl.fields)) return dict;
  for (const f of tpl.fields) {
    if (!f?.label) continue;
    const key = f.key || docgenKeyFromLabel(f.label, dict.standard_fields.length);
    dict.standard_fields.push({
      key,
      label: f.label,
      required: !!f.required,
      hint: f.hint || ""
    });
    const alias = normalizeFieldLabel(f.label);
    if (alias) dict.aliases[alias] = key;
  }
  const meta = prevMeta ? { ...defaultFieldDictionaryMeta(), ...prevMeta } : defaultFieldDictionaryMeta();
  meta.status = "draft";
  meta.updated_at = nowIso();
  meta.approvals = [];
  meta.change_log = Array.isArray(meta.change_log) ? meta.change_log : [];
  meta.change_log.unshift({
    action: "regenerated",
    from_template_id: tpl.template_id || null,
    from_template_version: tpl.version || null,
    by: api.user?.display_name || api.user?.username || "",
    at: nowIso()
  });
  meta.source = { kind: "template", template_id: tpl.template_id || null, template_version: tpl.version || null };
  dict.meta = meta;
  return dict;
}

function applyFieldDictionaryToTemplate(tpl) {
  if (!tpl || !Array.isArray(tpl.fields)) return { updated: 0 };
  const dict = docgenFieldDictionary();
  const standard = Array.isArray(dict.standard_fields) ? dict.standard_fields : [];
  const aliasMap = dict.aliases || {};
  const labelMap = new Map(standard.map((f) => [String(f.label || "").trim(), f.key]));
  let updated = 0;
  for (const f of tpl.fields) {
    if (!f?.label) continue;
    const alias = normalizeFieldLabel(f.label);
    const targetKey = aliasMap[alias] || labelMap.get(String(f.label || "").trim()) || "";
    if (targetKey && f.key !== targetKey) {
      f.key = targetKey;
      updated++;
    }
  }
  if (updated > 0) {
    tpl.updated_at = nowIso();
    saveTenantState();
  }
  return { updated };
}

function openDocgenDictDialog() {
  const dlg = $("docgenDictDialog");
  const ta = $("docgenDictText");
  const st = $("docgenDictStatus");
  if (!dlg || !ta || !st) return;
  st.textContent = "";
  ta.value = JSON.stringify(docgenFieldDictionary(), null, 2);
  dlg.showModal();
}

function saveDocgenDictDialog() {
  const ta = $("docgenDictText");
  const st = $("docgenDictStatus");
  if (!ta || !st) return;
  try {
    const parsed = JSON.parse(ta.value);
    if (!parsed || typeof parsed !== "object") throw new Error("字典必须为对象");
    const fields = Array.isArray(parsed.standard_fields) ? parsed.standard_fields : [];
    const aliases = parsed.aliases && typeof parsed.aliases === "object" ? parsed.aliases : {};
    const dict = { standard_fields: fields, aliases, meta: parsed.meta || {} };
    normalizeFieldDictionaryMeta(dict);
    state.docgen.field_dictionary = dict;
    saveTenantState();
    renderDocgenFieldDictionarySummary();
    st.textContent = "已保存字段字典。";
    $("docgenDictDialog")?.close();
  } catch (e) {
    st.textContent = `保存失败：${String(e?.message || e)}`;
  }
}

async function exportDocgenFieldDictionary() {
  const dict = docgenFieldDictionary();
  const txt = JSON.stringify(dict, null, 2);
  const integrity = await sha256HexOrNull(txt);
  const wrapped = JSON.stringify({ version: "v1", integrity_sha256: integrity, dict }, null, 2);
  downloadText(`docgen_field_dictionary_${Date.now()}.json`, wrapped, "application/json");
  addAudit("docgen_dict_exported", { integrity: integrity ? shortHash(integrity) : null });
}

async function importDocgenFieldDictionary(file) {
  if (isReadOnlyRole()) return;
  if (!file) return;
  const raw = await file.text();
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    alert("导入失败：不是合法 JSON。");
    return;
  }
  const dict = parsed?.dict || parsed;
  if (!dict || typeof dict !== "object") {
    alert("导入失败：字典格式错误。");
    return;
  }
  if (!Array.isArray(dict.standard_fields)) dict.standard_fields = [];
  if (!dict.aliases || typeof dict.aliases !== "object") dict.aliases = {};
  normalizeFieldDictionaryMeta(dict);
  state.docgen.field_dictionary = dict;
  saveTenantState();
  renderDocgenFieldDictionarySummary();
  addAudit("docgen_dict_imported", { fields: dict.standard_fields.length });
  alert("字段字典已导入。");
}

function defaultDocgenTypes() {
  return [
    {
      doc_type_id: "quality_manual",
      name: "质量手册",
      description: "质量管理体系总则与过程要求（可用于管理评审与外审准备）。",
      frameworks: ["nmpa_demo", "fda_demo", "eu_mdr_demo", "iso13485_demo"]
    },
    {
      doc_type_id: "sop_doc_control",
      name: "SOP（文件控制）",
      description: "文件控制程序/作业指导书，含版本、审批、作废与引用管理。",
      frameworks: ["nmpa_demo", "fda_demo", "eu_mdr_demo", "iso13485_demo"]
    },
    {
      doc_type_id: "risk_mgmt_plan",
      name: "风险管理计划",
      description: "基于 ISO 14971 的风险管理计划与控制策略。",
      frameworks: ["nmpa_demo", "fda_demo", "eu_mdr_demo", "iso13485_demo"]
    },
    {
      doc_type_id: "design_dev_plan",
      name: "设计开发计划",
      description: "研发项目计划、里程碑、评审、验证/确认与变更控制。",
      frameworks: ["nmpa_demo", "fda_demo", "eu_mdr_demo", "iso13485_demo"]
    }
  ];
}

function docgenTemplateSpec(typeId) {
  if (typeId === "quality_manual") {
    return {
      sections: [
        "目的与范围",
        "术语与缩略语",
        "组织与职责",
        "文件控制",
        "管理评审",
        "资源管理",
        "产品实现",
        "测量分析与改进"
      ],
      fields: ["公司名称", "质量方针", "质量目标", "适用法规/标准", "版本/变更号"]
    };
  }
  if (typeId === "sop_doc_control") {
    return {
      sections: ["目的", "范围", "职责", "流程", "记录/表单", "附件"],
      fields: ["文件编号", "版本", "生效日期", "编制/审核/批准"]
    };
  }
  if (typeId === "risk_mgmt_plan") {
    return {
      sections: ["目的", "适用范围", "产品信息", "风险管理团队与职责", "风险评估准则", "风险控制与验证计划", "残余风险评估", "变更与维护"],
      fields: ["产品名称", "型号/规格", "风险等级", "适用标准（ISO 14971 等）", "计划版本"]
    };
  }
  if (typeId === "design_dev_plan") {
    return {
      sections: ["项目概述", "设计输入", "设计输出", "评审计划", "验证/确认计划", "转产与设计转移", "变更控制", "里程碑与资源"],
      fields: ["项目名称", "产品型号", "计划周期", "版本", "负责人"]
    };
  }
  return { sections: defaultTemplateSkeleton().sections.map((s) => s.title), fields: defaultTemplateSkeleton().fields.map((f) => f.label) };
}

function docgenFrameworkVersions(frameworks) {
  const out = {};
  for (const fw of frameworks || []) {
    out[fw] = getReqBankVersionForFramework(fw) || null;
  }
  return out;
}

function docgenBuildMeta(payload, tpl, dt) {
  const frameworks = dt?.frameworks && dt.frameworks.length > 0 ? dt.frameworks : ["nmpa_demo", "fda_demo", "eu_mdr_demo"];
  const evidence = payload ? docgenEvidenceCoverageStats(payload) : null;
  return {
    system_version: api.server_version || "local",
    llm_mode: api.llm_mode || "mock",
    llm_model: api.llm_model || "",
    generated_at: payload?.generated_at || nowIso(),
    doc_type_id: dt?.doc_type_id || payload?.doc_type?.id || null,
    template_id: tpl?.template_id || null,
    reqbank_versions: docgenFrameworkVersions(frameworks),
    evidence_coverage: evidence,
    disclaimer_version: "v1"
  };
}

function buildDocgenTemplateForType(docType) {
  const ts = nowIso();
  const spec = docgenTemplateSpec(docType.doc_type_id);
  const sections = spec.sections.map((title, idx) => ({ section_id: `S-${idx + 1}`, title, required: idx < 6, notes: "" }));
  const fields = spec.fields.map((label, idx) => ({
    field_id: `F-${idx + 1}`,
    label,
    key: `field_${idx + 1}`,
    data_type: "text",
    required: idx < 3,
    hint: "",
    example: ""
  }));
  return {
    template_id: newTemplateId(),
    name: `${docType.name} 模板`,
    version: "1.0",
    created_at: ts,
    updated_at: ts,
    status: "draft",
    owner: "",
    approvals: [],
    change_log: [],
    doc_type_id: docType.doc_type_id,
    source: { kind: "builtin_docgen" },
    sections,
    fields
  };
}

function ensureDocgenDefaults() {
  ensureDocgenState();
  state.templates = Array.isArray(state.templates) ? state.templates : [];

  const defaults = defaultDocgenTypes();
  const existing = Array.isArray(state.docgen.doc_types) ? state.docgen.doc_types : [];
  const byId = new Map(existing.map((d) => [d.doc_type_id, d]));
  let changed = false;

  for (const def of defaults) {
    if (!byId.has(def.doc_type_id)) {
      byId.set(def.doc_type_id, { ...def, created_at: nowIso(), updated_at: nowIso(), template_id: null });
      changed = true;
    }
  }
  state.docgen.doc_types = Array.from(byId.values());

  for (const dt of state.docgen.doc_types) {
    if (!dt.doc_type_id) continue;
    const existingTpl =
      (dt.template_id && state.templates.find((t) => t && t.template_id === dt.template_id)) ||
      state.templates.find((t) => t && t.doc_type_id === dt.doc_type_id);
    if (existingTpl) {
      dt.template_id = existingTpl.template_id;
      continue;
    }
    const tpl = buildDocgenTemplateForType(dt);
    state.templates.unshift(tpl);
    dt.template_id = tpl.template_id;
    changed = true;
  }

  if (!state.docgen.prefs.selected_doc_type_id && state.docgen.doc_types.length > 0) {
    state.docgen.prefs.selected_doc_type_id = state.docgen.doc_types[0].doc_type_id;
  }
  const current = currentDocType();
  if (current?.template_id && current.template_id !== currentTemplateId()) {
    state.template_prefs = state.template_prefs || {};
    state.template_prefs.selected_template_id = current.template_id;
    changed = true;
  }
  if (changed && !isReadOnlyRole()) saveTenantState();
}

function currentDocType() {
  ensureDocgenState();
  const id = state.docgen.prefs?.selected_doc_type_id || null;
  if (!id) return state.docgen.doc_types[0] || null;
  return state.docgen.doc_types.find((d) => d.doc_type_id === id) || state.docgen.doc_types[0] || null;
}

function setCurrentDocType(id) {
  ensureDocgenState();
  state.docgen.prefs.selected_doc_type_id = id || null;
  const dt = currentDocType();
  if (dt?.template_id) setCurrentTemplate(dt.template_id);
  saveTenantState();
  renderDocgen();
}

function docgenDocxTemplates() {
  ensureDocgenState();
  return Array.isArray(state.docgen.docx_templates) ? state.docgen.docx_templates : [];
}

function docgenSelectedDocxTemplateId() {
  ensureDocgenState();
  return state.docgen.prefs?.selected_docx_template_id || null;
}

function setDocgenSelectedDocxTemplate(id) {
  ensureDocgenState();
  state.docgen.prefs.selected_docx_template_id = id || null;
  if (!isReadOnlyRole()) saveTenantState();
  renderDocgenDocxTemplates();
}

const DOCGEN_DOCX_CORE_TAGS = ["doc_title", "version", "generated_at", "doc_type_name", "sections", "fields"];

function docgenDocxTemplateCoverage(meta) {
  const tags = Array.isArray(meta?.tags_preview) ? meta.tags_preview.filter(Boolean) : [];
  const tagCount = Number.isFinite(meta?.tag_count) ? meta.tag_count : tags.length;
  const uniq = Array.from(new Set(tags));
  const fullList = tagCount > 0 && uniq.length >= tagCount;
  const found = DOCGEN_DOCX_CORE_TAGS.filter((t) => uniq.includes(t));
  const missing = DOCGEN_DOCX_CORE_TAGS.filter((t) => !uniq.includes(t));
  return {
    tag_count: tagCount,
    tags: uniq,
    core: DOCGEN_DOCX_CORE_TAGS.slice(),
    found,
    missing,
    full_list: fullList
  };
}

function renderDocgenDocxValidationText(meta) {
  if (!meta) return "未选择模板。";
  const coverage = docgenDocxTemplateCoverage(meta);
  const lines = [];
  lines.push(`模板：${meta.name || meta.template_id}`);
  lines.push(`template_id：${meta.template_id || "n/a"}`);
  lines.push(`标签数量：${coverage.tag_count || 0}`);
  if (!coverage.full_list && coverage.tag_count > 0 && coverage.tags.length > 0) {
    lines.push("提示：标签预览可能不完整（仅显示部分标签）。");
  }
  if (coverage.found.length > 0) lines.push(`核心变量已覆盖：${coverage.found.join("、")}`);
  if (coverage.missing.length > 0) lines.push(`核心变量缺失：${coverage.missing.join("、")}`);
  if (coverage.tags.length > 0) lines.push(`标签预览：${coverage.tags.join("、")}`);
  if (coverage.tags.length === 0) lines.push("标签预览为空：该模板可能未包含变量占位符。");
  lines.push("");
  lines.push("建议核心变量：doc_title, version, generated_at, doc_type_name, sections, fields");
  lines.push("示例：{{doc_title}}、{{version}}、{{#sections}}{{title}} - {{content}}{{/sections}}");
  return lines.join("\n");
}

function openDocgenDocxValidateDialog() {
  const dlg = $("docgenDocxValidateDialog");
  const pre = $("docgenDocxValidateText");
  if (!dlg || !pre) return;
  const currentId = docgenSelectedDocxTemplateId();
  const current = docgenDocxTemplates().find((t) => t.template_id === currentId) || null;
  pre.textContent = renderDocgenDocxValidationText(current);
  dlg.showModal();
}

function upsertDocgenDocxTemplate(meta) {
  if (!meta || !meta.template_id) return;
  const list = docgenDocxTemplates();
  const idx = list.findIndex((t) => t.template_id === meta.template_id);
  const next = { ...meta, updated_at: nowIso() };
  if (idx >= 0) list[idx] = { ...list[idx], ...next };
  else list.unshift(next);
  state.docgen.docx_templates = list;
  setDocgenSelectedDocxTemplate(meta.template_id);
}

function removeDocgenDocxTemplate(id) {
  if (!id) return;
  const list = docgenDocxTemplates().filter((t) => t.template_id !== id);
  state.docgen.docx_templates = list;
  if (docgenSelectedDocxTemplateId() === id) {
    state.docgen.prefs.selected_docx_template_id = null;
  }
  if (!isReadOnlyRole()) saveTenantState();
  renderDocgenDocxTemplates();
}

function docgenFieldValuesForTemplate(templateId) {
  ensureDocgenState();
  if (!templateId) return {};
  if (!state.docgen.field_values[templateId]) state.docgen.field_values[templateId] = {};
  return state.docgen.field_values[templateId];
}

function docgenSectionValuesForTemplate(templateId) {
  ensureDocgenState();
  if (!templateId) return {};
  if (!state.docgen.section_values[templateId]) state.docgen.section_values[templateId] = {};
  return state.docgen.section_values[templateId];
}

function docgenKeyFromLabel(label, idx) {
  const base = String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (base && /[a-z]/.test(base)) return base.slice(0, 32);
  return `field_${idx + 1}`;
}

function ensureTemplateFieldKeys(tpl) {
  if (!tpl || !Array.isArray(tpl.fields)) return;
  tpl.fields.forEach((f, idx) => {
    if (!f) return;
    if (!f.key) f.key = docgenKeyFromLabel(f.label, idx);
    if (!f.data_type) f.data_type = "text";
  });
}

function docgenValidateTemplate(tpl) {
  const errors = [];
  const warnings = [];
  const policy_errors = [];
  const policy_warnings = [];
  if (!tpl) return { ok: false, errors: ["未选择模板。"], warnings, policy_errors, policy_warnings };
  normalizeTemplateMeta(tpl);
  const dt = currentDocType();
  if (!tpl.name) warnings.push("模板名称为空。");
  if (!tpl.version) warnings.push("模板版本为空。");
  if (tpl.version && !TEMPLATE_VERSION_RE.test(tpl.version)) {
    policy_errors.push("模板版本建议采用 x.y 或 x.y.z 格式（例如 1.0 或 1.0.1）。");
  }
  if (!TEMPLATE_STATUS_SET.has(String(tpl.status || "draft"))) {
    policy_warnings.push(`模板状态未知：${tpl.status}`);
  }
  if (!tpl.owner) policy_warnings.push("模板 owner 未设置（建议标注责任人/部门）。");

  if (dt) {
    if (tpl.doc_type_id && tpl.doc_type_id !== dt.doc_type_id) {
      warnings.push(`模板 doc_type_id 与当前文档类型不一致：${tpl.doc_type_id} ≠ ${dt.doc_type_id}`);
    } else if (!tpl.doc_type_id) {
      warnings.push("模板未绑定 doc_type_id（建议绑定）。");
    }
  }

  const sections = Array.isArray(tpl.sections) ? tpl.sections : [];
  if (sections.length === 0) errors.push("模板未包含任何章节。");
  const secIdSet = new Set();
  const secTitleSet = new Set();
  for (const s of sections) {
    if (!s) continue;
    if (!s.section_id) warnings.push("存在未设置 section_id 的章节。");
    else if (!/^S-\d+$/.test(String(s.section_id))) policy_warnings.push(`章节 ID 建议使用 S-数字 格式：${s.section_id}`);
    else if (secIdSet.has(s.section_id)) errors.push(`章节 ID 重复：${s.section_id}`);
    else secIdSet.add(s.section_id);
    const title = String(s.title || "").trim();
    if (!title) errors.push("存在空章节标题。");
    else if (secTitleSet.has(title)) warnings.push(`章节标题重复：${title}`);
    else secTitleSet.add(title);
  }

  ensureTemplateFieldKeys(tpl);
  const fields = Array.isArray(tpl.fields) ? tpl.fields : [];
  if (fields.length === 0) errors.push("模板未包含任何字段。");
  const fieldIdSet = new Set();
  const fieldKeySet = new Set();
  const fieldLabelSet = new Set();
  const allowedTypes = new Set(["text", "number", "date", "list"]);
  for (const f of fields) {
    if (!f) continue;
    if (!f.field_id) warnings.push("存在未设置 field_id 的字段。");
    else if (!/^F-\d+$/.test(String(f.field_id))) policy_warnings.push(`字段 ID 建议使用 F-数字 格式：${f.field_id}`);
    else if (fieldIdSet.has(f.field_id)) errors.push(`字段 ID 重复：${f.field_id}`);
    else fieldIdSet.add(f.field_id);
    const label = String(f.label || "").trim();
    if (!label) errors.push("存在空字段名称。");
    else if (fieldLabelSet.has(label)) warnings.push(`字段名称重复：${label}`);
    else fieldLabelSet.add(label);
    const key = String(f.key || "").trim();
    if (!key) policy_errors.push(`字段缺少 key：${label || f.field_id || "unknown"}`);
    else if (fieldKeySet.has(key)) warnings.push(`字段 key 重复：${key}`);
    else fieldKeySet.add(key);
    if (key && !TEMPLATE_KEY_RE.test(key)) policy_errors.push(`字段 key 命名不规范：${key}`);
    if (!f.data_type) policy_errors.push(`字段缺少 data_type：${label || key}`);
    if (f.data_type && !allowedTypes.has(f.data_type)) warnings.push(`字段类型未知：${label || key} -> ${f.data_type}`);
  }

  if (dt) {
    const spec = docgenTemplateSpec(dt.doc_type_id);
    const reqSections = spec.sections || [];
    const reqFields = spec.fields || [];
    const missingSec = reqSections.filter((title) => !secTitleSet.has(title));
    const missingField = reqFields.filter((label) => !fieldLabelSet.has(label));
    if (missingSec.length > 0) warnings.push(`缺少建议章节：${missingSec.slice(0, 6).join("、")}${missingSec.length > 6 ? "…" : ""}`);
    if (missingField.length > 0) warnings.push(`缺少建议字段：${missingField.slice(0, 6).join("、")}${missingField.length > 6 ? "…" : ""}`);
  }

  return { ok: errors.length === 0, errors, warnings, policy_errors, policy_warnings };
}

let _docgenEvidenceTarget = null;
let _docgenEvidenceResolveTarget = null;
let _docgenEvidenceResolveCache = null;

function docgenEvidenceDocs() {
  return evidenceDocs().slice(0, 200);
}

function docgenEvidenceLabel(doc) {
  const status = doc?.status || "n/a";
  const anchor = doc?.anchor_hint ? ` · ${doc.anchor_hint}` : "";
  return `${doc.doc_id} · ${doc.title || doc.doc_type || "证据"} · ${status}${anchor}`;
}

function docgenNormalizeSources(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const s of list) {
    const id = String(s?.doc_id || s || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ doc_id: id });
  }
  return out;
}

function docgenSourcesForValue(values, key) {
  const src = values?.[key]?.sources;
  return docgenNormalizeSources(src);
}

function docgenUpdateSources(values, key, sources) {
  values[key] = values[key] || {};
  values[key].sources = docgenNormalizeSources(sources);
  values[key].updated_at = nowIso();
}

function docgenSourceSummary(sources) {
  if (!sources || sources.length === 0) return "未关联";
  const docs = docgenEvidenceDocs();
  const map = new Map(docs.map((d) => [d.doc_id, d]));
  const parts = sources.slice(0, 3).map((s) => {
    const doc = map.get(s.doc_id);
    if (!doc) return s.doc_id;
    const anchor = doc.anchor_hint ? `@${doc.anchor_hint}` : "";
    return `${doc.doc_id}${anchor}·${doc.title || doc.doc_type || "证据"}`;
  });
  const more = sources.length > 3 ? ` +${sources.length - 3}` : "";
  return `${parts.join("，")}${more}`;
}

function docgenProductSources() {
  ensureDocgenState();
  if (!state.docgen.product_sources || typeof state.docgen.product_sources !== "object") state.docgen.product_sources = {};
  return state.docgen.product_sources;
}

function docgenProductSourcesForKey(key) {
  const map = docgenProductSources();
  const entry = map[key] || {};
  return {
    source: entry.source || "",
    sources: docgenNormalizeSources(entry.sources || [])
  };
}

function docgenUpdateProductSources(key, sources) {
  const map = docgenProductSources();
  map[key] = map[key] || {};
  map[key].sources = docgenNormalizeSources(sources);
  if (map[key].sources.length > 0) map[key].source = "evidence";
  map[key].updated_at = nowIso();
}

function docgenProductSourceSummary(key) {
  const entry = docgenProductSourcesForKey(key);
  return docgenSourceSummary(entry.sources);
}

function openDocgenEvidenceDialog(target) {
  const dlg = $("docgenEvidenceDialog");
  if (!dlg) return;
  _docgenEvidenceTarget = target;
  const hint = $("docgenEvidenceHint");
  const listWrap = $("docgenEvidenceList");
  if (hint) hint.textContent = target?.title ? `目标：${target.title}` : "选择证据";
  if (!listWrap) return;
  listWrap.innerHTML = "";
  const docs = docgenEvidenceDocs();
  const selectedIds = new Set((target?.sources || []).map((s) => s.doc_id));
  for (const doc of docs) {
    const card = document.createElement("label");
    card.className = "card";
    const checked = selectedIds.has(doc.doc_id) ? "checked" : "";
    card.innerHTML = `
      <div class="cardTop">
        <div class="cardTitle">${doc.doc_id || ""}</div>
        <div class="pill ${doc.status === "approved" ? "ok" : ""}">${doc.status || "n/a"}</div>
      </div>
      <div class="cardBody">
        <label class="field"><input type="checkbox" data-docgen-evidence="${doc.doc_id}" ${checked}/> ${docgenEvidenceLabel(doc)}</label>
      </div>
    `;
    listWrap.appendChild(card);
  }
  dlg.showModal();
}

function collectDocgenEvidenceSelection() {
  const listWrap = $("docgenEvidenceList");
  if (!listWrap) return [];
  const selected = [];
  listWrap.querySelectorAll("[data-docgen-evidence]").forEach((el) => {
    if (el.checked) selected.push({ doc_id: el.getAttribute("data-docgen-evidence") });
  });
  return selected;
}

function applyDocgenEvidenceSelection() {
  if (!_docgenEvidenceTarget) return;
  const tpl = currentTemplate();
  if (!tpl) return;
  const selected = collectDocgenEvidenceSelection();
  if (_docgenEvidenceTarget.kind === "section") {
    const values = docgenSectionValuesForTemplate(tpl.template_id);
    docgenUpdateSources(values, _docgenEvidenceTarget.key, selected);
  } else if (_docgenEvidenceTarget.kind === "field") {
    const values = docgenFieldValuesForTemplate(tpl.template_id);
    docgenUpdateSources(values, _docgenEvidenceTarget.key, selected);
  } else if (_docgenEvidenceTarget.kind === "product") {
    docgenUpdateProductSources(_docgenEvidenceTarget.key, selected);
  }
  saveTenantState();
  renderDocgenFieldValues();
  renderDocgenSectionValues();
  renderDocgenProductSourcesTable();
  renderDocgenEvidenceSummary();
  renderDocgenEvidenceMatrix();
  renderDocgenQuality();
}

const DOCGEN_DOC_TYPE_ALIASES = {
  intended_use: ["intended_use", "product_overview", "overview", "product_use", "product_scope"],
  if_u: ["if_u", "ifu", "instruction_for_use", "instruction", "labeling", "label"],
  risk_mgmt: ["risk_mgmt", "rm", "risk", "risk_report"],
  vv_report: ["vv_report", "vv", "verification", "validation", "test", "performance"],
  labeling: ["labeling", "label", "symbol"],
  software_doc: ["software_doc", "sw", "software", "sw_change", "software_change"],
  doc_control: ["doc_control", "sop_doc_control", "document_control", "docctrl"]
};

function docgenEvidenceStrategy() {
  ensureDocgenState();
  const defaults = {
    max_docs_per_target: 2,
    max_docs_per_type: 1,
    prefer_admissible: true,
    allow_non_admissible_fallback: true,
    weights: {
      status_effective: 18,
      status_approved: 12,
      status_controlled: 10,
      status_draft: 4,
      admissible: 10,
      effective_ok: 6,
      effective_unknown: 0,
      effective_not_yet: -6,
      effective_expired: -12,
      applicable_ok: 6,
      applicable_unknown: 0,
      applicable_not: -8,
      doc_type_match: 10,
      keyword_hit: 2,
      anchor_hint: 2,
      version_recency: 4,
      content_present: 2
    }
  };
  const prefs = state.docgen?.prefs?.evidence_strategy || {};
  return {
    ...defaults,
    ...prefs,
    weights: { ...defaults.weights, ...(prefs.weights || {}) }
  };
}

function docgenNormalizeDocTypeKey(dt) {
  return String(dt || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function docgenDocTypeMatchesHint(docType, evidenceTypes) {
  if (!docType) return false;
  const dt = docgenNormalizeDocTypeKey(docType);
  for (const t of evidenceTypes || []) {
    const aliases = DOCGEN_DOC_TYPE_ALIASES[t] || [t];
    for (const a of aliases) {
      const key = docgenNormalizeDocTypeKey(a);
      if (!key) continue;
      if (dt === key || dt.includes(key) || key.includes(dt)) return true;
    }
  }
  return false;
}

function docgenVersionScore(version) {
  const raw = String(version || "").trim();
  if (!raw) return 0;
  let base = 0;
  let rest = raw;
  const letter = raw.match(/^([A-Za-z])(?:[\\.-]?)(.*)$/);
  if (letter) {
    base = letter[1].toUpperCase().charCodeAt(0) - 64;
    rest = letter[2] || "";
  }
  const nums = (rest.match(/\d+/g) || []).map((x) => Number(x));
  if (base === 0 && nums.length === 0) return 0;
  let score = base * 1000000;
  for (const n of nums.slice(0, 3)) {
    score = score * 100 + (Number.isFinite(n) ? n : 0);
  }
  return score;
}

function docgenDocTypeMaxVersion(docs) {
  const map = new Map();
  for (const d of docs || []) {
    const dt = d?.doc_type;
    if (!dt) continue;
    const val = docgenVersionScore(d.version);
    if (!map.has(dt) || val > map.get(dt)) map.set(dt, val);
  }
  return map;
}

function docgenEvidenceKeywordScore(doc, keywords) {
  if (!doc) return 0;
  const hay = `${doc.title || ""} ${doc.doc_type || ""} ${doc.excerpt || ""}`;
  let hits = 0;
  for (const k of keywords || []) {
    if (!k) continue;
    if (includesAny(hay, [k])) hits += 1;
  }
  return hits;
}

function docgenEvidenceScore(doc, ctx) {
  const strategy = docgenEvidenceStrategy();
  const w = strategy.weights;
  const product = ctx?.product || {};
  const policy = ctx?.policy || ensureEvidencePolicy();
  const keywords = ctx?.keywords || [];
  const suggestedTypes = ctx?.suggestedTypes || [];
  const mappedDocTypes = ctx?.mappedDocTypes || [];
  const maxVersion = ctx?.maxVersion || new Map();

  let score = 0;
  const status = doc?.status || "";
  if (status === "effective") score += w.status_effective;
  else if (status === "approved") score += w.status_approved;
  else if (status === "controlled") score += w.status_controlled;
  else if (status === "draft") score += w.status_draft;

  const admission = evidenceAdmissionStatus(doc, policy, product || {});
  if (admission.ok) score += w.admissible;

  const eff = evidenceEffectiveStatus(doc);
  if (eff === "ok") score += w.effective_ok;
  else if (eff === "not_yet") score += w.effective_not_yet;
  else if (eff === "expired") score += w.effective_expired;
  else score += w.effective_unknown;

  const app = evidenceAppliesToProduct(doc, product || {});
  if (app === "ok") score += w.applicable_ok;
  else if (app === "not_applicable") score += w.applicable_not;
  else score += w.applicable_unknown;

  if (mappedDocTypes.includes(doc?.doc_type) || docgenDocTypeMatchesHint(doc?.doc_type, suggestedTypes)) {
    score += w.doc_type_match;
  }

  const hits = docgenEvidenceKeywordScore(doc, keywords);
  score += hits * w.keyword_hit;

  if (doc?.anchor_hint) score += w.anchor_hint;
  if (String(doc?.excerpt || "").trim().length >= 20) score += w.content_present;

  const max = doc?.doc_type ? maxVersion.get(doc.doc_type) : 0;
  const v = docgenVersionScore(doc?.version);
  if (max && v) score += (v / max) * w.version_recency;

  return { score, admissible: admission.ok, keyword_hits: hits };
}

function docgenFieldSynonyms(label, key = "") {
  const dict = docgenFieldDictionary();
  const aliases = dict.aliases || {};
  const standard = Array.isArray(dict.standard_fields) ? dict.standard_fields : [];
  const out = new Set();
  if (label) out.add(label);
  if (key) out.add(key);

  const norm = normalizeFieldLabel;
  let std = standard.find((f) => norm(f?.label) === norm(label));
  if (!std && key) std = standard.find((f) => f?.key === key);
  if (!std) {
    const aliasKey = aliases[norm(label)];
    if (aliasKey) std = standard.find((f) => f?.key === aliasKey);
  }
  if (std?.label) out.add(std.label);
  if (std?.key) out.add(std.key);
  if (std?.key) {
    for (const [alias, k] of Object.entries(aliases)) {
      if (k === std.key) out.add(alias);
    }
  }
  return Array.from(out).filter((x) => String(x || "").trim().length > 0);
}

function docgenSuggestedEvidenceTypes(text) {
  const t = String(text || "");
  const hints = [];
  if (includesAny(t, ["风险", "危害", "残余", "控制措施"]) || /risk/i.test(t)) hints.push("risk_mgmt");
  if (includesAny(t, ["验证", "确认", "性能", "试验", "测试"])) hints.push("vv_report");
  if (includesAny(t, ["说明书", "标签", "IFU", "禁忌", "警示语"])) hints.push("if_u");
  if (includesAny(t, ["预期用途", "适用范围", "产品概述", "用途"])) hints.push("intended_use");
  if (includesAny(t, ["软件", "版本", "变更", "配置"])) hints.push("software_doc");
  if (includesAny(t, ["文件控制", "受控文件", "SOP"])) hints.push("doc_control");
  if (includesAny(t, ["符号", "标签清单"])) hints.push("labeling");
  return Array.from(new Set(hints));
}

function docgenEvidenceKeywordsForTarget(text, extra = []) {
  const tokens = extractKeywords(text || "");
  const more = Array.isArray(extra) ? extra : [];
  return Array.from(new Set(tokens.concat(more).map((x) => String(x || "").trim()).filter((x) => x.length >= 2))).slice(0, 16);
}

function docgenRankEvidenceDocs(target, opts = {}) {
  const docs = docgenEvidenceDocs();
  const product = opts.product || state.docgen?.product_meta || {};
  const policy = opts.policy || ensureEvidencePolicy();
  const targetText = target?.text || "";
  const suggestedTypes = docgenSuggestedEvidenceTypes(targetText).concat(target?.types || []);
  const mappedDocTypes = mappedDocTypesForEvidenceTypes(suggestedTypes);
  const keywords = docgenEvidenceKeywordsForTarget(targetText, target?.keywords || []);
  const maxVersion = docgenDocTypeMaxVersion(docs);

  const scored = [];
  for (const doc of docs) {
    if (!doc) continue;
    if (opts.exclude_doc_control && isDocControlDoc(doc)) continue;
    const res = docgenEvidenceScore(doc, { product, policy, keywords, suggestedTypes, mappedDocTypes, maxVersion });
    scored.push({ doc, score: res.score, admissible: res.admissible, keyword_hits: res.keyword_hits });
  }
  scored.sort((a, b) => b.score - a.score);
  return { scored, suggestedTypes, mappedDocTypes, keywords };
}

function docgenSelectEvidenceDocs(target, opts = {}) {
  const strategy = docgenEvidenceStrategy();
  const res = docgenRankEvidenceDocs(target, opts);
  const scored = res.scored;
  const prefer = strategy.prefer_admissible;
  const admissible = scored.filter((s) => s.admissible);
  let pool = scored;
  if (prefer && admissible.length > 0) pool = admissible;
  else if (prefer && admissible.length === 0 && !strategy.allow_non_admissible_fallback) pool = [];

  const selected = [];
  const usedTypes = {};

  const takeDoc = (item) => {
    if (!item?.doc) return false;
    if (selected.length >= strategy.max_docs_per_target) return false;
    const dt = item.doc.doc_type || "_";
    if (strategy.max_docs_per_type > 0 && (usedTypes[dt] || 0) >= strategy.max_docs_per_type) return false;
    selected.push(item.doc);
    usedTypes[dt] = (usedTypes[dt] || 0) + 1;
    return true;
  };

  if (res.mappedDocTypes && res.mappedDocTypes.length > 0) {
    for (const dt of res.mappedDocTypes) {
      const best = pool.find((p) => p.doc?.doc_type === dt);
      if (best) takeDoc(best);
    }
  }
  for (const item of pool) {
    if (selected.length >= strategy.max_docs_per_target) break;
    takeDoc(item);
  }

  return selected;
}

function docgenSuggestEvidenceDocs(text, opts = {}) {
  const target = { text: text || "", kind: "auto" };
  const selected = docgenSelectEvidenceDocs(target, opts);
  return selected.map((d) => ({ doc_id: d.doc_id }));
}

function docgenBuildEvidenceConflictReport(payload, tpl) {
  if (!payload || !tpl) return { conflicts: [] };
  const strategy = docgenEvidenceStrategy();
  const policy = ensureEvidencePolicy();
  const product = payload.product || {};
  const docs = docgenEvidenceDocs();
  const maxVersion = docgenDocTypeMaxVersion(docs);
  const maxPerTarget = Math.max(1, strategy.max_docs_per_target || 1);

  const conflicts = [];
  const addConflict = (kind, key, label, sources) => {
    if (!sources || sources.length <= maxPerTarget) return;
    const scored = [];
    const mappedDocTypes = [];
    const keywords = docgenEvidenceKeywordsForTarget(label || "", []);
    const suggestedTypes = docgenSuggestedEvidenceTypes(label || "");
    for (const src of sources) {
      const doc = docs.find((d) => d.doc_id === src.doc_id);
      if (!doc) continue;
      const res = docgenEvidenceScore(doc, { product, policy, keywords, suggestedTypes, mappedDocTypes, maxVersion });
      scored.push({
        doc_id: doc.doc_id,
        title: doc.title,
        doc_type: doc.doc_type,
        status: doc.status,
        score: res.score,
        admissible: res.admissible,
        keyword_hits: res.keyword_hits,
        anchor: doc.anchor_hint || ""
      });
    }
    scored.sort((a, b) => b.score - a.score);
    conflicts.push({ kind, key, label, sources: scored, limit: maxPerTarget });
  };

  for (const s of payload.sections || []) {
    addConflict("section", s.section_id, s.title || "章节", docgenNormalizeSources(s.sources || []));
  }
  for (const f of payload.fields || []) {
    addConflict("field", f.field_id, f.label || f.key || "字段", docgenNormalizeSources(f.sources || []));
  }
  for (const pf of DOCGEN_PRODUCT_FIELDS) {
    const entry = payload.product_sources?.[pf.key] || {};
    addConflict("product", pf.key, pf.label || pf.key, docgenNormalizeSources(entry.sources || []));
  }

  return { conflicts };
}

function docgenEvidenceConflictReport(payload, tpl) {
  return docgenBuildEvidenceConflictReport(payload, tpl);
}

function docgenResolveEvidenceForTarget(target) {
  const payload = buildDocgenPayload();
  const tpl = currentTemplate();
  if (!payload || !tpl) return null;
  const report = docgenBuildEvidenceConflictReport(payload, tpl);
  const conflict = report.conflicts.find((c) => c.kind === target.kind && c.key === target.key);
  return conflict || null;
}

function openDocgenEvidenceResolveDialog(target) {
  const dlg = $("docgenEvidenceResolveDialog");
  if (!dlg) return;
  _docgenEvidenceResolveTarget = target;
  const conflict = docgenResolveEvidenceForTarget(target);
  _docgenEvidenceResolveCache = conflict;
  const list = $("docgenEvidenceResolveList");
  if (!list) return;
  list.innerHTML = "";
  const applyBtn = $("docgenEvidenceResolveApplyBtn");
  if (applyBtn) applyBtn.disabled = isReadOnlyRole();
  const titleChip = $("docgenResolveTarget");
  if (titleChip) titleChip.textContent = `${target.kind}:${target.title || target.key}`;
  const hintChip = $("docgenResolveHint");
  if (hintChip) hintChip.textContent = conflict ? `建议保留 ≤ ${conflict.limit} 份` : "未发现冲突";

  if (!conflict || conflict.sources.length === 0) {
    list.innerHTML = "<div class=\"empty\">无可处理冲突项。</div>";
    dlg.showModal();
    return;
  }

  const preselect = new Set(conflict.sources.slice(0, Math.max(1, conflict.limit || 1)).map((s) => s.doc_id));
  for (const src of conflict.sources) {
    const card = document.createElement("label");
    card.className = "card";
    const checked = preselect.has(src.doc_id) ? "checked" : "";
    card.innerHTML = `
      <div class="cardTop">
        <div class="cardTitle">${src.doc_id || ""}</div>
        <div class="pill ${src.admissible ? "ok" : "warn"}">score ${src.score.toFixed(1)}</div>
      </div>
      <div class="cardBody">
        <label class="field">
          <input type="checkbox" data-docgen-resolve="${src.doc_id}" ${checked} />
          ${src.title || src.doc_type || "证据"} · ${src.status || "n/a"}${src.anchor ? ` · ${src.anchor}` : ""}
        </label>
      </div>
    `;
    list.appendChild(card);
  }
  dlg.showModal();
}

function applyDocgenEvidenceResolveSelection() {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改证据关联。");
    return;
  }
  if (!_docgenEvidenceResolveTarget || !_docgenEvidenceResolveCache) return;
  const list = $("docgenEvidenceResolveList");
  if (!list) return;
  const selected = [];
  list.querySelectorAll("[data-docgen-resolve]").forEach((el) => {
    if (el.checked) selected.push({ doc_id: el.getAttribute("data-docgen-resolve") });
  });
  if (selected.length === 0) {
    alert("请至少选择一个证据。");
    return;
  }
  const target = _docgenEvidenceResolveTarget;
  const tpl = currentTemplate();
  if (!tpl) return;
  const payload = buildDocgenPayload();
  const strategy = docgenEvidenceStrategy();
  if (target.kind === "section") {
    const values = docgenSectionValuesForTemplate(tpl.template_id);
    docgenUpdateSources(values, target.key, selected);
  } else if (target.kind === "field") {
    const values = docgenFieldValuesForTemplate(tpl.template_id);
    docgenUpdateSources(values, target.key, selected);
  } else if (target.kind === "product") {
    docgenUpdateProductSources(target.key, selected);
  }
  addAudit("docgen_conflict_resolved", {
    kind: target.kind,
    key: target.key,
    label: target.title || target.key,
    template_id: tpl.template_id,
    template_name: tpl.name,
    doc_type: payload?.doc_type || null,
    limit: Math.max(1, strategy.max_docs_per_target || 1),
    role: state.role,
    selected: selected.map((s) => s.doc_id)
  });
  saveTenantState();
  renderDocgenFieldValues();
  renderDocgenSectionValues();
  renderDocgenProductSourcesTable();
  renderDocgenEvidenceSummary();
  renderDocgenEvidenceMatrix();
  renderDocgenEvidenceConflictList();
  renderDocgenQuality();
  $("docgenEvidenceResolveDialog")?.close();
}

function docgenConflictFilterDefaults() {
  return { kind: "all", query: "", sort: "count_desc" };
}

function docgenConflictFilterState() {
  ensureDocgenState();
  const defaults = docgenConflictFilterDefaults();
  if (!state.docgen.prefs.conflict_filters || typeof state.docgen.prefs.conflict_filters !== "object") {
    state.docgen.prefs.conflict_filters = { ...defaults };
  } else {
    state.docgen.prefs.conflict_filters = { ...defaults, ...state.docgen.prefs.conflict_filters };
  }
  return state.docgen.prefs.conflict_filters;
}

function syncDocgenConflictFiltersUI() {
  const filters = docgenConflictFilterState();
  if ($("docgenConflictKindFilter")) $("docgenConflictKindFilter").value = filters.kind || "all";
  if ($("docgenConflictSort")) $("docgenConflictSort").value = filters.sort || "count_desc";
  if ($("docgenConflictQuery")) $("docgenConflictQuery").value = filters.query || "";
}

function readDocgenConflictFiltersFromUI(persist = false) {
  const filters = docgenConflictFilterState();
  const kindEl = $("docgenConflictKindFilter");
  const sortEl = $("docgenConflictSort");
  const queryEl = $("docgenConflictQuery");
  if (kindEl) filters.kind = kindEl.value || "all";
  if (sortEl) filters.sort = sortEl.value || "count_desc";
  if (queryEl) filters.query = String(queryEl.value || "");
  if (persist) saveTenantState();
  return { ...filters };
}

function applyDocgenConflictFilters(conflicts, filters) {
  let out = Array.isArray(conflicts) ? conflicts.slice() : [];
  const kind = filters?.kind || "all";
  if (kind !== "all") out = out.filter((c) => c.kind === kind);
  const query = String(filters?.query || "").trim().toLowerCase();
  if (query) {
    out = out.filter((c) => {
      const parts = [c.label || "", c.key || "", c.kind || ""];
      for (const s of c.sources || []) {
        parts.push(`${s.doc_id || ""} ${s.title || ""} ${s.doc_type || ""}`);
      }
      return parts.join(" ").toLowerCase().includes(query);
    });
  }
  const sort = filters?.sort || "count_desc";
  if (sort === "score_desc") {
    out.sort((a, b) => (b.sources?.[0]?.score || 0) - (a.sources?.[0]?.score || 0));
  } else if (sort === "alpha") {
    out.sort((a, b) => String(a.label || a.key || "").localeCompare(String(b.label || b.key || ""), "zh-Hans-CN", { numeric: true }));
  } else {
    out.sort((a, b) => (b.sources?.length || 0) - (a.sources?.length || 0));
  }
  return out;
}

function resetDocgenConflictFilters() {
  const filters = docgenConflictFilterState();
  Object.assign(filters, docgenConflictFilterDefaults());
  syncDocgenConflictFiltersUI();
  saveTenantState();
  renderDocgenEvidenceConflictList();
}

function docgenConflictHistoryDefaults() {
  return { mode: "all", query: "", limit: 40 };
}

function docgenConflictHistoryFilterState() {
  ensureDocgenState();
  const defaults = docgenConflictHistoryDefaults();
  if (!state.docgen.prefs.conflict_history_filters || typeof state.docgen.prefs.conflict_history_filters !== "object") {
    state.docgen.prefs.conflict_history_filters = { ...defaults };
  } else {
    state.docgen.prefs.conflict_history_filters = { ...defaults, ...state.docgen.prefs.conflict_history_filters };
  }
  return state.docgen.prefs.conflict_history_filters;
}

function docgenConflictSignerState() {
  ensureDocgenState();
  if (!state.docgen.prefs.conflict_signer || typeof state.docgen.prefs.conflict_signer !== "object") {
    state.docgen.prefs.conflict_signer = { name: "", type: "primary", role: "", note: "" };
  }
  return state.docgen.prefs.conflict_signer;
}

function syncDocgenConflictHistoryFiltersUI() {
  const filters = docgenConflictHistoryFilterState();
  if ($("docgenConflictHistoryMode")) $("docgenConflictHistoryMode").value = filters.mode || "all";
  if ($("docgenConflictHistoryLimit")) $("docgenConflictHistoryLimit").value = String(filters.limit || 40);
  if ($("docgenConflictHistoryQuery")) $("docgenConflictHistoryQuery").value = filters.query || "";
}

function syncDocgenConflictSignerUI() {
  const signer = docgenConflictSignerState();
  if ($("docgenConflictSignerName")) $("docgenConflictSignerName").value = signer.name || "";
  if ($("docgenConflictSignerType")) $("docgenConflictSignerType").value = signer.type || "primary";
  if ($("docgenConflictSignerRole")) $("docgenConflictSignerRole").value = signer.role || "";
  if ($("docgenConflictSignerNote")) $("docgenConflictSignerNote").value = signer.note || "";
}

function readDocgenConflictHistoryFiltersFromUI(persist = false) {
  const filters = docgenConflictHistoryFilterState();
  const modeEl = $("docgenConflictHistoryMode");
  const limitEl = $("docgenConflictHistoryLimit");
  const queryEl = $("docgenConflictHistoryQuery");
  if (modeEl) filters.mode = modeEl.value || "all";
  if (limitEl) filters.limit = Number(limitEl.value) || 40;
  if (queryEl) filters.query = String(queryEl.value || "");
  if (persist) saveTenantState();
  return { ...filters };
}

function readDocgenConflictSignerFromUI(persist = false) {
  const signer = docgenConflictSignerState();
  const nameEl = $("docgenConflictSignerName");
  const typeEl = $("docgenConflictSignerType");
  const roleEl = $("docgenConflictSignerRole");
  const noteEl = $("docgenConflictSignerNote");
  if (nameEl) signer.name = String(nameEl.value || "").trim();
  if (typeEl) signer.type = typeEl.value || "primary";
  if (roleEl) signer.role = String(roleEl.value || "").trim();
  if (noteEl) signer.note = String(noteEl.value || "").trim();
  if (persist) saveTenantState();
  return { ...signer };
}

function docgenConflictHistoryEntries() {
  const entries = Array.isArray(state.audit) ? state.audit : [];
  const out = [];
  for (const e of entries) {
    if (
      !e ||
      (e.event !== "docgen_conflict_resolved" &&
        e.event !== "docgen_conflict_batch_resolved" &&
        e.event !== "docgen_conflict_history_signed")
    )
      continue;
    const d = e.details || {};
    const isBatch = e.event === "docgen_conflict_batch_resolved";
    const isSign = e.event === "docgen_conflict_history_signed";
    const docTypeName = d.doc_type?.name || d.doc_type?.id || d.doc_type || "";
    out.push({
      ts: e.ts,
      event: e.event,
      mode: isSign ? "sign" : isBatch ? "batch" : "single",
      kind: d.kind || "",
      key: d.key || "",
      label: d.label || "",
      selected: Array.isArray(d.selected) ? d.selected : [],
      selected_count: Array.isArray(d.selected) ? d.selected.length : 0,
      targets: Number.isFinite(Number(d.targets)) ? Number(d.targets) : null,
      kept: Number.isFinite(Number(d.kept)) ? Number(d.kept) : null,
      template_id: d.template_id || "",
      template_name: d.template_name || "",
      doc_type: docTypeName,
      limit: d.limit || null,
      role: d.role || "",
      filter: d.filter || null,
      signer_name: d.signer_name || "",
      signer_type: d.signer_type || "",
      signer_role: d.signer_role || "",
      signer_note: d.signer_note || "",
      signature_id: d.signature_id || "",
      conflict_summary: d.conflict_summary || null
    });
  }
  return out;
}

function applyDocgenConflictHistoryFilters(entries, filters) {
  let out = Array.isArray(entries) ? entries.slice() : [];
  const mode = filters?.mode || "all";
  if (mode !== "all") out = out.filter((e) => e.mode === mode);
  const query = String(filters?.query || "").trim().toLowerCase();
  if (query) {
    out = out.filter((e) => {
      const parts = [
        e.mode,
        e.kind,
        e.key,
        e.label,
        e.template_id,
        e.template_name,
        e.doc_type,
        e.role,
        ...(e.selected || [])
      ];
      return parts.join(" ").toLowerCase().includes(query);
    });
  }
  const limit = Number(filters?.limit) || 40;
  if (limit > 0) out = out.slice(0, limit);
  return out;
}

function renderDocgenEvidenceConflictHistoryList() {
  const list = $("docgenEvidenceConflictHistoryList");
  if (!list) return;
  list.innerHTML = "";
  const entries = docgenConflictHistoryEntries();
  const filters = readDocgenConflictHistoryFiltersFromUI(false);
  const filtered = applyDocgenConflictHistoryFilters(entries, filters);
  if ($("docgenConflictHistoryCount")) $("docgenConflictHistoryCount").textContent = `记录 ${filtered.length} / 全部 ${entries.length}`;
  if (entries.length === 0) {
    list.innerHTML = "<div class=\"empty\">暂无冲突处理记录。</div>";
    return;
  }
  if (filtered.length === 0) {
    list.innerHTML = "<div class=\"empty\">没有匹配当前筛选的记录。</div>";
    return;
  }
  for (const item of filtered) {
    const card = document.createElement("div");
    card.className = "card";
    const top = document.createElement("div");
    top.className = "cardTop";
    const title = document.createElement("div");
    title.className = "cardTitle";
    if (item.mode === "sign") {
      const tag = item.signer_type === "review" ? "复核" : "主签";
      title.textContent = `签名确认（${tag}）：${item.signer_name || "未署名"}`;
    } else {
      title.textContent =
        item.mode === "batch"
          ? `批量处理 · ${item.targets || 0} 项`
          : `${item.kind || "目标"}：${item.label || item.key || "字段"}`;
    }
    const pill = document.createElement("div");
    pill.className = "pill";
    if (item.mode === "sign") {
      pill.textContent = item.conflict_summary?.total ? `冲突 ${item.conflict_summary.total}` : "签名";
    } else {
      pill.textContent = item.mode === "batch" ? `保留 ${item.kept || 0}` : `保留 ${item.selected_count || 0}`;
    }
    top.appendChild(title);
    top.appendChild(pill);
    const body = document.createElement("div");
    body.className = "cardBody";
    const lines = [];
    lines.push(`时间：${item.ts || ""}`);
    if (item.template_name || item.template_id) lines.push(`模板：${item.template_name || item.template_id}`);
    if (item.doc_type) lines.push(`文档类型：${item.doc_type}`);
    if (item.mode === "sign") {
      if (item.signer_role) lines.push(`岗位：${item.signer_role}`);
      if (item.signer_type) lines.push(`类型：${item.signer_type === "review" ? "复核" : "主签"}`);
      if (item.signer_note) lines.push(`备注：${item.signer_note}`);
      if (item.conflict_summary?.by_kind) {
        lines.push(
          `分布：章节 ${item.conflict_summary.by_kind.section || 0}，字段 ${item.conflict_summary.by_kind.field || 0}，产品字段 ${
            item.conflict_summary.by_kind.product || 0
          }`
        );
      }
    } else {
      if (item.role) lines.push(`角色：${item.role}`);
    }
    if (item.mode === "batch") {
      if (item.limit) lines.push(`上限：${item.limit}`);
      if (item.filter) lines.push(`筛选：${JSON.stringify(item.filter)}`);
    } else {
      if (item.limit) lines.push(`上限：${item.limit}`);
      if (item.selected && item.selected.length > 0) lines.push(`证据：${item.selected.slice(0, 6).join("、")}${item.selected.length > 6 ? "…" : ""}`);
    }
    body.innerHTML = lines.map((x) => `<div>${x}</div>`).join("");
    card.appendChild(top);
    card.appendChild(body);
    list.appendChild(card);
  }
}

function openDocgenEvidenceConflictHistoryDialog() {
  const dlg = $("docgenEvidenceConflictHistoryDialog");
  if (!dlg) return;
  syncDocgenConflictHistoryFiltersUI();
  syncDocgenConflictSignerUI();
  renderDocgenEvidenceConflictHistoryList();
  dlg.showModal();
}

function exportDocgenConflictHistoryJson() {
  const entries = docgenConflictHistoryEntries();
  const filters = readDocgenConflictHistoryFiltersFromUI(false);
  const filtered = applyDocgenConflictHistoryFilters(entries, filters);
  const out = { version: "v1", generated_at: nowIso(), filters, records: filtered };
  downloadText(`docgen_conflict_history_${Date.now()}.json`, JSON.stringify(out, null, 2), "application/json");
  addAudit("docgen_conflict_history_exported", { total: entries.length, filtered: filtered.length, format: "json" });
}

function exportDocgenConflictHistoryCsv() {
  const entries = docgenConflictHistoryEntries();
  const filters = readDocgenConflictHistoryFiltersFromUI(false);
  const filtered = applyDocgenConflictHistoryFilters(entries, filters);
  const header = ["时间", "模式", "类型", "名称", "模板", "文档类型", "角色", "签名类型", "保留数", "上限", "证据/筛选"];
  const lines = [header.map(csvEscape).join(",")];
  for (const item of filtered) {
    let detail = "";
    if (item.mode === "batch") detail = JSON.stringify(item.filter || {});
    else if (item.mode === "sign") detail = item.signer_note || "";
    else detail = (item.selected || []).slice(0, 6).join(" | ");
    lines.push(
      [
        item.ts || "",
        item.mode,
        item.kind || "",
        item.label || item.key || "",
        item.template_name || item.template_id || "",
        item.doc_type || "",
        item.role || "",
        item.signer_type || "",
        item.mode === "batch" ? item.kept || 0 : item.selected_count || 0,
        item.limit || "",
        detail
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  downloadText(`docgen_conflict_history_${Date.now()}.csv`, lines.join("\n"), "text/csv");
  addAudit("docgen_conflict_history_exported", { total: entries.length, filtered: filtered.length, format: "csv" });
}

function docgenConflictSummary(report) {
  const conflicts = report?.conflicts || [];
  const summary = { total: conflicts.length, by_kind: { section: 0, field: 0, product: 0 } };
  for (const c of conflicts) {
    if (c.kind === "section") summary.by_kind.section += 1;
    else if (c.kind === "field") summary.by_kind.field += 1;
    else if (c.kind === "product") summary.by_kind.product += 1;
  }
  return summary;
}

function signDocgenConflictHistory() {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许签名。");
    return;
  }
  const payload = buildDocgenPayload();
  const tpl = currentTemplate();
  if (!payload || !tpl) {
    alert("请先选择模板与文档类型。");
    return;
  }
  const signer = readDocgenConflictSignerFromUI(true);
  if (!signer.name) {
    alert("请填写签名人。");
    return;
  }
  const signType = signer.type || "primary";
  if (signType === "review") {
    const history = docgenConflictHistoryEntries().filter((e) => e.mode === "sign");
    const primary = history.find((e) => e.signer_type === "primary");
    if (!primary) {
      alert("请先完成主签，再进行复核签名。");
      return;
    }
    if (primary.signer_name && primary.signer_name === signer.name) {
      alert("复核签名人需与主签不同。");
      return;
    }
  }
  const report = docgenEvidenceConflictReport(payload, tpl);
  const summary = docgenConflictSummary(report);
  const signatureId = `sign_${Date.now().toString(16)}_${Math.random().toString(16).slice(2, 6)}`;
  addAudit("docgen_conflict_history_signed", {
    signature_id: signatureId,
    signer_name: signer.name,
    signer_type: signType,
    signer_role: signer.role || "",
    signer_note: signer.note || "",
    template_id: tpl.template_id,
    template_name: tpl.name,
    doc_type: payload.doc_type || null,
    conflict_summary: summary,
    role: state.role
  });
  renderDocgenEvidenceConflictHistoryList();
  alert(`已签名确认（${signer.name}）。`);
}

function buildDocgenConflictHandlingReportData() {
  const payload = buildDocgenPayload();
  const tpl = currentTemplate();
  if (!payload || !tpl) return null;
  const conflictReport = docgenEvidenceConflictReport(payload, tpl);
  const conflictSummary = docgenConflictSummary(conflictReport);
  const strategy = docgenEvidenceStrategy();
  const policy = ensureEvidencePolicy();
  const conflictFilters = readDocgenConflictFiltersFromUI(false);
  const historyFilters = readDocgenConflictHistoryFiltersFromUI(false);
  const history = docgenConflictHistoryEntries();
  const historyFiltered = applyDocgenConflictHistoryFilters(history, historyFilters);
  const signEntries = history.filter((e) => e.mode === "sign").slice(0, 5);
  const signCounts = signEntries.reduce(
    (acc, s) => {
      const t = s.signer_type || "primary";
      acc[t] = (acc[t] || 0) + 1;
      return acc;
    },
    { primary: 0, review: 0 }
  );
  const byKind = conflictSummary.by_kind;
  const topConflicts = (conflictReport?.conflicts || []).slice(0, 10).map((c) => ({
    kind: c.kind,
    key: c.key,
    label: c.label,
    count: c.sources?.length || 0,
    limit: c.limit || 1,
    top_doc: c.sources?.[0]?.doc_id || ""
  }));
  return {
    version: "v1",
    generated_at: nowIso(),
    tenant: state.selectedTenant ? { tenant_id: state.selectedTenant.tenant_id, name: state.selectedTenant.name } : null,
    template: { template_id: tpl.template_id, name: tpl.name, version: tpl.version || "", status: tpl.status || "" },
    doc_type: payload.doc_type || null,
    evidence_strategy: strategy,
    evidence_policy: policy,
    conflict_filters: conflictFilters,
    history_filters: historyFilters,
    conflicts: {
      total: conflictSummary.total,
      by_kind: byKind,
      top: topConflicts
    },
    history: {
      total: history.length,
      filtered: historyFiltered.length,
      items: historyFiltered.slice(0, 20)
    },
    signatures: signEntries,
    signature_counts: signCounts
  };
}

function buildDocgenConflictHandlingReportMarkdown(data) {
  const lines = [];
  lines.push("# 证据冲突处理报告");
  lines.push(`生成时间：${data.generated_at}`);
  if (data.tenant) lines.push(`租户：${data.tenant.name || data.tenant.tenant_id}`);
  lines.push(`模板：${data.template.name || data.template.template_id} (v${data.template.version || "-"})`);
  if (data.doc_type) lines.push(`文档类型：${data.doc_type.name || data.doc_type.id || ""}`);
  lines.push(`策略上限：${data.evidence_strategy?.max_docs_per_target || 1}`);
  lines.push("");
  lines.push("冲突分布：");
  lines.push(`- 总数：${data.conflicts.total}`);
  lines.push(`- 章节：${data.conflicts.by_kind.section || 0}`);
  lines.push(`- 字段：${data.conflicts.by_kind.field || 0}`);
  lines.push(`- 产品字段：${data.conflicts.by_kind.product || 0}`);
  lines.push("");
  lines.push("冲突样例：");
  if (data.conflicts.top.length === 0) {
    lines.push("无");
  } else {
    for (const c of data.conflicts.top) {
      lines.push(`1. ${c.kind}：${c.label || c.key} · 证据=${c.count} · 建议≤${c.limit} · top=${c.top_doc || "-"}`);
    }
  }
  lines.push("");
  lines.push("处理历史摘要：");
  lines.push(`- 总记录：${data.history.total}，筛选后：${data.history.filtered}`);
  if (data.signatures.length > 0) {
    lines.push(`签名记录（主签 ${data.signature_counts?.primary || 0} / 复核 ${data.signature_counts?.review || 0}）：`);
    for (const s of data.signatures) {
      const tag = s.signer_type === "review" ? "复核" : "主签";
      lines.push(`1. ${tag} · ${s.signer_name || "未署名"} · ${s.signer_role || ""} · ${s.ts || ""}`);
    }
  }
  lines.push("");
  lines.push("> 说明：本报告仅反映系统记录，仍需责任部门复核。");
  return lines.join("\n");
}

function exportDocgenConflictHandlingReport(format = "md") {
  const data = buildDocgenConflictHandlingReportData();
  if (!data) {
    alert("请先选择模板与文档类型。");
    return;
  }
  if (format === "json") {
    downloadText(`docgen_conflict_report_${Date.now()}.json`, JSON.stringify(data, null, 2), "application/json");
    addAudit("docgen_conflict_report_exported", { format: "json", total: data.conflicts.total });
    return;
  }
  const md = buildDocgenConflictHandlingReportMarkdown(data);
  downloadText(`docgen_conflict_report_${Date.now()}.md`, md, "text/markdown");
  addAudit("docgen_conflict_report_exported", { format: "md", total: data.conflicts.total });
}

function applyDocgenEvidenceResolveBatch() {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许修改证据关联。");
    return;
  }
  const payload = buildDocgenPayload();
  const tpl = currentTemplate();
  if (!payload || !tpl) {
    alert("请先选择模板与文档类型。");
    return;
  }
  const report = docgenEvidenceConflictReport(payload, tpl);
  const conflicts = report?.conflicts || [];
  const filters = readDocgenConflictFiltersFromUI(false);
  const targets = applyDocgenConflictFilters(conflicts, filters);
  if (targets.length === 0) {
    alert("没有可处理的冲突。");
    return;
  }
  const strategy = docgenEvidenceStrategy();
  const limit = Math.max(1, strategy.max_docs_per_target || 1);
  const ok = confirm(`将按策略处理 ${targets.length} 项冲突，保留每项 ≤ ${limit} 份证据。是否继续？`);
  if (!ok) return;
  const sectionValues = docgenSectionValuesForTemplate(tpl.template_id);
  const fieldValues = docgenFieldValuesForTemplate(tpl.template_id);
  let updated = 0;
  let kept = 0;
  for (const c of targets) {
    const limitLocal = Math.max(1, c.limit || limit);
    const selected = (c.sources || []).slice(0, limitLocal).map((s) => ({ doc_id: s.doc_id }));
    if (selected.length === 0) continue;
    if (c.kind === "section") docgenUpdateSources(sectionValues, c.key, selected);
    else if (c.kind === "field") docgenUpdateSources(fieldValues, c.key, selected);
    else if (c.kind === "product") docgenUpdateProductSources(c.key, selected);
    updated += 1;
    kept += selected.length;
  }
  addAudit("docgen_conflict_batch_resolved", {
    targets: updated,
    kept,
    filter: filters,
    template_id: tpl.template_id,
    template_name: tpl.name,
    doc_type: payload?.doc_type || null,
    limit,
    role: state.role
  });
  saveTenantState();
  renderDocgenFieldValues();
  renderDocgenSectionValues();
  renderDocgenProductSourcesTable();
  renderDocgenEvidenceSummary();
  renderDocgenEvidenceMatrix();
  renderDocgenEvidenceConflictList();
  renderDocgenQuality();
  alert(`已处理 ${updated} 项冲突，保留证据 ${kept} 份。`);
}

function renderDocgenEvidenceConflictList() {
  const list = $("docgenEvidenceConflictList");
  if (!list) return;
  list.innerHTML = "";
  const payload = buildDocgenPayload();
  const tpl = currentTemplate();
  if (!payload || !tpl) {
    list.innerHTML = "<div class=\"empty\">请先选择模板与文档类型。</div>";
    if ($("docgenConflictCount")) $("docgenConflictCount").textContent = "冲突 0 / 全部 0";
    return;
  }
  const report = docgenEvidenceConflictReport(payload, tpl);
  const conflicts = report?.conflicts || [];
  const filters = readDocgenConflictFiltersFromUI(false);
  const filtered = applyDocgenConflictFilters(conflicts, filters);
  if ($("docgenConflictCount")) $("docgenConflictCount").textContent = `冲突 ${filtered.length} / 全部 ${conflicts.length}`;
  if (conflicts.length === 0) {
    list.innerHTML = "<div class=\"empty\">未发现证据冲突。</div>";
    return;
  }
  if (filtered.length === 0) {
    list.innerHTML = "<div class=\"empty\">没有匹配当前筛选的冲突。</div>";
    return;
  }
  const kindLabel = (k) => (k === "section" ? "章节" : k === "product" ? "产品字段" : "字段");
  for (const c of filtered.slice(0, 48)) {
    const card = document.createElement("div");
    card.className = "card";
    const top = document.createElement("div");
    top.className = "cardTop";
    const title = document.createElement("div");
    title.className = "cardTitle";
    title.textContent = `${kindLabel(c.kind)}：${c.label || c.key}`;
    const pill = document.createElement("div");
    pill.className = "pill warn";
    pill.textContent = `证据 ${c.sources.length} · 建议≤${c.limit || 1}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn ghost";
    btn.textContent = "处理";
    btn.addEventListener("click", () => openDocgenEvidenceResolveDialog({ kind: c.kind, key: c.key, title: c.label, sources: c.sources }));
    top.appendChild(title);
    top.appendChild(pill);
    top.appendChild(btn);
    card.appendChild(top);

    const body = document.createElement("div");
    body.className = "cardBody";
    for (const s of c.sources.slice(0, 4)) {
      const row = document.createElement("div");
      row.textContent = `${s.doc_id} · ${s.title || s.doc_type || "证据"} · ${s.status || "n/a"} · score=${s.score.toFixed(1)}`;
      body.appendChild(row);
    }
    if (c.sources.length > 4) {
      const more = document.createElement("div");
      more.textContent = `… 另有 ${c.sources.length - 4} 条`;
      body.appendChild(more);
    }
    card.appendChild(body);
    list.appendChild(card);
  }
  if (filtered.length > 48) {
    const more = document.createElement("div");
    more.className = "empty";
    more.textContent = `仅显示前 48 项（剩余 ${filtered.length - 48} 项可通过筛选缩小范围）。`;
    list.appendChild(more);
  }
}

function openDocgenEvidenceConflictDialog() {
  const dlg = $("docgenEvidenceConflictDialog");
  if (!dlg) return;
  syncDocgenConflictFiltersUI();
  renderDocgenEvidenceConflictList();
  dlg.showModal();
}

function docgenAutoLinkEvidence() {
  const tpl = currentTemplate();
  if (!tpl) return;
  const sectionValues = docgenSectionValuesForTemplate(tpl.template_id);
  const fieldValues = docgenFieldValuesForTemplate(tpl.template_id);
  let linked = 0;
  for (const s of tpl.sections || []) {
    if (!s?.section_id) continue;
    const existing = docgenSourcesForValue(sectionValues, s.section_id);
    if (existing.length > 0) continue;
    const target = { text: s.title || "", kind: "section" };
    const picked = docgenSelectEvidenceDocs(target, { exclude_doc_control: true });
    if (picked.length > 0) {
      docgenUpdateSources(sectionValues, s.section_id, docgenNormalizeSources(picked.map((d) => ({ doc_id: d.doc_id }))));
      linked += picked.length;
    }
  }

  for (const f of tpl.fields || []) {
    if (!f?.field_id) continue;
    const existing = docgenSourcesForValue(fieldValues, f.field_id);
    if (existing.length > 0) continue;
    const keywords = docgenFieldSynonyms(f.label || "", f.key || "");
    const target = { text: f.label || f.key || "", kind: "field", keywords };
    const picked = docgenSelectEvidenceDocs(target, { exclude_doc_control: true });
    if (picked.length > 0) {
      docgenUpdateSources(fieldValues, f.field_id, docgenNormalizeSources(picked.map((d) => ({ doc_id: d.doc_id }))));
      linked += picked.length;
    }
  }
  const prodSources = docgenProductSources();
  for (const f of DOCGEN_PRODUCT_FIELDS) {
    const entry = prodSources[f.key] || {};
    const existing = docgenNormalizeSources(entry.sources || []);
    if (existing.length > 0) continue;
    const target = { text: f.label || f.key, kind: "product", keywords: f.keywords || [] };
    const picked = docgenSelectEvidenceDocs(target, { exclude_doc_control: true });
    if (picked.length > 0) {
      prodSources[f.key] = prodSources[f.key] || {};
      prodSources[f.key].sources = docgenNormalizeSources(picked.map((d) => ({ doc_id: d.doc_id })));
      prodSources[f.key].source = "auto";
      prodSources[f.key].updated_at = nowIso();
      linked += picked.length;
    }
  }
  saveTenantState();
  renderDocgenFieldValues();
  renderDocgenSectionValues();
  renderDocgenProductSourcesTable();
  renderDocgenEvidenceSummary();
  renderDocgenEvidenceMatrix();
  renderDocgenQuality();
  alert(linked > 0 ? `已自动关联 ${linked} 条证据。` : "未找到可自动关联的证据。");
}

function docgenProductSourcesFromPayload(payload) {
  const raw = payload && typeof payload === "object" ? payload.product_sources : null;
  return raw && typeof raw === "object" ? raw : {};
}

function docgenRequiredProductFields() {
  return DOCGEN_PRODUCT_FIELDS.filter((f) => f.required);
}

function docgenEvidenceIssues(payload, tpl) {
  const docs = docgenEvidenceDocs();
  const map = new Map(docs.map((d) => [d.doc_id, d]));
  const missing_sections = [];
  const unapproved_sections = [];
  const conflict_sections = [];
  const policy_block_sections = [];
  const missing_fields = [];
  const unapproved_fields = [];
  const policy_block_fields = [];
  const expired_sections = [];
  const not_applicable_sections = [];
  const expired_fields = [];
  const not_applicable_fields = [];
  const missing_product_values = [];
  const missing_product_evidence = [];
  const unapproved_product = [];
  const policy_block_product = [];
  const expired_product = [];
  const not_applicable_product = [];
  const product = payload?.product || {};
  const productSources = docgenProductSourcesFromPayload(payload);
  const policy = ensureEvidencePolicy();

  const secValues = (payload.sections || []).map((s) => ({
    title: s.title,
    required: !!s.required,
    sources: docgenNormalizeSources(s.sources)
  }));
  const fieldValues = (payload.fields || []).map((f) => ({
    label: f.label || f.key || "字段",
    required: !!f.required,
    sources: docgenNormalizeSources(f.sources)
  }));

  for (const s of secValues) {
    if (!s.required) continue;
    if (!s.sources || s.sources.length === 0) {
      missing_sections.push(s.title || "章节");
      continue;
    }
    const docsForSection = s.sources.map((src) => map.get(src.doc_id)).filter(Boolean);
    if (docsForSection.length > 0 && docsForSection.every((d) => !["approved", "controlled", "effective"].includes(d.status || ""))) {
      unapproved_sections.push(s.title || "章节");
    }
    if (docsForSection.length > 0 && admissibleEvidenceDocs(docsForSection, policy, product).length === 0) {
      policy_block_sections.push(s.title || "章节");
    }
    const effBad = docsForSection.some((d) => ["expired", "not_yet"].includes(evidenceEffectiveStatus(d)));
    if (effBad) expired_sections.push(s.title || "章节");
    const appStatuses = docsForSection.map((d) => evidenceAppliesToProduct(d, product));
    if (appStatuses.length > 0 && appStatuses.every((x) => x === "not_applicable")) {
      not_applicable_sections.push(s.title || "章节");
    }
    const conflict = docsForSection.some((d) => includesAny(d.excerpt || "", ["不一致", "冲突", "缺失", "风险提示"]));
    if (conflict) conflict_sections.push(s.title || "章节");
  }

  for (const f of fieldValues) {
    if (!f.required) continue;
    if (!f.sources || f.sources.length === 0) {
      missing_fields.push(f.label || "字段");
      continue;
    }
    const docsForField = f.sources.map((src) => map.get(src.doc_id)).filter(Boolean);
    if (docsForField.length > 0 && docsForField.every((d) => !["approved", "controlled", "effective"].includes(d.status || ""))) {
      unapproved_fields.push(f.label || "字段");
    }
    if (docsForField.length > 0 && admissibleEvidenceDocs(docsForField, policy, product).length === 0) {
      policy_block_fields.push(f.label || "字段");
    }
    const effBad = docsForField.some((d) => ["expired", "not_yet"].includes(evidenceEffectiveStatus(d)));
    if (effBad) expired_fields.push(f.label || "字段");
    const appStatuses = docsForField.map((d) => evidenceAppliesToProduct(d, product));
    if (appStatuses.length > 0 && appStatuses.every((x) => x === "not_applicable")) {
      not_applicable_fields.push(f.label || "字段");
    }
  }

  for (const f of docgenRequiredProductFields()) {
    const label = f.label || f.key;
    const val = product[f.key];
    const entry = productSources[f.key] || {};
    const sources = docgenNormalizeSources(entry.sources || []);
    if (!val) {
      missing_product_values.push(label);
      continue;
    }
    if (sources.length === 0) {
      missing_product_evidence.push(label);
      continue;
    }
    const docsForField = sources.map((src) => map.get(src.doc_id)).filter(Boolean);
    if (docsForField.length > 0 && docsForField.every((d) => !["approved", "controlled", "effective"].includes(d.status || ""))) {
      unapproved_product.push(label);
    }
    if (docsForField.length > 0 && admissibleEvidenceDocs(docsForField, policy, product).length === 0) {
      policy_block_product.push(label);
    }
    const effBad = docsForField.some((d) => ["expired", "not_yet"].includes(evidenceEffectiveStatus(d)));
    if (effBad) expired_product.push(label);
    const appStatuses = docsForField.map((d) => evidenceAppliesToProduct(d, product));
    if (appStatuses.length > 0 && appStatuses.every((x) => x === "not_applicable")) {
    not_applicable_product.push(label);
    }
  }

  return {
    missing_sections,
    unapproved_sections,
    conflict_sections,
    policy_block_sections,
    missing_fields,
    unapproved_fields,
    policy_block_fields,
    expired_sections,
    not_applicable_sections,
    expired_fields,
    not_applicable_fields,
    missing_product_values,
    missing_product_evidence,
    unapproved_product,
    policy_block_product,
    expired_product,
    not_applicable_product
  };
}

function docgenEvidenceCoverageStats(payload) {
  const docs = docgenEvidenceDocs();
  const map = new Map(docs.map((d) => [d.doc_id, d]));
  const requiredSections = (payload.sections || []).filter((s) => !!s.required);
  const requiredFields = (payload.fields || []).filter((f) => !!f.required);
  const requiredProducts = docgenRequiredProductFields();
  const productSources = docgenProductSourcesFromPayload(payload);

  let coveredSections = 0;
  let approvedSections = 0;
  let applicableSections = 0;
  let validSections = 0;
  for (const s of requiredSections) {
    const sources = docgenNormalizeSources(s.sources);
    if (sources.length > 0) {
      coveredSections++;
      const docsFor = sources.map((src) => map.get(src.doc_id)).filter(Boolean);
      if (docsFor.length > 0 && docsFor.some((d) => ["approved", "controlled", "effective"].includes(d.status || ""))) {
        approvedSections++;
      }
      const app = docsFor.some((d) => evidenceAppliesToProduct(d, payload.product || {}) === "ok");
      if (app) applicableSections++;
      const eff = docsFor.every((d) => evidenceEffectiveStatus(d) === "ok" || evidenceEffectiveStatus(d) === "unknown");
      if (eff) validSections++;
    }
  }

  let coveredFields = 0;
  let approvedFields = 0;
  let applicableFields = 0;
  let validFields = 0;
  for (const f of requiredFields) {
    const sources = docgenNormalizeSources(f.sources);
    if (sources.length > 0) {
      coveredFields++;
      const docsFor = sources.map((src) => map.get(src.doc_id)).filter(Boolean);
      if (docsFor.length > 0 && docsFor.some((d) => ["approved", "controlled", "effective"].includes(d.status || ""))) {
        approvedFields++;
      }
      const app = docsFor.some((d) => evidenceAppliesToProduct(d, payload.product || {}) === "ok");
      if (app) applicableFields++;
      const eff = docsFor.every((d) => evidenceEffectiveStatus(d) === "ok" || evidenceEffectiveStatus(d) === "unknown");
      if (eff) validFields++;
    }
  }

  let coveredProducts = 0;
  let approvedProducts = 0;
  let applicableProducts = 0;
  let validProducts = 0;
  for (const f of requiredProducts) {
    const entry = productSources[f.key] || {};
    const sources = docgenNormalizeSources(entry.sources);
    if (sources.length > 0) {
      coveredProducts++;
      const docsFor = sources.map((src) => map.get(src.doc_id)).filter(Boolean);
      if (docsFor.length > 0 && docsFor.some((d) => ["approved", "controlled", "effective"].includes(d.status || ""))) {
        approvedProducts++;
      }
      const app = docsFor.some((d) => evidenceAppliesToProduct(d, payload.product || {}) === "ok");
      if (app) applicableProducts++;
      const eff = docsFor.every((d) => evidenceEffectiveStatus(d) === "ok" || evidenceEffectiveStatus(d) === "unknown");
      if (eff) validProducts++;
    }
  }

  return {
    required_sections: requiredSections.length,
    covered_sections: coveredSections,
    approved_sections: approvedSections,
    applicable_sections: applicableSections,
    valid_sections: validSections,
    required_fields: requiredFields.length,
    covered_fields: coveredFields,
    approved_fields: approvedFields,
    applicable_fields: applicableFields,
    valid_fields: validFields,
    required_products: requiredProducts.length,
    covered_products: coveredProducts,
    approved_products: approvedProducts,
    applicable_products: applicableProducts,
    valid_products: validProducts
  };
}

function docgenEvidenceMatrixRows(payload) {
  const docs = docgenEvidenceDocs();
  const map = new Map(docs.map((d) => [d.doc_id, d]));
  const rows = [];
  for (const s of payload.sections || []) {
    const sources = docgenNormalizeSources(s.sources);
    const statuses = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => d.status || "n/a");
    const eff = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => evidenceEffectiveStatus(d));
    const app = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => evidenceAppliesToProduct(d, payload.product || {}));
    const hints = sources.map((src) => {
      const doc = map.get(src.doc_id);
      if (!doc) return src.doc_id;
      const anchor = doc.anchor_hint ? `@${doc.anchor_hint}` : "";
      return `${doc.doc_id}${anchor}`;
    });
    rows.push({
      kind: "section",
      title: s.title || "章节",
      required: !!s.required,
      sources: sources.map((x) => x.doc_id).join("、"),
      source_hints: hints.join("、"),
      statuses: statuses.join("、"),
      effective: eff.join("、"),
      applicable: app.join("、")
    });
  }
  for (const f of payload.fields || []) {
    const sources = docgenNormalizeSources(f.sources);
    const statuses = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => d.status || "n/a");
    const eff = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => evidenceEffectiveStatus(d));
    const app = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => evidenceAppliesToProduct(d, payload.product || {}));
    const hints = sources.map((src) => {
      const doc = map.get(src.doc_id);
      if (!doc) return src.doc_id;
      const anchor = doc.anchor_hint ? `@${doc.anchor_hint}` : "";
      return `${doc.doc_id}${anchor}`;
    });
    rows.push({
      kind: "field",
      title: f.label || f.key || "字段",
      required: !!f.required,
      sources: sources.map((x) => x.doc_id).join("、"),
      source_hints: hints.join("、"),
      statuses: statuses.join("、"),
      effective: eff.join("、"),
      applicable: app.join("、")
    });
  }
  const productSources = docgenProductSourcesFromPayload(payload);
  for (const f of DOCGEN_PRODUCT_FIELDS) {
    const entry = productSources[f.key] || {};
    const sources = docgenNormalizeSources(entry.sources || []);
    const statuses = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => d.status || "n/a");
    const eff = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => evidenceEffectiveStatus(d));
    const app = sources
      .map((src) => map.get(src.doc_id))
      .filter(Boolean)
      .map((d) => evidenceAppliesToProduct(d, payload.product || {}));
    const hints = sources.map((src) => {
      const doc = map.get(src.doc_id);
      if (!doc) return src.doc_id;
      const anchor = doc.anchor_hint ? `@${doc.anchor_hint}` : "";
      return `${doc.doc_id}${anchor}`;
    });
    rows.push({
      kind: "product",
      title: f.label || f.key,
      required: !!f.required,
      sources: sources.map((x) => x.doc_id).join("、"),
      source_hints: hints.join("、"),
      statuses: statuses.join("、"),
      effective: eff.join("、"),
      applicable: app.join("、")
    });
  }
  return rows;
}

function docgenEvidenceGapReport(payload) {
  const docs = docgenEvidenceDocs();
  const map = new Map(docs.map((d) => [d.doc_id, d]));
  const gaps = [];
  const product = payload?.product || {};
  const policy = ensureEvidencePolicy();
  for (const s of payload.sections || []) {
    if (!s.required) continue;
    const sources = docgenNormalizeSources(s.sources);
    if (sources.length === 0) {
      gaps.push({ kind: "section", title: s.title || "章节", issue: "missing", sources: [] });
      continue;
    }
    const docsFor = sources.map((src) => map.get(src.doc_id)).filter(Boolean);
    if (docsFor.length > 0 && docsFor.every((d) => !["approved", "controlled", "effective"].includes(d.status || ""))) {
      gaps.push({
        kind: "section",
        title: s.title || "章节",
        issue: "unapproved",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
    if (docsFor.length > 0 && admissibleEvidenceDocs(docsFor, policy, product).length === 0) {
      gaps.push({
        kind: "section",
        title: s.title || "章节",
        issue: "policy_block",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" })),
        policy_issues: docsFor.map((d) => ({ doc_id: d.doc_id, issues: evidenceAdmissionIssues(d, policy, product).map((i) => i.code) }))
      });
    }
    const effBad = docsFor.some((d) => ["expired", "not_yet"].includes(evidenceEffectiveStatus(d)));
    if (effBad) {
      gaps.push({
        kind: "section",
        title: s.title || "章节",
        issue: "expired",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
    const appStatuses = docsFor.map((d) => evidenceAppliesToProduct(d, product));
    if (appStatuses.length > 0 && appStatuses.every((x) => x === "not_applicable")) {
      gaps.push({
        kind: "section",
        title: s.title || "章节",
        issue: "not_applicable",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
  }
  for (const f of payload.fields || []) {
    if (!f.required) continue;
    const sources = docgenNormalizeSources(f.sources);
    if (sources.length === 0) {
      gaps.push({ kind: "field", title: f.label || f.key || "字段", issue: "missing", sources: [] });
      continue;
    }
    const docsFor = sources.map((src) => map.get(src.doc_id)).filter(Boolean);
    if (docsFor.length > 0 && docsFor.every((d) => !["approved", "controlled", "effective"].includes(d.status || ""))) {
      gaps.push({
        kind: "field",
        title: f.label || f.key || "字段",
        issue: "unapproved",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
    if (docsFor.length > 0 && admissibleEvidenceDocs(docsFor, policy, product).length === 0) {
      gaps.push({
        kind: "field",
        title: f.label || f.key || "字段",
        issue: "policy_block",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" })),
        policy_issues: docsFor.map((d) => ({ doc_id: d.doc_id, issues: evidenceAdmissionIssues(d, policy, product).map((i) => i.code) }))
      });
    }
    const effBad = docsFor.some((d) => ["expired", "not_yet"].includes(evidenceEffectiveStatus(d)));
    if (effBad) {
      gaps.push({
        kind: "field",
        title: f.label || f.key || "字段",
        issue: "expired",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
    const appStatuses = docsFor.map((d) => evidenceAppliesToProduct(d, product));
    if (appStatuses.length > 0 && appStatuses.every((x) => x === "not_applicable")) {
      gaps.push({
        kind: "field",
        title: f.label || f.key || "字段",
        issue: "not_applicable",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
  }
  const productSources = docgenProductSourcesFromPayload(payload);
  for (const f of docgenRequiredProductFields()) {
    const entry = productSources[f.key] || {};
    const sources = docgenNormalizeSources(entry.sources || []);
    if (sources.length === 0) {
      gaps.push({ kind: "product", title: f.label || f.key, issue: "missing", sources: [] });
      continue;
    }
    const docsFor = sources.map((src) => map.get(src.doc_id)).filter(Boolean);
    if (docsFor.length > 0 && docsFor.every((d) => !["approved", "controlled", "effective"].includes(d.status || ""))) {
      gaps.push({
        kind: "product",
        title: f.label || f.key,
        issue: "unapproved",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
    if (docsFor.length > 0 && admissibleEvidenceDocs(docsFor, policy, product).length === 0) {
      gaps.push({
        kind: "product",
        title: f.label || f.key,
        issue: "policy_block",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" })),
        policy_issues: docsFor.map((d) => ({ doc_id: d.doc_id, issues: evidenceAdmissionIssues(d, policy, product).map((i) => i.code) }))
      });
    }
    const effBad = docsFor.some((d) => ["expired", "not_yet"].includes(evidenceEffectiveStatus(d)));
    if (effBad) {
      gaps.push({
        kind: "product",
        title: f.label || f.key,
        issue: "expired",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
    const appStatuses = docsFor.map((d) => evidenceAppliesToProduct(d, product));
    if (appStatuses.length > 0 && appStatuses.every((x) => x === "not_applicable")) {
      gaps.push({
        kind: "product",
        title: f.label || f.key,
        issue: "not_applicable",
        sources: docsFor.map((d) => ({ doc_id: d.doc_id, status: d.status || "n/a" }))
      });
    }
  }
  return gaps;
}

function docgenEvidenceDetail(doc, product) {
  if (!doc) return null;
  const detail = {
    doc_id: doc.doc_id,
    title: doc.title || "",
    doc_type: doc.doc_type || "",
    version: doc.version || "",
    status: doc.status || "n/a",
    anchor_hint: doc.anchor_hint || "",
    evidence_type_hint: doc.evidence_type_hint || "",
    effective_from: doc.effective_from || "",
    effective_to: doc.effective_to || "",
    effective_status: evidenceEffectiveStatus(doc),
    applicable_status: evidenceAppliesToProduct(doc, product || {})
  };
  const contentStatus = renderContentStatusLabel(doc);
  if (contentStatus) detail.content_status = contentStatus;
  if (doc.source_filename) detail.source_filename = doc.source_filename;
  if (doc.content_sha256) detail.content_sha256 = doc.content_sha256;
  return detail;
}

function docgenEvidenceTrace(payload, tpl) {
  const docs = docgenEvidenceDocs();
  const map = new Map(docs.map((d) => [d.doc_id, d]));
  const product = payload?.product || {};
  const productSources = docgenProductSourcesFromPayload(payload);

  const buildTrace = (sources) => {
    const normalized = docgenNormalizeSources(sources);
    const details = [];
    const missing = [];
    for (const src of normalized) {
      const doc = map.get(src.doc_id);
      if (!doc) {
        missing.push(src.doc_id);
        details.push({ doc_id: src.doc_id, missing: true });
        continue;
      }
      const detail = docgenEvidenceDetail(doc, product);
      if (detail) details.push(detail);
    }
    return { sources: normalized.map((s) => s.doc_id), missing, details };
  };

  const sections = (payload.sections || []).map((s) => {
    const trace = buildTrace(s.sources);
    return {
      kind: "section",
      title: s.title || "章节",
      required: !!s.required,
      content_preview: String(s.content || "").trim().slice(0, 160),
      sources: trace.sources,
      missing_sources: trace.missing,
      source_details: trace.details
    };
  });

  const fields = (payload.fields || []).map((f) => {
    const trace = buildTrace(f.sources);
    return {
      kind: "field",
      label: f.label || f.key || "字段",
      key: f.key || "",
      required: !!f.required,
      value_preview: String(f.value || "").trim().slice(0, 120),
      sources: trace.sources,
      missing_sources: trace.missing,
      source_details: trace.details
    };
  });

  const productFields = DOCGEN_PRODUCT_FIELDS.map((f) => {
    const entry = productSources[f.key] || {};
    const trace = buildTrace(entry.sources || []);
    return {
      kind: "product",
      label: f.label || f.key,
      key: f.key,
      required: !!f.required,
      value_preview: String(product?.[f.key] || "").trim().slice(0, 120),
      source_mode: entry.source || "",
      sources: trace.sources,
      missing_sources: trace.missing,
      source_details: trace.details
    };
  });

  const pkg = state.selectedPackage
    ? {
        package_id: state.selectedPackage.package_id,
        name: state.selectedPackage.name,
        version: state.selectedPackage.version
      }
    : null;

  return {
    generated_at: nowIso(),
    template: tpl
      ? {
          template_id: tpl.template_id,
          name: tpl.name,
          version: tpl.version || "",
          status: tpl.status || ""
        }
      : null,
    doc_type: payload.doc_type || null,
    product,
    evidence_package: pkg,
    evidence_stats: docgenEvidenceCoverageStats(payload),
    evidence_issues: tpl ? docgenEvidenceIssues(payload, tpl) : null,
    sections,
    fields,
    product_fields: productFields
  };
}

function exportDocgenEvidenceTrace() {
  const payload = buildDocgenPayload();
  if (!payload) {
    alert("暂无证据链可导出。");
    return;
  }
  const tpl = currentTemplate();
  const trace = docgenEvidenceTrace(payload, tpl);
  downloadText(`docgen_evidence_trace_${Date.now()}.json`, JSON.stringify(trace, null, 2), "application/json");
  addAudit("docgen_evidence_trace_exported", {
    sections: trace.sections.length,
    fields: trace.fields.length,
    product_fields: trace.product_fields.length
  });
}

function exportDocgenEvidenceMatrixCsv() {
  const payload = buildDocgenPayload();
  if (!payload) {
    alert("暂无证据矩阵可导出。");
    return;
  }
  const rows = docgenEvidenceMatrixRows(payload);
  const header = ["类型", "名称", "必填", "证据文档", "证据锚点", "证据状态", "有效期状态", "适用状态"];
  const lines = [header.map(csvEscape).join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.kind,
        r.title,
        r.required ? "yes" : "no",
        r.sources || "",
        r.source_hints || "",
        r.statuses || "",
        r.effective || "",
        r.applicable || ""
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  downloadText(`docgen_evidence_matrix_${Date.now()}.csv`, lines.join("\n"), "text/csv");
  addAudit("docgen_evidence_matrix_exported", { rows: rows.length });
}

function exportDocgenEvidenceMatrixJson() {
  const payload = buildDocgenPayload();
  if (!payload) {
    alert("暂无证据矩阵可导出。");
    return;
  }
  const rows = docgenEvidenceMatrixRows(payload);
  const out = {
    version: "v1",
    generated_at: nowIso(),
    doc_title: payload.doc_title,
    rows
  };
  downloadText(`docgen_evidence_matrix_${Date.now()}.json`, JSON.stringify(out, null, 2), "application/json");
  addAudit("docgen_evidence_matrix_exported", { rows: rows.length, format: "json" });
}

function exportDocgenEvidenceGaps() {
  const payload = buildDocgenPayload();
  if (!payload) {
    alert("暂无证据缺口可导出。");
    return;
  }
  const gaps = docgenEvidenceGapReport(payload);
  const out = {
    version: "v1",
    generated_at: nowIso(),
    doc_title: payload.doc_title,
    gaps
  };
  downloadText(`docgen_evidence_gaps_${Date.now()}.json`, JSON.stringify(out, null, 2), "application/json");
  addAudit("docgen_evidence_gaps_exported", { gaps: gaps.length });
}

function exportDocgenEvidenceConflictsJson() {
  const payload = buildDocgenPayload();
  const tpl = currentTemplate();
  if (!payload || !tpl) {
    alert("暂无证据冲突可导出。");
    return;
  }
  const report = docgenEvidenceConflictReport(payload, tpl);
  const all = report?.conflicts || [];
  const filters = readDocgenConflictFiltersFromUI(false);
  const filtered = applyDocgenConflictFilters(all, filters);
  const out = {
    version: "v1",
    generated_at: nowIso(),
    template: { template_id: tpl.template_id, name: tpl.name, version: tpl.version || "" },
    doc_type: payload.doc_type || null,
    filters,
    conflicts: filtered
  };
  downloadText(`docgen_evidence_conflicts_${Date.now()}.json`, JSON.stringify(out, null, 2), "application/json");
  addAudit("docgen_evidence_conflicts_exported", { total: all.length, filtered: filtered.length, format: "json" });
}

function exportDocgenEvidenceConflictsCsv() {
  const payload = buildDocgenPayload();
  const tpl = currentTemplate();
  if (!payload || !tpl) {
    alert("暂无证据冲突可导出。");
    return;
  }
  const report = docgenEvidenceConflictReport(payload, tpl);
  const all = report?.conflicts || [];
  const filters = readDocgenConflictFiltersFromUI(false);
  const filtered = applyDocgenConflictFilters(all, filters);
  const header = ["类型", "key", "名称", "证据数量", "建议上限", "top_doc_id", "top_title", "top_score", "全部证据"];
  const lines = [header.map(csvEscape).join(",")];
  for (const c of filtered) {
    const top = c.sources?.[0] || {};
    const allDocs = (c.sources || []).map((s) => s.doc_id).join(" | ");
    lines.push(
      [
        c.kind,
        c.key,
        c.label,
        c.sources?.length || 0,
        c.limit || "",
        top.doc_id || "",
        top.title || top.doc_type || "",
        Number.isFinite(top.score) ? top.score.toFixed(1) : "",
        allDocs
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  downloadText(`docgen_evidence_conflicts_${Date.now()}.csv`, lines.join("\n"), "text/csv");
  addAudit("docgen_evidence_conflicts_exported", { total: all.length, filtered: filtered.length, format: "csv" });
}

function docgenNormalizeText(text) {
  let t = String(text || "");
  t = t.replace(/\r\n/g, "\n");
  t = t.replace(/\t/g, " ");
  t = t.replace(/[ \u00a0]+/g, " ");
  t = t.replace(/[ \t]+\n/g, "\n");
  t = t.replace(/\n{3,}/g, "\n\n");
  t = t.replace(/^\s*\*\s+/gm, "- ");
  t = t.replace(/^\s*•\s+/gm, "- ");
  return t.trim();
}

function docgenNormalizeDraft() {
  const tpl = currentTemplate();
  if (!tpl) {
    alert("暂无模板。");
    return;
  }
  const fieldValues = docgenFieldValuesForTemplate(tpl.template_id);
  const sectionValues = docgenSectionValuesForTemplate(tpl.template_id);
  let changedFields = 0;
  let changedSections = 0;

  for (const f of tpl.fields || []) {
    const cur = fieldValues[f.field_id]?.value || "";
    if (!cur) continue;
    const norm = docgenNormalizeText(cur);
    if (norm !== cur) {
      fieldValues[f.field_id] = fieldValues[f.field_id] || {};
      fieldValues[f.field_id].value = norm;
      fieldValues[f.field_id].updated_at = nowIso();
      changedFields++;
    }
  }

  for (const s of tpl.sections || []) {
    const cur = sectionValues[s.section_id]?.content || "";
    if (!cur) continue;
    const norm = docgenNormalizeText(cur);
    if (norm !== cur) {
      sectionValues[s.section_id] = sectionValues[s.section_id] || {};
      sectionValues[s.section_id].content = norm;
      sectionValues[s.section_id].updated_at = nowIso();
      changedSections++;
    }
  }

  saveTenantState();
  renderDocgenFieldValues();
  renderDocgenSectionValues();
  renderDocgenValidation(docgenValidatePayload(buildDocgenPayload(), tpl));
  renderDocgenQuality();
  alert(`已规范化草稿：字段 ${changedFields}，章节 ${changedSections}。`);
}

function docgenConsistencyIssues(payload) {
  if (!payload) return [];
  const issues = [];
  const product = payload.product || {};
  const productName = String(product.product_name || product["产品名称"] || "").trim();
  if (productName) {
    const title = String(payload.doc_title || "").trim();
    if (title && !title.includes(productName)) {
      issues.push(`文档标题未包含产品名称：${title} ≠ ${productName}`);
    }
  }
  const checks = [
    { key: "product_name", labels: ["产品名称", "品名"] },
    { key: "model", labels: ["型号", "规格", "型号/规格"] },
    { key: "classification", labels: ["分类", "管理类别"] },
    { key: "intended_use", labels: ["预期用途", "适用范围", "适应症"] },
    { key: "manufacturer", labels: ["生产商", "注册人", "企业名称"] },
    { key: "device_family", labels: ["产品族", "系列"] },
    { key: "risk_class", labels: ["风险等级", "风险类别"] },
    { key: "regulatory_path", labels: ["法规路径", "注册路径"] }
  ];

  const fields = payload.fields || [];
  const groupMap = new Map();
  for (const chk of checks) {
    const metaVal = String(product[chk.key] || "").trim();
    if (!metaVal) continue;
    for (const f of fields) {
      const label = String(f.label || f.key || "").trim();
      if (!label) continue;
      if (!chk.labels.some((l) => label.includes(l))) continue;
      const val = String(f.value || "").trim();
      if (val && val !== metaVal) {
        issues.push(`字段“${label}”与产品信息不一致：${val} ≠ ${metaVal}`);
      }
    }
  }
  for (const f of fields) {
    const label = String(f.label || f.key || "").trim();
    if (!label) continue;
    const key = normalizeLooseKey(label);
    if (!key) continue;
    const val = String(f.value || "").trim();
    if (!val) continue;
    if (!groupMap.has(key)) groupMap.set(key, new Set());
    groupMap.get(key).add(val);
  }
  for (const [key, vals] of groupMap.entries()) {
    if (vals.size > 1) {
      issues.push(`字段“${key}”存在多值冲突：${Array.from(vals).slice(0, 4).join(" / ")}`);
    }
  }
  for (const s of payload.sections || []) {
    if (!s.required) continue;
    const len = String(s.content || "").trim().length;
    if (len > 0 && len < 30) {
      issues.push(`必填章节“${s.title || "章节"}”内容过短（${len} 字符）`);
    }
  }
  if (productName) {
    const reqContents = (payload.sections || []).filter((s) => s.required).map((s) => String(s.content || ""));
    const joined = reqContents.join(" ");
    if (reqContents.length > 0 && !joined.includes(productName)) {
      issues.push(`必填章节未提及产品名称：${productName}`);
    }
  }
  return issues;
}

function docgenQualityScore(payload, tplOverride = null) {
  if (!payload) return { score: 0, grade: "E", summary: {} };
  const tpl =
    tplOverride ||
    (payload.fields || payload.sections
      ? {
          fields: (payload.fields || []).map((f) => ({ label: f.label, required: !!f.required })),
          sections: (payload.sections || []).map((s) => ({ title: s.title, required: !!s.required }))
        }
      : null);
  const validation = tpl ? docgenValidatePayload(payload, tpl) : { ok: false, missing_fields: [], missing_sections: [] };
  const evidence = tpl ? docgenEvidenceIssues(payload, tpl) : { missing_sections: [], unapproved_sections: [], conflict_sections: [] };
  const consistency = docgenConsistencyIssues(payload);
  const dt =
    payload.doc_type?.id && state.docgen?.doc_types ? state.docgen.doc_types.find((d) => d.doc_type_id === payload.doc_type.id) : null;
  const frameworksOverride = dt?.frameworks && dt.frameworks.length > 0 ? dt.frameworks : null;
  const compliancePack = docgenComplianceReportForPayload(payload, tplOverride || currentTemplate(), frameworksOverride);

  let score = 100;
  const breakdown = {
    missing_fields: (validation.missing_fields?.length || 0) * 8,
    missing_sections: (validation.missing_sections?.length || 0) * 10,
    missing_product_values: (evidence.missing_product_values?.length || 0) * 6,
    missing_product_evidence: (evidence.missing_product_evidence?.length || 0) * 3,
    evidence_missing_sections: (evidence.missing_sections?.length || 0) * 5,
    evidence_unapproved_sections: (evidence.unapproved_sections?.length || 0) * 3,
    evidence_missing_fields: (evidence.missing_fields?.length || 0) * 3,
    evidence_unapproved_fields: (evidence.unapproved_fields?.length || 0) * 2,
    evidence_unapproved_product: (evidence.unapproved_product?.length || 0) * 2,
    evidence_conflicts: (evidence.conflict_sections?.length || 0) * 4,
    evidence_policy_block:
      ((evidence.policy_block_sections?.length || 0) +
        (evidence.policy_block_fields?.length || 0) +
        (evidence.policy_block_product?.length || 0)) *
      3,
    evidence_expired:
      ((evidence.expired_sections?.length || 0) + (evidence.expired_fields?.length || 0) + (evidence.expired_product?.length || 0)) * 4,
    evidence_not_applicable:
      ((evidence.not_applicable_sections?.length || 0) +
        (evidence.not_applicable_fields?.length || 0) +
        (evidence.not_applicable_product?.length || 0)) *
      3,
    compliance_gaps: 0,
    consistency: (consistency.length || 0) * 2
  };
  if (compliancePack?.reports) {
    for (const r of compliancePack.reports) {
      const ratio = r.total > 0 ? r.gaps.length / r.total : 0;
      breakdown.compliance_gaps += Math.round(ratio * 20);
    }
  }
  for (const v of Object.values(breakdown)) score -= v;
  score = Math.max(0, Math.min(100, score));
  const grade = score >= 90 ? "A" : score >= 80 ? "B" : score >= 70 ? "C" : score >= 60 ? "D" : "E";

  const complianceSummary = Array.isArray(compliancePack?.reports)
    ? compliancePack.reports.map((r) => ({
        framework_id: r.framework_id,
        total: r.total,
        gaps: (r.gaps || []).slice(0, 8).map((g) => g.checkpoint_id)
      }))
    : null;

  return {
    score,
    grade,
    breakdown,
    summary: {
      missing_fields: validation.missing_fields || [],
      missing_sections: validation.missing_sections || [],
      missing_product_values: evidence.missing_product_values || [],
      missing_product_evidence: evidence.missing_product_evidence || [],
      evidence_missing: (evidence.missing_sections || []).concat(evidence.missing_fields || []),
      evidence_unapproved: (evidence.unapproved_sections || []).concat(evidence.unapproved_fields || []).concat(evidence.unapproved_product || []),
      evidence_conflict: evidence.conflict_sections || [],
      evidence_policy_block: (evidence.policy_block_sections || []).concat(evidence.policy_block_fields || []).concat(evidence.policy_block_product || []),
      evidence_expired: (evidence.expired_sections || []).concat(evidence.expired_fields || []).concat(evidence.expired_product || []),
      evidence_not_applicable: (evidence.not_applicable_sections || []).concat(evidence.not_applicable_fields || []).concat(evidence.not_applicable_product || []),
      compliance: complianceSummary,
      consistency
    }
  };
}

function exportDocgenQualityReport() {
  const payload = buildDocgenPayload();
  if (!payload) {
    alert("暂无质量报告可导出。");
    return;
  }
  const tpl = currentTemplate();
  const quality = docgenQualityScore(payload, tpl);
  const report = {
    version: "v1",
    generated_at: nowIso(),
    doc_title: payload.doc_title,
    doc_type: payload.doc_type,
    quality,
    delivery_threshold: state.docgen?.prefs?.delivery_threshold ?? 85
  };
  downloadText(`docgen_quality_${Date.now()}.json`, JSON.stringify(report, null, 2), "application/json");
  addAudit("docgen_quality_exported", { score: quality.score, grade: quality.grade });
}

function docgenReadProductMetaFromForm() {
  ensureDocgenState();
  const get = (id) => String($(id)?.value || "").trim();
  state.docgen.product_meta = {
    product_name: get("docgenProductName"),
    model: get("docgenProductModel"),
    classification: get("docgenProductClass"),
    intended_use: get("docgenProductUse"),
    manufacturer: get("docgenProductMfr"),
    device_family: get("docgenProductFamily"),
    risk_class: get("docgenProductRisk"),
    regulatory_path: get("docgenProductPath")
  };
}

function docgenExtractValueFromLine(line) {
  const t = String(line || "").trim();
  if (!t) return "";
  const idxCn = t.indexOf("：");
  const idxEn = t.indexOf(":");
  const idx = idxCn >= 0 ? idxCn : idxEn;
  if (idx >= 0 && idx + 1 < t.length) return t.slice(idx + 1).trim();
  return t.trim();
}

function docgenIsPlaceholderText(text) {
  const t = String(text || "").trim();
  if (!t) return true;
  if (/^[_＿\-—\s]{2,}$/.test(t)) return true;
  if (/^(待补充|待填写|填写|N\/A|NA|无|未提供|待完善)$/i.test(t)) return true;
  return false;
}

function docgenIsNoiseLine(line) {
  const t = String(line || "").trim();
  if (!t) return false;
  if (/^[-_]{3,}$/.test(t)) return true;
  if (/^(第\s*\d+\s*页)(\s*\/\s*共\s*\d+\s*页)?$/.test(t)) return true;
  if (/^\d+\s*\/\s*\d+$/.test(t)) return true;
  if (/^page\s*\d+(\s*of\s*\d+)?$/i.test(t)) return true;
  if (/^\d+\s*of\s*\d+$/i.test(t)) return true;
  if (/^\s*(confidential|机密|保密|版权所有|copyright)\b/i.test(t)) return true;
  return false;
}

function docgenEvidenceText(doc) {
  return String(doc?.content || doc?.text || doc?.excerpt || "");
}

function docgenSplitTableCells(line) {
  const t = String(line || "").trim();
  if (!t) return [];
  if (t.includes("|")) {
    const raw = t.split("|").map((x) => x.trim());
    const cells = raw.filter((x, idx) => !(idx === 0 && x === "") && !(idx === raw.length - 1 && x === ""));
    return cells.filter((x) => x.length > 0);
  }
  if (/\t/.test(t)) return t.split(/\t+/).map((x) => x.trim()).filter(Boolean);
  if (/\s{2,}/.test(t)) return t.split(/\s{2,}/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function docgenValueMaxLen(labels = []) {
  const t = String(labels.join("") || "");
  if (includesAny(t, ["用途", "范围", "描述", "概述", "说明", "目的", "要求"])) return 400;
  return 180;
}

function docgenNormalizeValueKey(val) {
  return String(val || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "")
    .replace(/[，。、“”"':：;；\(\)（）\[\]【】《》<>]/g, "");
}

function docgenLabelVariants(labels = []) {
  const out = [];
  for (const l of labels) {
    const base = String(l || "").trim();
    if (!base) continue;
    out.push(base);
    base
      .split(/[\/、，,]/)
      .map((x) => x.trim())
      .filter(Boolean)
      .forEach((x) => out.push(x));
  }
  return Array.from(new Set(out.filter((x) => x.length >= 2)));
}

function docgenExtractValueCandidatesFromText(text, labels = []) {
  const lines = String(text || "").split(/\r?\n/);
  const variants = docgenLabelVariants(labels);
  if (variants.length === 0) return [];
  const variantKeys = new Set(variants.map((v) => normalizeLooseKey(v)));
  const maxLen = docgenValueMaxLen(variants);
  const candidates = [];
  const pushCandidate = (val, method, label) => {
    const clean = String(val || "").trim();
    if (!clean) return;
    if (docgenIsPlaceholderText(clean)) return;
    if (clean.length > maxLen * 2) return;
    candidates.push({ value: clean, method, label });
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = String(raw || "").trim();
    if (!t) continue;
    if (docgenIsNoiseLine(t)) continue;
    const kv = t.match(/^([^:：=]{1,40})\s*[:：=]\s*(.+)$/);
    if (kv) {
      const k = normalizeLooseKey(kv[1]);
      if (variantKeys.has(k)) pushCandidate(kv[2], "kv", kv[1]);
    }
    const dash = t.match(/^([^:：=]{1,40})\s*[-—]\s*(.+)$/);
    if (dash) {
      const k = normalizeLooseKey(dash[1]);
      if (variantKeys.has(k)) pushCandidate(dash[2], "dash", dash[1]);
    }
    const cells = docgenSplitTableCells(t);
    if (cells.length >= 2) {
      const k = normalizeLooseKey(cells[0]);
      if (variantKeys.has(k)) pushCandidate(cells[1], "table", cells[0]);
    }
    const keyOnly = t.replace(/[：:]+$/, "").trim();
    if (variantKeys.has(normalizeLooseKey(keyOnly))) {
      const next = lines.slice(i + 1).find((x) => String(x || "").trim().length > 0);
      if (next) {
        const nextText = String(next || "").trim();
        if (!docgenIsNoiseLine(nextText) && nextText.length <= maxLen) {
          pushCandidate(nextText, "next_line", keyOnly);
        }
      }
    }
    for (const v of variants) {
      const rx = new RegExp(`${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(?:为|是|:|：|=)?\\s*([^，。;；\\n]{1,${maxLen}})`);
      const m = t.match(rx);
      if (m) pushCandidate(m[1], "inline", v);
    }
  }

  // fallback: use generic extractor for each label if still empty
  for (const v of variants) {
    const val = extractFieldValueFromText(text, v);
    if (val) pushCandidate(val, "fallback", v);
  }

  const seen = new Set();
  return candidates.filter((c) => {
    const key = docgenNormalizeValueKey(c.value).slice(0, 120);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function docgenValueQualityScore(value, labels = [], method = "") {
  const v = String(value || "").trim();
  if (!v) return -10;
  if (docgenIsPlaceholderText(v)) return -10;
  let score = 0;
  const maxLen = docgenValueMaxLen(labels);
  if (v.length <= 12) score += 2;
  else if (v.length <= 60) score += 1;
  else if (v.length <= maxLen) score += 0;
  else score -= 2;
  if (/^v?\d+(\.\d+)+/i.test(v)) score += 1;
  if (labels.some((l) => docgenNormalizeValueKey(v) === docgenNormalizeValueKey(l))) score -= 2;
  if (method === "kv") score += 3;
  if (method === "table") score += 2;
  if (method === "dash") score += 1;
  if (method === "inline") score += 1;
  return score;
}

function docgenPickValueFromDocs(docs, labels, opts = {}) {
  const docScoreMap = opts.docScoreMap || new Map();
  const maxSources = Math.max(1, opts.maxSources || 1);
  const candidates = [];
  for (const doc of docs || []) {
    const text = docgenEvidenceText(doc);
    if (!text) continue;
    const extracted = docgenExtractValueCandidatesFromText(text, labels);
    for (const c of extracted) {
      const quality = docgenValueQualityScore(c.value, labels, c.method);
      const docScore = docScoreMap.get(doc.doc_id) || 0;
      candidates.push({
        ...c,
        doc_id: doc.doc_id,
        score: docScore + quality,
        quality
      });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  const distinctValues = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = docgenNormalizeValueKey(c.value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    distinctValues.push(c.value);
  }
  const sources = Array.from(new Set(candidates.slice(0, maxSources).map((c) => c.doc_id))).map((id) => ({ doc_id: id }));
  return {
    value: best.value,
    doc_id: best.doc_id,
    sources,
    candidates: candidates.slice(0, 6),
    conflict: distinctValues.length > 1,
    values: distinctValues
  };
}

function docgenExtractSectionSnippet(text, labels = []) {
  const lines = String(text || "").split(/\r?\n/);
  const keywords = docgenLabelVariants(labels);
  const picked = [];
  const addLine = (line) => {
    const t = String(line || "").trim();
    if (!t) return;
    if (docgenIsNoiseLine(t)) return;
    if (picked.includes(t)) return;
    picked.push(t);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = String(lines[i] || "").trim();
    if (!line) continue;
    if (docgenIsNoiseLine(line)) continue;
    if (keywords.length > 0 && !includesAny(line, keywords)) continue;
    addLine(line);
    if (lines[i + 1]) addLine(lines[i + 1]);
  }
  if (picked.length === 0) {
    for (const line of lines) {
      addLine(line);
      if (picked.length >= 8) break;
    }
  }
  return picked.slice(0, 12).join("\n").trim();
}

function docgenFindValueInDoc(doc, labels = []) {
  const text = docgenEvidenceText(doc);
  if (!text) return "";
  const candidates = docgenExtractValueCandidatesFromText(text, labels);
  return candidates[0]?.value || "";
}

function docgenSelectEvidenceDocsForLabels(labels, opts = {}) {
  const text = labels.join(" ");
  const target = { text, kind: opts.kind || "field", keywords: labels };
  return docgenSelectEvidenceDocs(target, opts);
}

function docgenAutoFillFromEvidence() {
  const tpl = currentTemplate();
  if (!tpl) {
    alert("当前没有模板。");
    return;
  }
  const strategy = docgenEvidenceStrategy();
  const values = docgenFieldValuesForTemplate(tpl.template_id);
  const docs = docgenEvidenceDocs();
  const refText = String(state.docgen.reference_text || "");
  const product = state.docgen.product_meta || {};
  const prodSources = docgenProductSources();
  let filled = 0;
  let filledProduct = 0;
  let filledSections = 0;
  let conflictFields = 0;
  let conflictProduct = 0;

  for (const pf of DOCGEN_PRODUCT_FIELDS) {
    if (product[pf.key] && !docgenIsPlaceholderText(product[pf.key])) continue;
    const labels = Array.from(new Set([pf.label, ...(pf.keywords || [])].filter(Boolean)));
    const rank = docgenRankEvidenceDocs({ text: labels.join(" "), kind: "product", keywords: labels }, { exclude_doc_control: true });
    const orderedDocs = rank.scored.map((s) => s.doc);
    const docScoreMap = new Map(rank.scored.map((s) => [s.doc.doc_id, s.score]));
    let valuePick = docgenPickValueFromDocs(orderedDocs.length > 0 ? orderedDocs : docs, labels, {
      docScoreMap,
      maxSources: strategy.max_docs_per_target
    });
    if (!valuePick && refText) {
      const val = extractFieldValueFromText(refText, labels[0] || "");
      if (val) valuePick = { value: val, doc_id: "reference", sources: [], candidates: [], conflict: false, values: [val] };
    }
    if (valuePick && valuePick.value) {
      product[pf.key] = valuePick.value;
      prodSources[pf.key] = prodSources[pf.key] || {};
      prodSources[pf.key].source = valuePick.doc_id === "reference" ? "reference" : `evidence:${valuePick.doc_id}`;
      prodSources[pf.key].sources = docgenNormalizeSources(valuePick.sources || [{ doc_id: valuePick.doc_id }]);
      prodSources[pf.key].value_candidates = valuePick.candidates || [];
      prodSources[pf.key].value_conflict = !!valuePick.conflict;
      if (valuePick.conflict) conflictProduct++;
      prodSources[pf.key].updated_at = nowIso();
      filledProduct++;
    }
  }

  for (const f of tpl.fields || []) {
    if (!f) continue;
    if (values[f.field_id]?.value && !docgenIsPlaceholderText(values[f.field_id]?.value)) continue;
    const synonyms = docgenFieldSynonyms(f.label || "", f.key || "");
    const labels = Array.from(new Set([f.label, ...(synonyms || [])].filter(Boolean)));
    const rank = docgenRankEvidenceDocs({ text: labels.join(" "), kind: "field", keywords: labels }, { exclude_doc_control: true });
    const orderedDocs = rank.scored.map((s) => s.doc);
    const docScoreMap = new Map(rank.scored.map((s) => [s.doc.doc_id, s.score]));
    let valuePick = docgenPickValueFromDocs(orderedDocs.length > 0 ? orderedDocs : docs, labels, {
      docScoreMap,
      maxSources: strategy.max_docs_per_target
    });
    if (!valuePick && refText) {
      const val = extractFieldValueFromText(refText, labels[0] || "");
      if (val) valuePick = { value: val, doc_id: "reference", sources: [], candidates: [], conflict: false, values: [val] };
    }
    if (valuePick && valuePick.value) {
      values[f.field_id] = values[f.field_id] || {};
      values[f.field_id].value = valuePick.value;
      values[f.field_id].source = valuePick.doc_id === "reference" ? "reference" : `evidence:${valuePick.doc_id}`;
      values[f.field_id].sources = docgenNormalizeSources(valuePick.sources || [{ doc_id: valuePick.doc_id }]);
      values[f.field_id].value_candidates = valuePick.candidates || [];
      values[f.field_id].value_conflict = !!valuePick.conflict;
      if (valuePick.conflict) conflictFields++;
      values[f.field_id].updated_at = nowIso();
      filled++;
    }
  }

  const sectionValues = docgenSectionValuesForTemplate(tpl.template_id);
  for (const s of tpl.sections || []) {
    if (!s?.section_id) continue;
    if (sectionValues[s.section_id]?.content && !docgenIsPlaceholderText(sectionValues[s.section_id]?.content)) continue;
    const labels = [s.title || ""].filter(Boolean);
    const rank = docgenRankEvidenceDocs({ text: labels.join(" "), kind: "section", keywords: labels }, { exclude_doc_control: true });
    const picked = rank.scored.map((s) => s.doc).filter((d) => String(docgenEvidenceText(d)).trim().length > 0);
    const limit = Math.max(1, strategy.max_docs_per_target || 1);
    const topDocs = picked.slice(0, limit);
    let content = "";
    let sources = [];
    if (topDocs.length > 0) {
      const parts = [];
      for (const d of topDocs) {
        const text = docgenEvidenceText(d);
        const snippet = docgenExtractSectionSnippet(text, labels);
        if (!snippet) continue;
        parts.push(`【证据 ${d.doc_id}】\n${snippet}`);
        sources.push({ doc_id: d.doc_id });
      }
      content = parts.join("\n\n").trim();
    }
    if (!content && refText) {
      const sections = splitTextByHeadings(refText || "");
      for (const sec of sections) {
        if (looseIncludes(sec.title, s.title || "") || looseIncludes(s.title || "", sec.title)) {
          content = sec.content || "";
          break;
        }
      }
    }
    if (!content) continue;
    sectionValues[s.section_id] = sectionValues[s.section_id] || {};
    sectionValues[s.section_id].content = content;
    sectionValues[s.section_id].sources = docgenNormalizeSources(sources);
    sectionValues[s.section_id].updated_at = nowIso();
    filledSections++;
  }
  saveTenantState();
  renderDocgenProductMeta();
  renderDocgenProductSourcesTable();
  renderDocgenFieldValues();
  renderDocgenSectionValues();
  renderDocgenEvidenceSummary();
  renderDocgenEvidenceMatrix();
  renderDocgenQuality();
  renderDocgenBundles();
  const parts = [];
  if (filledProduct > 0) parts.push(`产品字段 ${filledProduct} 个`);
  if (filled > 0) parts.push(`模板字段 ${filled} 个`);
  if (filledSections > 0) parts.push(`章节内容 ${filledSections} 个`);
  if (conflictProduct + conflictFields > 0) parts.push(`存在候选冲突 ${conflictProduct + conflictFields} 项（建议复核）`);
  alert(parts.length > 0 ? `已自动填充：${parts.join("，")}（基于证据文档摘要）。` : "未匹配到可自动填充的字段。");
}

function buildDocgenMarkdown(payload) {
  const title = payload.doc_title || "质量文档";
  const meta = payload.product || {};
  const docTypeName = payload.doc_type?.name || payload.doc_type?.id || "doc_type";
  const version = payload.version || "draft";
  const metaLabels = docgenProductLabelMap();
  const productSources = payload.product_sources || {};
  const lines = [];
  lines.push(`# ${title}`);
  lines.push("");
  lines.push(`- 文档类型：${docTypeName}`);
  lines.push(`- 版本：${version}`);
  lines.push(`- 生成时间：${payload.generated_at || nowIso()}`);
  lines.push("");
  lines.push("## 产品信息");
  for (const f of DOCGEN_PRODUCT_FIELDS) {
    const v = meta[f.key];
    if (!v) continue;
    const src = productSources?.[f.key]?.sources || [];
    const srcIds = Array.isArray(src) ? src.map((s) => s.doc_id).filter(Boolean) : [];
    const srcText = srcIds.length > 0 ? `（证据：${srcIds.join("、")}）` : "";
    lines.push(`- ${f.label}：${v}${srcText}`);
  }
  for (const [k, v] of Object.entries(meta)) {
    if (!v) continue;
    if (metaLabels[k]) continue;
    lines.push(`- ${k}：${v}`);
  }
  lines.push("");
  if (payload.meta) {
    lines.push("## 生成元数据");
    if (payload.meta.system_version) lines.push(`- 系统版本：${payload.meta.system_version}`);
    if (payload.meta.llm_mode) lines.push(`- 模型模式：${payload.meta.llm_mode}`);
    if (payload.meta.llm_model) lines.push(`- 模型名称：${payload.meta.llm_model}`);
    if (payload.meta.reqbank_versions) lines.push(`- 法规库版本：${JSON.stringify(payload.meta.reqbank_versions)}`);
    if (payload.meta.evidence_coverage) lines.push(`- 证据覆盖：${JSON.stringify(payload.meta.evidence_coverage)}`);
    lines.push("");
  }
  lines.push("## 关键信息（字段字典）");
  for (const f of payload.fields || []) {
    const label = f.label || f.key || "字段";
    const val = f.value ? String(f.value) : "<待补充>";
    const srcIds = Array.isArray(f.sources) ? f.sources.map((s) => s.doc_id).filter(Boolean) : [];
    const srcText = srcIds.length > 0 ? `（证据：${srcIds.join("、")}）` : f.source ? `（来源：${f.source}）` : "";
    lines.push(`- ${label}：${val}${srcText}`);
  }
  lines.push("");
  let idx = 1;
  for (const s of payload.sections || []) {
    lines.push(`## ${idx++}. ${s.title || "章节"}`);
    lines.push("");
    lines.push(s.content || "（待补充）");
    const secIds = Array.isArray(s.sources) ? s.sources.map((x) => x.doc_id).filter(Boolean) : [];
    if (secIds.length > 0) {
      lines.push("");
      lines.push(`证据：${secIds.join("、")}`);
    }
    lines.push("");
  }
  lines.push(`> ${DOCGEN_DISCLAIMER}`);
  return lines.join("\n");
}

function buildDocgenPayload() {
  docgenReadProductMetaFromForm();
  const tpl = currentTemplate();
  const dt = currentDocType();
  if (!tpl || !dt) return null;
  const fields = (tpl.fields || []).map((f) => {
    const values = docgenFieldValuesForTemplate(tpl.template_id);
    const val = values[f.field_id]?.value || "";
    const sources = docgenSourcesForValue(values, f.field_id);
    return {
      label: f.label,
      key: f.key,
      required: !!f.required,
      value: val,
      source: values[f.field_id]?.source || "",
      sources,
      sources_text: docgenSourceSummary(sources)
    };
  });
  const sections = (tpl.sections || []).map((s) => {
    const values = docgenSectionValuesForTemplate(tpl.template_id);
    const sources = docgenSourcesForValue(values, s.section_id);
    return { title: s.title, required: !!s.required, content: values[s.section_id]?.content || "", sources, sources_text: docgenSourceSummary(sources) };
  });
  const title = String($("docgenDocTitle")?.value || "").trim() || `${dt.name}（${state.docgen.product_meta?.product_name || "产品"}）`;
  const version = String($("docgenDocVersion")?.value || "").trim() || "DRAFT.1";

  const base = {
    format: "docx",
    doc_title: title,
    doc_type: { id: dt.doc_type_id, name: dt.name },
    version,
    generated_at: nowIso(),
    product: state.docgen.product_meta || {},
    product_sources: (() => {
      const out = {};
      const map = docgenProductSources();
      for (const f of DOCGEN_PRODUCT_FIELDS) {
        const entry = map[f.key];
        if (!entry) continue;
        out[f.key] = {
          source: entry.source || "",
          sources: docgenNormalizeSources(entry.sources || [])
        };
      }
      return out;
    })(),
    fields,
    sections
  };
  base.meta = docgenBuildMeta(base, tpl, dt);
  return base;
}

function docgenPreviewMarkdown() {
  const payload = buildDocgenPayload();
  const pre = $("docgenPreview");
  if (!payload || !pre) return;
  pre.textContent = buildDocgenMarkdown(payload);
}

function docgenValidatePayload(payload, tpl) {
  if (!payload || !tpl) return { ok: false, missing_fields: [], missing_sections: [], missing_product_values: [] };
  const missing_fields = [];
  const missing_sections = [];
  const missing_product_values = [];

  const fieldMap = new Map((payload.fields || []).map((f) => [f.label, f]));
  for (const f of tpl.fields || []) {
    if (!f?.required) continue;
    const found = fieldMap.get(f.label);
    const val = found?.value || "";
    if (!String(val || "").trim()) missing_fields.push(f.label);
  }

  const secMap = new Map((payload.sections || []).map((s) => [s.title, s]));
  for (const s of tpl.sections || []) {
    if (!s?.required) continue;
    const found = secMap.get(s.title);
    const content = found?.content || "";
    if (!String(content || "").trim()) missing_sections.push(s.title);
  }

  const product = payload.product || {};
  for (const f of docgenRequiredProductFields()) {
    if (!String(product[f.key] || "").trim()) missing_product_values.push(f.label || f.key);
  }

  return {
    ok: missing_fields.length === 0 && missing_sections.length === 0 && missing_product_values.length === 0,
    missing_fields,
    missing_sections,
    missing_product_values
  };
}

async function docgenRenderDownload() {
  const payload = buildDocgenPayload();
  if (!payload) {
    alert("请先选择模板与文档类型。");
    return;
  }
  const tpl = currentTemplate();
  const templateCheck = docgenValidateTemplate(tpl);
  renderDocgenTemplateValidation();
  if (!templateCheck.ok) {
    alert("模板校验未通过，请先修复模板后再生成。");
    return;
  }
  const validation = docgenValidatePayload(payload, tpl);
  renderDocgenValidation(validation);
  renderDocgenEvidenceSummary();
  renderDocgenQuality();
  if (!validation.ok) {
    alert("存在必填缺失，请先补齐后再生成。");
    return;
  }
  const fmt = String($("docgenRenderFormat")?.value || "docx");
  const deliveryMode = state.docgen?.prefs?.delivery_mode || "off";
  if (deliveryMode === "on") {
    const rules = docgenDeliveryRules();
    if (rules.require_template_policy_ok && templateCheck.policy_errors.length > 0) {
      alert("交付校验未通过：模板治理错误未修复。请先完善模板治理规则后再生成。");
      return;
    }
    if (rules.require_template_approved && String(tpl?.status || "draft") !== "approved") {
      alert("交付校验未通过：模板状态必须为 approved。请先完成模板治理审批。");
      return;
    }
    if (rules.require_dict_approved) {
      const meta = docgenFieldDictionaryMeta();
      if (String(meta.status || "draft") !== "approved") {
        alert("交付校验未通过：字段字典状态必须为 approved。请先完成字典治理审批。");
        return;
      }
    }
    if (fmt === "docx" && rules.require_docx_core_tags) {
      const docxId = docgenSelectedDocxTemplateId();
      if (docxId) {
        const meta = docgenDocxTemplates().find((t) => t.template_id === docxId) || null;
        const coverage = meta ? docgenDocxTemplateCoverage(meta) : null;
        if (coverage && coverage.missing.length > 0) {
          if (coverage.full_list) {
            alert(`交付校验未通过：Docx 模板缺少核心变量：${coverage.missing.join("、")}`);
            return;
          }
          const ok = confirm(`Docx 模板可能缺少核心变量：${coverage.missing.join("、")}。是否继续生成？`);
          if (!ok) return;
        }
      }
    }
    if (rules.require_evidence || rules.require_product_evidence) {
      const issues = docgenEvidenceIssues(payload, tpl);
      const hasGeneralIssues =
        issues.missing_sections.length > 0 ||
        issues.unapproved_sections.length > 0 ||
        issues.missing_fields.length > 0 ||
        issues.unapproved_fields.length > 0 ||
        issues.expired_sections.length > 0 ||
        issues.not_applicable_sections.length > 0 ||
        issues.expired_fields.length > 0 ||
        issues.not_applicable_fields.length > 0;
      const hasProductIssues =
        issues.missing_product_evidence.length > 0 ||
        issues.unapproved_product.length > 0 ||
        issues.expired_product.length > 0 ||
        issues.not_applicable_product.length > 0;
      if (rules.require_evidence && hasGeneralIssues) {
        alert("交付校验未通过：存在缺失/未批准/过期证据（章节/字段）。请先补齐后再生成。");
        return;
      }
      if (rules.require_product_evidence && hasProductIssues) {
        alert("交付校验未通过：产品字段证据不完整或未批准。请先补齐后再生成。");
        return;
      }
    }
    if (rules.require_quality_score) {
      const quality = docgenQualityScore(payload, tpl);
      const threshold = state.docgen?.prefs?.delivery_threshold ?? 85;
      if (quality.score < threshold) {
        alert(`交付校验未通过：质量评分 ${quality.score} 低于阈值 ${threshold}。`);
        return;
      }
    }
  }
  if (fmt === "md") {
    const md = buildDocgenMarkdown(payload);
    downloadText(`${payload.doc_title || "docgen"}_${Date.now()}.md`, md, "text/markdown");
    addAudit("docgen_render_md", { title: payload.doc_title, doc_type: payload.doc_type?.id || null });
    return;
  }
  if (!api.enabled) {
    alert("生成 docx/pdf 需要在服务器模式下运行。");
    return;
  }
  payload.tenant_id = state.selectedTenant?.tenant_id || null;
  const docxTemplateId = docgenSelectedDocxTemplateId();
  if (fmt === "docx" && docxTemplateId) payload.docx_template_id = docxTemplateId;
  payload.format = fmt;
  try {
    const res = await apiFetchBlob("/api/docgen/render", { method: "POST", body: JSON.stringify(payload) });
    const blob = await res.blob();
    const cd = res.headers.get("content-disposition") || "";
    const name = filenameFromDisposition(cd) || `${payload.doc_title || "docgen"}_${Date.now()}.${fmt}`;
    downloadBlob(name, blob);
    addAudit("docgen_render_file", { title: payload.doc_title, format: fmt, bytes: blob.size });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    const detail = err?.body?.detail ? `${err.body.error}: ${err.body.detail}` : err?.body?.error || err?.status || err;
    alert(`生成失败：${String(detail)}`);
  }
}

function extractKeywords(text) {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const parts = raw.split(/[\s,，、;；:：\(\)（）]/).map((x) => x.trim()).filter((x) => x.length >= 2);
  if (parts.length > 0) return Array.from(new Set(parts));
  if (raw.length <= 2) return [raw];
  const out = new Set();
  for (let i = 0; i < raw.length - 1; i++) {
    out.add(raw.slice(i, i + 2));
  }
  return Array.from(out);
}

function docgenComplianceReportForPayload(payload, tpl, frameworksOverride = null) {
  if (!tpl || !state.reqbank) return null;
  const dt = currentDocType();
  const frameworks =
    frameworksOverride ||
    (dt?.frameworks && dt.frameworks.length > 0 ? dt.frameworks : ["nmpa_demo", "fda_demo", "eu_mdr_demo"]);
  const contentIndex = [];
  if (tpl.name) contentIndex.push({ label: "模板名称", text: tpl.name });
  for (const s of tpl.sections || []) {
    if (s?.title) contentIndex.push({ label: `章节标题:${s.title}`, text: s.title });
  }
  for (const f of tpl.fields || []) {
    if (f?.label) contentIndex.push({ label: `字段名:${f.label}`, text: f.label });
  }
  if (payload) {
    if (payload.doc_title) contentIndex.push({ label: "文档标题", text: payload.doc_title });
    for (const f of payload.fields || []) {
      if (!f?.value) continue;
      contentIndex.push({ label: `字段值:${f.label || f.key || "字段"}`, text: f.value });
    }
    for (const s of payload.sections || []) {
      if (!s?.content) continue;
      contentIndex.push({ label: `章节内容:${s.title || "章节"}`, text: s.content });
    }
    for (const [k, v] of Object.entries(payload.product || {})) {
      if (!v) continue;
      contentIndex.push({ label: `产品字段:${k}`, text: v });
    }
  }
  const searchText = contentIndex
    .map((c) => String(c.text || "").trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, 200000);

  const reports = [];
  for (const fw of frameworks) {
    const cps = currentCheckpointsForFramework(fw);
    const hits = [];
    const gaps = [];
    for (const cp of cps) {
      const needles = extractKeywords(cp.title).concat(cp.checks || []);
      const matchSources = [];
      for (const part of contentIndex) {
        if (!part?.text) continue;
        if (includesAny(part.text, needles)) {
          matchSources.push(part.label);
          if (matchSources.length >= 6) break;
        }
      }
      const ok = matchSources.length > 0;
      if (ok) hits.push({ ...cp, match_sources: matchSources, matched_keywords: needles.slice(0, 6) });
      else gaps.push(cp);
    }
    reports.push({ framework_id: fw, total: cps.length, hits, gaps });
  }
  return { frameworks, reports, search_text_len: searchText.length };
}

function docgenComplianceReport() {
  const tpl = currentTemplate();
  const payload = buildDocgenPayload();
  return docgenComplianceReportForPayload(payload, tpl);
}

function docgenTemplateTargets(tpl) {
  const targets = [];
  for (const s of tpl.sections || []) {
    targets.push({ kind: "section", id: s.section_id, title: s.title || "", required: !!s.required });
  }
  for (const f of tpl.fields || []) {
    targets.push({ kind: "field", id: f.field_id, title: f.label || f.key || "", required: !!f.required });
  }
  return targets;
}

function docgenKeywordScore(text, keywords) {
  if (!text || !Array.isArray(keywords)) return 0;
  const hay = normalizeLooseKey(text);
  let score = 0;
  for (const kw of keywords) {
    const needle = normalizeLooseKey(kw);
    if (!needle) continue;
    if (hay.includes(needle)) score++;
  }
  return score;
}

function docgenBestTargetForCheckpoint(cp, targets) {
  if (!cp) return null;
  const keywords = extractKeywords(`${cp.title || ""} ${(cp.checks || []).join(" ")}`);
  if (keywords.length === 0) return null;
  let best = null;
  let bestScore = 0;
  for (const t of targets) {
    const score = docgenKeywordScore(t.title, keywords);
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  if (!best || bestScore <= 0) return null;
  return { ...best, score: bestScore };
}

function docgenRuleMapping() {
  const tpl = currentTemplate();
  if (!tpl || !state.reqbank) return null;
  const dt = currentDocType();
  const frameworks = dt?.frameworks && dt.frameworks.length > 0 ? dt.frameworks : ["nmpa_demo", "fda_demo", "eu_mdr_demo"];
  const targets = docgenTemplateTargets(tpl);
  const result = [];

  for (const fw of frameworks) {
    const cps = currentCheckpointsForFramework(fw);
    const mappings = [];
    const unmapped = [];
    for (const cp of cps) {
      const best = docgenBestTargetForCheckpoint(cp, targets);
      if (!best) {
        unmapped.push(cp);
        continue;
      }
      mappings.push({
        checkpoint_id: cp.checkpoint_id,
        title: cp.title,
        target_kind: best.kind,
        target_title: best.title,
        score: best.score
      });
    }
    result.push({ framework_id: fw, total: cps.length, mappings, unmapped });
  }

  return result;
}

function exportDocgenMapping() {
  const mapping = docgenRuleMapping();
  if (!mapping) {
    alert("暂无法规映射可导出。");
    return;
  }
  const payload = { version: "v1", generated_at: nowIso(), mapping };
  downloadText(`docgen_mapping_${Date.now()}.json`, JSON.stringify(payload, null, 2), "application/json");
  addAudit("docgen_mapping_exported", { frameworks: mapping.map((m) => m.framework_id) });
}

function exportDocgenMappingCsv() {
  const mapping = docgenRuleMapping();
  if (!mapping) {
    alert("暂无法规映射可导出。");
    return;
  }
  const header = ["framework", "checkpoint_id", "title", "mapped", "target_kind", "target_title", "score"];
  const lines = [header.map(csvEscape).join(",")];
  for (const block of mapping) {
    for (const m of block.mappings || []) {
      lines.push(
        [
          block.framework_id,
          m.checkpoint_id,
          m.title,
          "yes",
          m.target_kind || "",
          m.target_title || "",
          m.score != null ? String(m.score) : ""
        ]
          .map(csvEscape)
          .join(",")
      );
    }
    for (const u of block.unmapped || []) {
      lines.push([block.framework_id, u.checkpoint_id, u.title, "no", "", "", ""].map(csvEscape).join(","));
    }
  }
  downloadText(`docgen_mapping_${Date.now()}.csv`, lines.join("\n"), "text/csv");
  addAudit("docgen_mapping_exported", { frameworks: mapping.map((m) => m.framework_id), format: "csv" });
}

function exportDocgenComplianceGaps() {
  const reportPack = docgenComplianceReport();
  if (!reportPack || !Array.isArray(reportPack.reports)) {
    alert("暂无合规检查结果可导出。");
    return;
  }
  const tpl = currentTemplate();
  const targets = tpl ? docgenTemplateTargets(tpl) : [];
  const out = [];
  for (const r of reportPack.reports) {
    for (const g of r.gaps || []) {
      const best = targets.length > 0 ? docgenBestTargetForCheckpoint(g, targets) : null;
      out.push({
        framework_id: r.framework_id,
        checkpoint_id: g.checkpoint_id,
        title: g.title,
        evidence_types: g.evidence_types || [],
        suggestion: best ? { kind: best.kind, title: best.title, score: best.score } : null
      });
    }
  }
  const payload = { version: "v1", generated_at: nowIso(), gaps: out };
  downloadText(`docgen_compliance_gaps_${Date.now()}.json`, JSON.stringify(payload, null, 2), "application/json");
  addAudit("docgen_compliance_exported", { gaps: out.length });
}

function docgenNextVersion(version) {
  const raw = String(version || "").trim();
  if (!raw) return "DRAFT.1";
  const m = raw.match(/^(.*?)(\d+)(\D*)$/);
  if (!m) return `${raw}.1`;
  const head = m[1];
  const num = Number(m[2] || "0");
  const tail = m[3] || "";
  if (Number.isNaN(num)) return `${raw}.1`;
  return `${head}${num + 1}${tail}`;
}

function docgenIsLocked(inst) {
  if (!inst) return false;
  if (inst.locked) return true;
  return ["approved", "obsolete"].includes(inst.status);
}

function buildDocgenInstanceFromPayload(payload, tpl, dt, options = {}) {
  const validation = docgenValidatePayload(payload, tpl);
  const quality = docgenQualityScore(payload, tpl);
  return {
    doc_instance_id: options.doc_instance_id || `DOCGEN-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 6)}`.toUpperCase(),
    doc_type_id: dt?.doc_type_id || null,
    template_id: tpl?.template_id || null,
    title: payload.doc_title,
    version: payload.version,
    status: options.status || "draft",
    created_at: nowIso(),
    updated_at: nowIso(),
    content_md: buildDocgenMarkdown(payload),
    fields: payload.fields,
    sections: payload.sections,
    product: payload.product,
    quality: validation,
    quality_score: quality.score,
    quality_grade: quality.grade,
    quality_breakdown: quality.breakdown || {},
    quality_summary: quality.summary || {},
    meta: payload.meta || null,
    generation_meta: options.generation_meta || null,
    approvals: [],
    derived_from: options.derived_from || null,
    locked: false
  };
}

function docgenCloneInstance(inst) {
  if (!inst) return;
  const tpl = inst.template_id ? state.templates.find((t) => t.template_id === inst.template_id) : currentTemplate();
  const dt = inst.doc_type_id ? state.docgen.doc_types.find((d) => d.doc_type_id === inst.doc_type_id) : currentDocType();
  const payload = {
    format: "docx",
    doc_title: inst.title,
    doc_type: { id: dt?.doc_type_id || inst.doc_type_id || "", name: dt?.name || inst.doc_type_id || "" },
    version: docgenNextVersion(inst.version),
    generated_at: nowIso(),
    product: inst.product || {},
    fields: inst.fields || [],
    sections: inst.sections || []
  };
  const cloned = buildDocgenInstanceFromPayload(payload, tpl, dt, { derived_from: inst.doc_instance_id });
  state.docgen.doc_instances.unshift(cloned);
  state.docgen.prefs.selected_doc_instance_id = cloned.doc_instance_id;
  addAudit("docgen_instance_cloned", { source: inst.doc_instance_id, new_id: cloned.doc_instance_id });
  saveTenantState();
  renderDocgenInstances();
  renderDocgenBundles();
  renderDocgenDiffSelectors();
  alert(`已复制为新版本：${cloned.version}`);
}

function newDocgenBundleId() {
  return `BUNDLE-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 6)}`.toUpperCase();
}

function docgenBundleCandidates() {
  ensureDocgenState();
  return state.docgen.doc_instances || [];
}

function docgenSelectedBundleCandidateIds() {
  ensureDocgenState();
  return Array.isArray(state.docgen.prefs.bundle_candidate_ids) ? state.docgen.prefs.bundle_candidate_ids : [];
}

function setDocgenSelectedBundleCandidateIds(ids) {
  ensureDocgenState();
  state.docgen.prefs.bundle_candidate_ids = Array.isArray(ids) ? ids : [];
  saveTenantState();
}

function renderDocgenBundleCandidates() {
  const table = $("docgenBundleCandidates");
  if (!table) return;
  const list = docgenBundleCandidates();
  table.innerHTML = "";
  if (list.length === 0) {
    table.innerHTML = "<tr><td>暂无 DocGen 版本</td></tr>";
    return;
  }
  const head = document.createElement("tr");
  head.innerHTML = "<th>选择</th><th>标题</th><th>版本</th><th>状态</th><th>质量</th><th>doc_type</th>";
  table.appendChild(head);
  const selected = new Set(docgenSelectedBundleCandidateIds());
  for (const inst of list) {
    const row = document.createElement("tr");
    const checked = selected.has(inst.doc_instance_id) ? "checked" : "";
    row.innerHTML = `
      <td><input type="checkbox" data-bundle-cand="${inst.doc_instance_id}" ${checked} /></td>
      <td>${inst.title || "文档"}</td>
      <td>${inst.version || "?"}</td>
      <td>${inst.status || "draft"}</td>
      <td>${inst.quality_score != null ? inst.quality_score : "n/a"}</td>
      <td>${inst.doc_type_id || "n/a"}</td>
    `;
    table.appendChild(row);
  }
  table.querySelectorAll("[data-bundle-cand]").forEach((el) => {
    el.addEventListener("change", () => {
      const ids = [];
      table.querySelectorAll("[data-bundle-cand]").forEach((cb) => {
        if (cb.checked) ids.push(cb.getAttribute("data-bundle-cand"));
      });
      setDocgenSelectedBundleCandidateIds(ids);
    });
  });
}

function docgenBundles() {
  ensureDocgenState();
  return Array.isArray(state.docgen.doc_bundles) ? state.docgen.doc_bundles : [];
}

function upsertDocgenInstance(inst) {
  if (!inst || !inst.doc_instance_id) return;
  ensureDocgenState();
  const idx = state.docgen.doc_instances.findIndex((x) => x.doc_instance_id === inst.doc_instance_id);
  if (idx >= 0) state.docgen.doc_instances[idx] = inst;
  else state.docgen.doc_instances.unshift(inst);
}

function upsertDocgenTypeFromList(docType) {
  if (!docType) return;
  ensureDocgenState();
  const id = docType.doc_type_id || docType.id;
  if (!id) return;
  const idx = state.docgen.doc_types.findIndex((d) => d.doc_type_id === id);
  const entry = {
    doc_type_id: id,
    name: docType.name || id,
    description: docType.description || "",
    frameworks: docType.frameworks || []
  };
  if (idx >= 0) state.docgen.doc_types[idx] = { ...state.docgen.doc_types[idx], ...entry };
  else state.docgen.doc_types.unshift(entry);
}

function docgenSelectedBundleId() {
  ensureDocgenState();
  return state.docgen.prefs.selected_bundle_id || null;
}

function setDocgenSelectedBundleId(id) {
  ensureDocgenState();
  state.docgen.prefs.selected_bundle_id = id || null;
  saveTenantState();
  renderDocgenBundles();
}

function docgenBundleSnapshot(instances) {
  return (instances || []).map((inst) => ({
    doc_instance_id: inst.doc_instance_id,
    doc_type_id: inst.doc_type_id || null,
    title: inst.title || "",
    version: inst.version || "",
    status: inst.status || "",
    quality_score: inst.quality_score ?? null,
    quality_grade: inst.quality_grade ?? null,
    updated_at: inst.updated_at || null
  }));
}

function docgenBundleStats(bundle) {
  const ids = bundle?.doc_instance_ids || [];
  const all = state.docgen.doc_instances || [];
  const docs = all.filter((d) => ids.includes(d.doc_instance_id));
  const approved = docs.filter((d) => d.status === "approved").length;
  const inReview = docs.filter((d) => d.status === "in_review").length;
  const draft = docs.filter((d) => d.status === "draft").length;
  return {
    total: docs.length,
    approved,
    in_review: inReview,
    draft
  };
}

function createDocgenBundleFromCandidates() {
  if (isReadOnlyRole()) return;
  const ids = docgenSelectedBundleCandidateIds();
  if (!ids || ids.length === 0) {
    alert("请先选择要打包的 DocGen 版本。");
    return;
  }
  const name = String($("docgenBundleName")?.value || "").trim() || `文档包_${state.docgen.product_meta?.product_name || "产品"}_${new Date().toISOString().slice(0, 10)}`;
  const instances = state.docgen.doc_instances.filter((d) => ids.includes(d.doc_instance_id));
  const bundle = {
    bundle_id: newDocgenBundleId(),
    name,
    product: state.docgen.product_meta || {},
    doc_instance_ids: ids.slice(),
    doc_instances_snapshot: docgenBundleSnapshot(instances),
    status: "draft",
    created_at: nowIso(),
    updated_at: nowIso(),
    approvals: []
  };
  state.docgen.doc_bundles.unshift(bundle);
  state.docgen.prefs.selected_bundle_id = bundle.bundle_id;
  addAudit("docgen_bundle_created", { bundle_id: bundle.bundle_id, docs: ids.length });
  saveTenantState();
  renderDocgenBundles();
  alert("已创建文档包。");
}

function renderDocgenBundleSelect() {
  const sel = $("docgenBundleSelect");
  if (!sel) return;
  const bundles = docgenBundles();
  sel.innerHTML = "";
  for (const b of bundles) {
    const opt = document.createElement("option");
    opt.value = b.bundle_id;
    opt.textContent = `${b.name} · ${b.status || "draft"}`;
    sel.appendChild(opt);
  }
  if (bundles.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "（暂无文档包）";
    sel.appendChild(opt);
  }
  const current = docgenSelectedBundleId();
  if (current && bundles.some((b) => b.bundle_id === current)) {
    sel.value = current;
  } else {
    const next = bundles[0]?.bundle_id || "";
    sel.value = next;
    if (next) {
      state.docgen.prefs.selected_bundle_id = next;
      saveTenantState();
    }
  }
}

function renderDocgenBundles() {
  renderDocgenBundleSelect();
  renderDocgenBundleCandidates();
  const wrap = $("docgenBundleList");
  if (!wrap) return;
  wrap.innerHTML = "";
  const bundles = docgenBundles();
  if (bundles.length === 0) {
    const card = document.createElement("div");
    card.className = "card";
    card.textContent = "暂无文档包。请先选择版本并创建。";
    wrap.appendChild(card);
    return;
  }
  const selected = docgenSelectedBundleId();
  for (const b of bundles) {
    const stats = docgenBundleStats(b);
    const approvals = Array.isArray(b.approvals) ? b.approvals : [];
    const lastApproval = approvals[0] || null;
    const card = document.createElement("div");
    card.className = "card";
    const active = b.bundle_id === selected ? "（当前）" : "";
    card.innerHTML = `
      <div class="cardTop">
        <div class="cardTitle">${b.name || "文档包"} ${active}</div>
        <div class="pill ${b.status === "approved" ? "ok" : b.status === "rejected" ? "bad" : b.status === "in_review" ? "warn" : ""}">${b.status || "draft"}</div>
      </div>
      <div class="cardBody">
        <div>bundle_id=${b.bundle_id}</div>
        <div>文档数量：${stats.total}（approved ${stats.approved} / in_review ${stats.in_review} / draft ${stats.draft}）</div>
        <div>更新时间：${b.updated_at ? new Date(b.updated_at).toLocaleString() : ""}</div>
        <div>审批记录：${approvals.length}</div>
        <div>最近审批：${lastApproval ? `${lastApproval.decision} · ${lastApproval.name || "n/a"} · ${lastApproval.at || ""}` : "无"}</div>
      </div>
      <div class="evRow">
        <button class="btn ghost" data-bundle-action="select" data-bundle-id="${b.bundle_id}">设为当前</button>
        <button class="btn ghost" data-bundle-action="export" data-bundle-id="${b.bundle_id}">导出</button>
      </div>
    `;
    wrap.appendChild(card);
  }
  wrap.querySelectorAll("[data-bundle-action]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const action = e.currentTarget.getAttribute("data-bundle-action");
      const id = e.currentTarget.getAttribute("data-bundle-id");
      if (action === "select") {
        setDocgenSelectedBundleId(id);
      } else if (action === "export") {
        exportDocgenBundlePack(id);
      }
    });
  });
  renderDocgenBundleDetail();
}

function renderDocgenBundleDetail() {
  const pre = $("docgenBundleDetail");
  if (!pre) return;
  const id = docgenSelectedBundleId();
  const bundle = docgenBundles().find((b) => b.bundle_id === id);
  if (!bundle) {
    pre.textContent = "暂无文档包详情。";
    return;
  }
  const ids = bundle.doc_instance_ids || [];
  const docs = state.docgen.doc_instances
    .filter((d) => ids.includes(d.doc_instance_id))
    .map((d) => ({
      doc_instance_id: d.doc_instance_id,
      doc_type_id: d.doc_type_id,
      title: d.title,
      version: d.version,
      status: d.status,
      quality_score: d.quality_score ?? null
    }));
  const pending = docs.filter((d) => d.status !== "approved");
  pre.textContent = JSON.stringify(
    {
      bundle,
      docs,
      approval_guard: {
        pending_count: pending.length,
        pending_docs: pending.map((d) => `${d.title || "文档"}·${d.version || "?"}`)
      }
    },
    null,
    2
  );
}

function submitDocgenBundleForReview() {
  const id = docgenSelectedBundleId();
  const bundle = docgenBundles().find((b) => b.bundle_id === id);
  if (!bundle) {
    alert("请先选择文档包。");
    return;
  }
  const ids = bundle.doc_instance_ids || [];
  const docs = state.docgen.doc_instances.filter((d) => ids.includes(d.doc_instance_id));
  const unapproved = docs.filter((d) => d.status !== "approved").map((d) => `${d.title || "文档"}·${d.version || "?"}`);
  if (unapproved.length > 0) {
    alert(`文档包包含未批准版本，提交审批前请先完成：${unapproved.slice(0, 6).join("、")}${unapproved.length > 6 ? "…" : ""}`);
    return;
  }
  bundle.status = "in_review";
  bundle.updated_at = nowIso();
  addAudit("docgen_bundle_submitted", { bundle_id: bundle.bundle_id });
  saveTenantState();
  renderDocgenBundles();
}

let _docgenBundleApprovalTarget = null;

function openDocgenBundleApprovalDialog(decision) {
  const id = docgenSelectedBundleId();
  const bundle = docgenBundles().find((b) => b.bundle_id === id);
  if (!bundle) {
    alert("请先选择文档包。");
    return;
  }
  if (decision === "approve") {
    const ids = bundle.doc_instance_ids || [];
    const docs = state.docgen.doc_instances.filter((d) => ids.includes(d.doc_instance_id));
    const pending = docs.filter((d) => d.status !== "approved");
    if (pending.length > 0) {
      const names = pending.map((d) => `${d.title || "文档"}·${d.version || "?"}`);
      alert(`存在未批准的文档版本，无法批准文档包：${names.slice(0, 6).join("、")}${names.length > 6 ? "…" : ""}`);
      return;
    }
  }
  _docgenBundleApprovalTarget = { bundleId: bundle.bundle_id, decision };
  const dlg = $("docgenBundleApprovalDialog");
  if (!dlg) return;
  const profile = getDefaultSignProfile();
  $("docgenBundleApprovalName").value = bundle.name || "";
  $("docgenBundleApprovalUser").value = profile.name || api.user?.display_name || api.user?.username || "";
  $("docgenBundleApprovalDept").value = profile.dept || "";
  const roleSel = $("docgenBundleApprovalRole");
  if (roleSel) {
    const defaultRole = api.user?.roles && api.user.roles.length > 0 ? api.user.roles[0] : "qa_manager";
    roleSel.value = defaultRole;
  }
  $("docgenBundleApprovalNote").value = "";
  $("docgenBundleApprovalStatus").textContent = decision === "approve" ? "准备批准文档包。" : "准备驳回文档包。";
  dlg.showModal();
}

function submitDocgenBundleApprovalDialog() {
  if (!_docgenBundleApprovalTarget) return;
  const { bundleId, decision } = _docgenBundleApprovalTarget;
  const bundle = docgenBundles().find((b) => b.bundle_id === bundleId);
  if (!bundle) return;
  const user = $("docgenBundleApprovalUser")?.value?.trim() || "";
  if (!user) {
    $("docgenBundleApprovalStatus").textContent = "请填写审批人姓名。";
    return;
  }
  const role = $("docgenBundleApprovalRole")?.value || "";
  const dept = $("docgenBundleApprovalDept")?.value?.trim() || "";
  const note = $("docgenBundleApprovalNote")?.value?.trim() || "";
  bundle.approvals = Array.isArray(bundle.approvals) ? bundle.approvals : [];
  bundle.approvals.unshift({ decision, name: user, role, dept, note, at: nowIso() });
  bundle.status = decision === "approve" ? "approved" : "rejected";
  bundle.updated_at = nowIso();
  if (decision === "approve") {
    bundle.approved_at = nowIso();
    bundle.approved_by = user;
  }
  addAudit("docgen_bundle_approved", { bundle_id: bundle.bundle_id, decision, by: user });
  saveTenantState();
  renderDocgenBundles();
  $("docgenBundleApprovalDialog")?.close();
  _docgenBundleApprovalTarget = null;
}

async function exportDocgenBundlePack(bundleId) {
  const bundle = docgenBundles().find((b) => b.bundle_id === bundleId);
  if (!bundle) {
    alert("未找到文档包。");
    return;
  }
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const instances = state.docgen.doc_instances.filter((d) => (bundle.doc_instance_ids || []).includes(d.doc_instance_id));
  const pending = instances.filter((d) => d.status !== "approved").map((d) => `${d.title || "文档"}·${d.version || "?"}`);
  if (pending.length > 0) {
    const ok = confirm(`文档包包含未批准版本：${pending.slice(0, 6).join("、")}${pending.length > 6 ? "…" : ""}。仍要导出？`);
    if (!ok) return;
  }
  const pack = {
    version: "v1",
    generated_at: nowIso(),
    tenant: { tenant_id: tid, name: state.selectedTenant?.name || null },
    bundle,
    doc_instances: instances,
    doc_types: state.docgen.doc_types || [],
    templates: state.templates || [],
    reports: (() => {
      const conflict = buildDocgenConflictHandlingReportData();
      return conflict ? { conflict_handling: conflict } : {};
    })()
  };
  const txt = JSON.stringify(pack, null, 2);
  const integrity = await sha256HexOrNull(txt);
  const wrapped = JSON.stringify({ version: "v1", integrity_sha256: integrity, pack }, null, 2);
  downloadText(`docgen-bundle_${tid}_${bundle.bundle_id}_${Date.now()}.json`, wrapped, "application/json");
  addAudit("docgen_bundle_exported", {
    tenant_id: tid,
    bundle_id: bundle.bundle_id,
    integrity: integrity ? shortHash(integrity) : null,
    report_conflict: !!(pack.reports && pack.reports.conflict_handling)
  });
}

async function verifyDocgenBundlePack(rawText) {
  const parsed = JSON.parse(rawText);
  const wrapper = parsed && typeof parsed === "object" && "pack" in parsed;
  const expected = wrapper ? parsed.integrity_sha256 : null;
  const pack = wrapper ? parsed.pack : parsed;
  let computed = null;
  let integrityOk = null;
  if (expected && globalThis.crypto?.subtle) {
    computed = await sha256Hex(JSON.stringify(pack, null, 2));
    integrityOk = computed === expected;
  }
  const ok = !!(pack && pack.bundle && Array.isArray(pack.doc_instances));
  const fail_reason = ok ? (integrityOk === false ? "integrity_mismatch" : null) : "bad_pack";
  return { ok: ok && integrityOk !== false, wrapper, expected_sha256: expected, computed_sha256: computed, integrity_ok: integrityOk, pack, fail_reason };
}

async function importDocgenBundlePackFromFile(file) {
  if (isReadOnlyRole()) return;
  if (!file) return;
  const raw = await file.text();
  let verification;
  try {
    verification = await verifyDocgenBundlePack(raw);
  } catch (e) {
    alert(`导入失败：${String(e?.message || e)}`);
    return;
  }
  if (!verification.ok) {
    alert(`导入失败：${verification.fail_reason || "unknown"}`);
    addAudit("docgen_bundle_import_failed", { file: file.name, reason: verification.fail_reason || "unknown" });
    return;
  }
  const pack = verification.pack || {};
  if (Array.isArray(pack.templates)) {
    for (const t of pack.templates) upsertTemplate(t);
  }
  if (Array.isArray(pack.doc_types)) {
    for (const dt of pack.doc_types) upsertDocgenTypeFromList(dt);
  }
  if (Array.isArray(pack.doc_instances)) {
    for (const inst of pack.doc_instances) upsertDocgenInstance(inst);
  }
  const bundle = pack.bundle;
  if (bundle && bundle.bundle_id) {
    const idx = state.docgen.doc_bundles.findIndex((b) => b.bundle_id === bundle.bundle_id);
    if (idx >= 0) state.docgen.doc_bundles[idx] = bundle;
    else state.docgen.doc_bundles.unshift(bundle);
    state.docgen.prefs.selected_bundle_id = bundle.bundle_id;
  }
  saveTenantState();
  renderDocgenBundles();
  renderDocgenInstances();
  addAudit("docgen_bundle_imported", { bundle_id: bundle?.bundle_id || null, docs: pack.doc_instances?.length || 0 });
  alert("文档包已导入。");
}

function createDocgenInstance() {
  const payload = buildDocgenPayload();
  if (!payload) {
    alert("请先选择模板与文档类型。");
    return;
  }
  const tpl = currentTemplate();
  const validation = docgenValidatePayload(payload, tpl);
  renderDocgenValidation(validation);
  const dt = currentDocType();
  const instance = buildDocgenInstanceFromPayload(payload, tpl, dt, { generation_meta: state.docgen.last_generation_meta || null });
  state.docgen.doc_instances.unshift(instance);
  state.docgen.prefs.selected_doc_instance_id = instance.doc_instance_id;
  addAudit("docgen_instance_created", { doc_instance_id: instance.doc_instance_id, doc_type_id: instance.doc_type_id, version: instance.version });
  saveTenantState();
  renderDocgenInstances();
  renderDocgenDiffSelectors();
  alert("已保存为文档草稿（版本管理）。");
}

function updateDocgenInstanceStatus(instanceId, status, note = "") {
  const inst = state.docgen.doc_instances.find((x) => x.doc_instance_id === instanceId);
  if (!inst) return;
  if (docgenIsLocked(inst) && status !== "obsolete") {
    alert("该版本已锁定，不能修改状态。");
    return;
  }
  inst.status = status;
  inst.updated_at = nowIso();
  if (note) inst.status_note = note;
  if (["approved", "obsolete"].includes(status)) {
    inst.locked = true;
    inst.locked_at = nowIso();
  }
  addAudit("docgen_instance_status", { doc_instance_id: instanceId, status, note });
  saveTenantState();
  renderDocgenInstances();
}

function openDocgenApprovalDialog(instanceId, decision) {
  const inst = state.docgen.doc_instances.find((x) => x.doc_instance_id === instanceId);
  if (!inst) return;
  if (docgenIsLocked(inst)) {
    alert("该版本已锁定，无法再次审批。");
    return;
  }
  if (inst.status !== "in_review") {
    const ok = confirm(`该版本当前状态为 ${inst.status || "draft"}，不在“审批中”。是否继续执行审批？`);
    if (!ok) return;
  }
  if (decision === "approve" && inst.quality && inst.quality.ok === false) {
    alert("该版本存在必填缺失，无法批准。请先补齐后重新生成版本。");
    return;
  }
  _docgenApprovalTarget = { instanceId, decision };
  const dlg = $("docgenApprovalDialog");
  if (!dlg) return;
  const profile = getDefaultSignProfile();
  $("docgenApprovalName").value = profile.name || api.user?.display_name || api.user?.username || "";
  $("docgenApprovalDept").value = profile.dept || "";
  $("docgenApprovalTitle").value = profile.title || "";
  const roleSel = $("docgenApprovalRole");
  if (roleSel) {
    const defaultRole = api.user?.roles && api.user.roles.length > 0 ? api.user.roles[0] : "qa_manager";
    roleSel.value = defaultRole;
  }
  $("docgenApprovalNote").value = "";
  $("docgenApprovalDecision").textContent = decision === "approve" ? "批准" : "驳回";
  $("docgenApprovalStatus").textContent = "";
  dlg.showModal();
}

function submitDocgenApprovalDialog() {
  if (!_docgenApprovalTarget) return;
  const name = $("docgenApprovalName").value.trim();
  if (!name) {
    $("docgenApprovalStatus").textContent = "请填写审批人姓名。";
    return;
  }
  const role = $("docgenApprovalRole")?.value || "";
  const dept = $("docgenApprovalDept").value.trim();
  const title = $("docgenApprovalTitle").value.trim();
  const note = $("docgenApprovalNote").value.trim();
  const { instanceId, decision } = _docgenApprovalTarget;
  const inst = state.docgen.doc_instances.find((x) => x.doc_instance_id === instanceId);
  if (!inst) return;
  inst.approvals = Array.isArray(inst.approvals) ? inst.approvals : [];
  inst.approvals.unshift({
    decision,
    name,
    role,
    dept,
    title,
    note,
    at: nowIso()
  });
  inst.updated_at = nowIso();
  inst.status = decision === "approve" ? "approved" : "rejected";
  if (decision === "approve") {
    inst.locked = true;
    inst.locked_at = nowIso();
    inst.locked_by = name;
  }
  addAudit("docgen_instance_approved", { doc_instance_id: instanceId, decision, by: name });
  saveTenantState();
  renderDocgenInstances();
  $("docgenApprovalDialog").close();
  _docgenApprovalTarget = null;
}

function renderDocgenInstances() {
  const wrap = $("docgenInstanceList");
  if (!wrap) return;
  ensureDocgenState();
  wrap.innerHTML = "";
  if (state.docgen.doc_instances.length === 0) {
    wrap.innerHTML = "<div class=\"empty\">暂无版本记录。点击“保存草稿”生成版本。</div>";
    return;
  }
  for (const inst of state.docgen.doc_instances) {
    const card = document.createElement("div");
    card.className = "card";
    const approvals = Array.isArray(inst.approvals) ? inst.approvals : [];
    const lastApproval = approvals[0] || null;
    const requiredRoles = Array.isArray(state.docgen?.prefs?.approval_roles) ? state.docgen.prefs.approval_roles : [];
    const approvedRoles = new Set(approvals.map((a) => a.role).filter(Boolean));
    const roleCoverage =
      requiredRoles.length > 0
        ? `${approvedRoles.size}/${requiredRoles.length}`
        : approvedRoles.size > 0
        ? `${approvedRoles.size}`
        : "0";
    const locked = docgenIsLocked(inst);
    const statusPill =
      inst.status === "approved" ? "ok" : inst.status === "rejected" ? "bad" : inst.status === "in_review" ? "warn" : "";
    let quality = inst.quality;
    if (!quality) {
      const tplLike = {
        fields: (inst.fields || []).map((f) => ({ label: f.label, required: !!f.required })),
        sections: (inst.sections || []).map((s) => ({ title: s.title, required: !!s.required }))
      };
      quality = docgenValidatePayload({ fields: inst.fields || [], sections: inst.sections || [] }, tplLike);
    }
    const qualityMsg = quality.ok === false ? `必填缺失：字段${quality.missing_fields?.length || 0} / 章节${quality.missing_sections?.length || 0}` : "必填校验：通过";
    let qualityScore = inst.quality_score;
    let qualityGrade = inst.quality_grade;
    if (qualityScore == null || qualityGrade == null) {
      const tplRef = inst.template_id ? state.templates.find((t) => t.template_id === inst.template_id) : currentTemplate();
      const payload = {
        doc_title: inst.title,
        version: inst.version,
        product: inst.product || {},
        fields: inst.fields || [],
        sections: inst.sections || []
      };
      const q = docgenQualityScore(payload, tplRef);
      qualityScore = q.score;
      qualityGrade = q.grade;
    }
    const lockMsg = locked ? "已锁定" : "未锁定";
    const lockDetail = inst.locked_at ? `（${new Date(inst.locked_at).toLocaleString()}）` : "";
    const lockBy = inst.locked_by ? `，by ${inst.locked_by}` : "";
    const disableMutate = locked ? "disabled" : "";
    card.innerHTML = `
      <div class="cardTop">
        <div class="cardTitle">${inst.title || "文档"} · v${inst.version || "?"}</div>
        <div class="pill ${statusPill}">${inst.status || "draft"}</div>
      </div>
      <div class="cardBody">
        <div>doc_type=${inst.doc_type_id || "n/a"} · template=${inst.template_id || "n/a"}</div>
        <div>更新时间：${inst.updated_at ? new Date(inst.updated_at).toLocaleString() : ""}</div>
        <div>审批记录：${approvals.length}</div>
        <div>最近审批：${lastApproval ? `${lastApproval.decision} · ${lastApproval.name || "n/a"} · ${lastApproval.at || ""}` : "无"}</div>
        <div>审批角色覆盖：${roleCoverage}</div>
        <div>生成方式：${inst.generation_meta?.mode || inst.meta?.llm_mode || "n/a"}${inst.generation_meta?.model ? ` · ${inst.generation_meta.model}` : ""}</div>
        <div>质量评分：${qualityScore} (${qualityGrade})</div>
        <div>${qualityMsg}</div>
        <div>锁定状态：${lockMsg}${lockDetail}${lockBy}</div>
      </div>
      <div class="evRow">
        <button class="btn ghost" data-docgen-action="preview" data-docgen-id="${inst.doc_instance_id}">查看</button>
        <button class="btn" data-docgen-action="submit" data-docgen-id="${inst.doc_instance_id}" ${disableMutate}>提交审批</button>
        <button class="btn" data-docgen-action="approve" data-docgen-id="${inst.doc_instance_id}" ${disableMutate}>批准</button>
        <button class="btn ghost" data-docgen-action="reject" data-docgen-id="${inst.doc_instance_id}" ${disableMutate}>驳回</button>
        <button class="btn" data-docgen-action="export" data-docgen-id="${inst.doc_instance_id}">导出</button>
        <button class="btn ghost" data-docgen-action="pack" data-docgen-id="${inst.doc_instance_id}">导出版本包</button>
        <button class="btn ghost" data-docgen-action="obsolete" data-docgen-id="${inst.doc_instance_id}" ${disableMutate}>作废</button>
        <button class="btn ghost" data-docgen-action="clone" data-docgen-id="${inst.doc_instance_id}">复制为新版本</button>
      </div>
    `;
    wrap.appendChild(card);
  }
  wrap.querySelectorAll("[data-docgen-action]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      if (isReadOnlyRole()) {
        const action = e.currentTarget.getAttribute("data-docgen-action");
        if (action !== "preview" && action !== "export") {
          alert("当前角色为审计只读（auditor），不允许执行该操作。");
          return;
        }
      }
      const action = e.currentTarget.getAttribute("data-docgen-action");
      const id = e.currentTarget.getAttribute("data-docgen-id");
      const inst = state.docgen.doc_instances.find((x) => x.doc_instance_id === id);
      if (!inst) return;
      if (action === "preview") {
        const pre = $("docgenPreview");
        if (pre) pre.textContent = inst.content_md || "";
        return;
      }
      if (action === "submit") {
        updateDocgenInstanceStatus(id, "in_review");
        return;
      }
      if (action === "approve") {
        openDocgenApprovalDialog(id, "approve");
        return;
      }
      if (action === "reject") {
        openDocgenApprovalDialog(id, "reject");
        return;
      }
      if (action === "obsolete") {
        if (!confirm("确认作废该版本？")) return;
        updateDocgenInstanceStatus(id, "obsolete");
        return;
      }
      if (action === "export") {
        const fmt = String($("docgenRenderFormat")?.value || "docx");
        const payload = {
          format: fmt,
          doc_title: inst.title,
          doc_type: { id: inst.doc_type_id, name: inst.doc_type_id },
          version: inst.version,
          generated_at: nowIso(),
          product: inst.product || {},
          fields: inst.fields || [],
          sections: inst.sections || []
        };
        if (fmt === "md") {
          downloadText(`${inst.title || "docgen"}_${Date.now()}.md`, inst.content_md || "", "text/markdown");
          return;
        }
        if (!api.enabled) {
          alert("生成 docx/pdf 需要在服务器模式下运行。");
          return;
        }
        try {
          const res = await apiFetchBlob("/api/docgen/render", { method: "POST", body: JSON.stringify(payload) });
          const blob = await res.blob();
          const cd = res.headers.get("content-disposition") || "";
          const name = filenameFromDisposition(cd) || `${inst.title || "docgen"}_${Date.now()}.${fmt}`;
          downloadBlob(name, blob);
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error(err);
          alert(`导出失败：${String(err?.body?.error || err?.status || err)}`);
        }
      }
      if (action === "pack") {
        exportDocgenPack(inst);
      }
      if (action === "clone") {
        if (docgenIsLocked(inst) || inst.status !== "draft") {
          docgenCloneInstance(inst);
        } else if (confirm("当前版本未锁定，确认复制为新版本？")) {
          docgenCloneInstance(inst);
        }
      }
    });
  });
}

function renderDocgenDiffSelectors() {
  const selA = $("docgenDiffA");
  const selB = $("docgenDiffB");
  if (!selA || !selB) return;
  const list = state.docgen.doc_instances || [];
  const makeOpt = (inst) => {
    const ts = inst.updated_at ? new Date(inst.updated_at).toLocaleString() : "";
    return `${inst.title || "文档"} · v${inst.version || "?"} · ${inst.status || "draft"} · ${ts}`;
  };
  selA.innerHTML = "";
  selB.innerHTML = "";
  for (const inst of list) {
    const optA = document.createElement("option");
    optA.value = inst.doc_instance_id;
    optA.textContent = makeOpt(inst);
    selA.appendChild(optA);
    const optB = document.createElement("option");
    optB.value = inst.doc_instance_id;
    optB.textContent = makeOpt(inst);
    selB.appendChild(optB);
  }
  if (list.length >= 1) selA.value = list[0].doc_instance_id;
  if (list.length >= 2) selB.value = list[1].doc_instance_id;
  if (list.length === 1) selB.value = list[0].doc_instance_id;
}

function diffNormalize(val) {
  return String(val || "").trim().replace(/\s+/g, " ");
}

function docgenComputeDiff(a, b) {
  if (!a || !b) return { ok: false, reason: "missing_instance" };
  const fieldA = new Map((a.fields || []).map((f) => [f.label || f.key, diffNormalize(f.value)]));
  const fieldB = new Map((b.fields || []).map((f) => [f.label || f.key, diffNormalize(f.value)]));
  const secA = new Map((a.sections || []).map((s) => [s.title, diffNormalize(s.content)]));
  const secB = new Map((b.sections || []).map((s) => [s.title, diffNormalize(s.content)]));
  const prodA = a.product || {};
  const prodB = b.product || {};

  const fieldKeys = Array.from(new Set([...fieldA.keys(), ...fieldB.keys()])).filter(Boolean);
  const secKeys = Array.from(new Set([...secA.keys(), ...secB.keys()])).filter(Boolean);
  const prodKeys = Array.from(new Set([...Object.keys(prodA), ...Object.keys(prodB)])).filter(Boolean);

  const fieldDiff = [];
  for (const k of fieldKeys) {
    const va = fieldA.get(k) || "";
    const vb = fieldB.get(k) || "";
    if (va !== vb) fieldDiff.push({ key: k, a: va, b: vb });
  }
  const secDiff = [];
  for (const k of secKeys) {
    const va = secA.get(k) || "";
    const vb = secB.get(k) || "";
    if (va !== vb) secDiff.push({ key: k, a: va, b: vb });
  }
  const prodDiff = [];
  for (const k of prodKeys) {
    const va = diffNormalize(prodA[k]);
    const vb = diffNormalize(prodB[k]);
    if (va !== vb) prodDiff.push({ key: k, a: va, b: vb });
  }

  return {
    ok: true,
    meta: {
      a: { title: a.title, version: a.version, status: a.status, updated_at: a.updated_at },
      b: { title: b.title, version: b.version, status: b.status, updated_at: b.updated_at }
    },
    fieldDiff,
    secDiff,
    prodDiff
  };
}

function renderDocgenDiffResult(result) {
  const pre = $("docgenDiffText");
  if (!pre) return;
  if (!result?.ok) {
    pre.textContent = "对比失败：未选择版本或版本缺失。";
    return;
  }
  const lines = [];
  lines.push(`A: ${result.meta.a.title} · v${result.meta.a.version || "?"} · ${result.meta.a.status || "draft"} · ${result.meta.a.updated_at || ""}`);
  lines.push(`B: ${result.meta.b.title} · v${result.meta.b.version || "?"} · ${result.meta.b.status || "draft"} · ${result.meta.b.updated_at || ""}`);
  lines.push("");
  lines.push(`产品信息差异：${result.prodDiff.length}`);
  for (const d of result.prodDiff.slice(0, 12)) {
    lines.push(`- ${d.key}: "${d.a || "-"}" -> "${d.b || "-"}"`);
  }
  lines.push("");
  lines.push(`字段差异：${result.fieldDiff.length}`);
  for (const d of result.fieldDiff.slice(0, 12)) {
    lines.push(`- ${d.key}: "${d.a || "-"}" -> "${d.b || "-"}"`);
  }
  lines.push("");
  lines.push(`章节差异：${result.secDiff.length}`);
  for (const d of result.secDiff.slice(0, 12)) {
    lines.push(`- ${d.key}: "${d.a ? d.a.slice(0, 40) : "-"}" -> "${d.b ? d.b.slice(0, 40) : "-"}"`);
  }
  pre.textContent = lines.join("\n");
}

function runDocgenDiff() {
  const aId = $("docgenDiffA")?.value || "";
  const bId = $("docgenDiffB")?.value || "";
  const a = state.docgen.doc_instances.find((x) => x.doc_instance_id === aId);
  const b = state.docgen.doc_instances.find((x) => x.doc_instance_id === bId);
  const diff = docgenComputeDiff(a, b);
  renderDocgenDiffResult(diff);
}

async function exportDocgenPack(inst) {
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const template = inst?.template_id ? state.templates.find((t) => t.template_id === inst.template_id) : null;
  const pack = {
    schema_version: "v1",
    exported_at: nowIso(),
    tenant: state.selectedTenant ? { tenant_id: tid, name: state.selectedTenant.name } : null,
    doc_instance: inst,
    template: template || null,
    doc_type: currentDocType(),
    product: inst.product || {},
    approvals: inst.approvals || [],
    audit_chain_last_hash: state.audit_chain_last || null
  };
  const txt = JSON.stringify(pack, null, 2);
  const integrity = await sha256HexOrNull(txt);
  const wrapped = JSON.stringify({ version: "v1", integrity_sha256: integrity, pack }, null, 2);
  downloadText(`docgen-pack_${tid}_${inst.doc_instance_id}_${Date.now()}.json`, wrapped, "application/json");
  addAudit("docgen_pack_exported", { tenant_id: tid, doc_instance_id: inst.doc_instance_id, integrity: integrity ? shortHash(integrity) : null });
}

async function verifyImportedDocgenPack(rawText) {
  const parsed = JSON.parse(rawText);
  const wrapper = parsed && typeof parsed === "object" && ("pack" in parsed || "doc_instance" in parsed);
  const expected = wrapper ? parsed.integrity_sha256 : null;
  const pack = wrapper ? parsed.pack : parsed;

  let computed = null;
  let integrityOk = null;
  if (expected && globalThis.crypto?.subtle) {
    computed = await sha256Hex(JSON.stringify(pack, null, 2));
    integrityOk = computed === expected;
  }

  if (!pack || typeof pack !== "object" || !pack.doc_instance) {
    return { ok: false, reason: "missing_doc_instance" };
  }

  return {
    ok: integrityOk !== false,
    pack,
    expected_sha256: expected,
    computed_sha256: computed,
    integrity_ok: integrityOk
  };
}

function ensureDocgenTypeFromPack(pack) {
  if (!pack?.doc_type) return;
  ensureDocgenState();
  const id = pack.doc_type.doc_type_id || pack.doc_type.id;
  if (!id) return;
  const exists = state.docgen.doc_types.some((d) => d.doc_type_id === id);
  if (exists) return;
  state.docgen.doc_types.push({
    doc_type_id: id,
    name: pack.doc_type.name || id,
    description: pack.doc_type.description || "",
    frameworks: pack.doc_type.frameworks || [],
    created_at: nowIso(),
    updated_at: nowIso(),
    template_id: pack.template?.template_id || null
  });
}

function ensureTemplateFromPack(pack) {
  const tpl = pack?.template;
  if (!tpl || !tpl.template_id) return null;
  const exists = state.templates.find((t) => t && t.template_id === tpl.template_id);
  if (!exists) {
    state.templates.unshift(tpl);
    return tpl;
  }
  return exists;
}

function normalizeImportedInstance(inst) {
  const existing = new Set(state.docgen.doc_instances.map((x) => x.doc_instance_id));
  let id = inst.doc_instance_id || `DOCGEN-${Date.now().toString(16)}`;
  if (existing.has(id)) id = `${id}-IMP-${Math.random().toString(16).slice(2, 6)}`.toUpperCase();
  return { ...inst, doc_instance_id: id, imported_at: nowIso() };
}

async function importDocgenPackFromFile(file) {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许导入版本包。");
    return;
  }
  if (!file) return;
  const raw = await file.text();
  let verification = null;
  try {
    verification = await verifyImportedDocgenPack(raw);
  } catch (err) {
    alert(`导入失败：${String(err?.message || err)}`);
    return;
  }
  if (!verification.ok) {
    alert("导入失败：完整性校验不通过。");
    return;
  }

  const pack = verification.pack;
  ensureDocgenState();
  const tpl = ensureTemplateFromPack(pack);
  ensureDocgenTypeFromPack(pack);

  const inst = normalizeImportedInstance(pack.doc_instance);
  if (tpl && !inst.template_id) inst.template_id = tpl.template_id;
  if (!inst.doc_type_id && pack.doc_type) inst.doc_type_id = pack.doc_type.doc_type_id || pack.doc_type.id;

  state.docgen.doc_instances.unshift(inst);
  state.docgen.prefs.selected_doc_instance_id = inst.doc_instance_id;

  addAudit("docgen_pack_imported", {
    doc_instance_id: inst.doc_instance_id,
    integrity_ok: verification.integrity_ok,
    expected: verification.expected_sha256 ? shortHash(verification.expected_sha256) : null
  });
  saveTenantState();
  renderDocgen();
  alert("版本包已导入。");
}

function exportDocgenDiff(format) {
  const aId = $("docgenDiffA")?.value || "";
  const bId = $("docgenDiffB")?.value || "";
  const a = state.docgen.doc_instances.find((x) => x.doc_instance_id === aId);
  const b = state.docgen.doc_instances.find((x) => x.doc_instance_id === bId);
  const diff = docgenComputeDiff(a, b);
  if (!diff.ok) {
    alert("导出失败：未选择版本或版本缺失。");
    return;
  }
  if (format === "json") {
    const txt = JSON.stringify({ version: "v1", generated_at: nowIso(), diff }, null, 2);
    downloadText(`docgen-diff_${aId}_${bId}_${Date.now()}.json`, txt, "application/json");
    return;
  }
  const lines = [];
  lines.push(`# DocGen Diff`);
  lines.push("");
  lines.push(`A: ${diff.meta.a.title} · v${diff.meta.a.version || "?"} · ${diff.meta.a.status || "draft"}`);
  lines.push(`B: ${diff.meta.b.title} · v${diff.meta.b.version || "?"} · ${diff.meta.b.status || "draft"}`);
  lines.push("");
  lines.push(`## 产品信息差异（${diff.prodDiff.length}）`);
  for (const d of diff.prodDiff) lines.push(`- ${d.key}: ${d.a || "-"} -> ${d.b || "-"}`);
  lines.push("");
  lines.push(`## 字段差异（${diff.fieldDiff.length}）`);
  for (const d of diff.fieldDiff) lines.push(`- ${d.key}: ${d.a || "-"} -> ${d.b || "-"}`);
  lines.push("");
  lines.push(`## 章节差异（${diff.secDiff.length}）`);
  for (const d of diff.secDiff) lines.push(`- ${d.key}`);
  downloadText(`docgen-diff_${aId}_${bId}_${Date.now()}.md`, lines.join("\n"), "text/markdown");
}

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\"") {
      if (inQuotes && line[i + 1] === "\"") {
        cur += "\"";
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function parseCsv(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return [];
  const headers = parseCsvLine(lines[0]).map((h) => String(h || "").trim());
  const rows = [];
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = cols[idx] != null ? String(cols[idx] || "").trim() : "";
    });
    rows.push(row);
  }
  return rows;
}

function docgenBatchHeaderKey(header) {
  const key = normalizeLooseKey(header).replace(/_/g, "");
  if (includesAny(key, ["productname", "产品名称", "品名", "产品"])) return "product_name";
  if (includesAny(key, ["model", "型号", "规格", "型号规格"])) return "model";
  if (includesAny(key, ["classification", "分类", "管理类别"])) return "classification";
  if (includesAny(key, ["intendeduse", "适用范围", "预期用途", "用途", "适应症"])) return "intended_use";
  if (includesAny(key, ["manufacturer", "生产商", "注册人", "企业名称"])) return "manufacturer";
  if (includesAny(key, ["devicefamily", "产品族", "系列"])) return "device_family";
  if (includesAny(key, ["riskclass", "风险等级", "风险类别"])) return "risk_class";
  if (includesAny(key, ["regulatorypath", "法规路径", "注册路径"])) return "regulatory_path";
  if (includesAny(key, ["title", "doc_title", "文档标题"])) return "doc_title";
  if (includesAny(key, ["version", "版本"])) return "version";
  return null;
}

function normalizeDocgenBatchRow(row) {
  const product = row && typeof row.product === "object" && !Array.isArray(row.product) ? { ...row.product } : {};
  let doc_title = "";
  let version = "";
  for (const [rawKey, rawVal] of Object.entries(row || {})) {
    if (rawKey === "product" && typeof rawVal === "object") continue;
    const val = String(rawVal || "").trim();
    if (!val) continue;
    const mapped = docgenBatchHeaderKey(rawKey);
    if (mapped === "doc_title") {
      doc_title = val;
    } else if (mapped === "version") {
      version = val;
    } else if (mapped) {
      product[mapped] = val;
    } else {
      product[rawKey] = val;
    }
  }
  return { product, doc_title, version };
}

async function docgenBatchImportFile(file) {
  if (isReadOnlyRole()) {
    alert("当前角色为审计只读（auditor），不允许批量生成。");
    return;
  }
  const tpl = currentTemplate();
  const dt = currentDocType();
  if (!tpl || !dt) {
    alert("请先选择模板与文档类型。");
    return;
  }
  const ext = docgenFileExt(file?.name || "");
  let rows = [];
  try {
    const text = await file.text();
    if (ext === ".json") {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) rows = parsed;
      else if (Array.isArray(parsed?.items)) rows = parsed.items;
    } else if (ext === ".csv") {
      rows = parseCsv(text);
    } else {
      alert("仅支持 .json 或 .csv 产品清单。");
      return;
    }
  } catch (err) {
    alert(`解析失败：${String(err?.message || err)}`);
    return;
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    alert("未解析到任何产品记录。");
    return;
  }

  const normalized = rows.map(normalizeDocgenBatchRow).filter((r) => Object.keys(r.product || {}).length > 0 || r.doc_title);
  if (normalized.length === 0) {
    alert("产品清单为空或字段未识别。");
    return;
  }
  const missingName = normalized.filter((r) => !r.product.product_name && !r.product["产品名称"]).length;
  if (normalized.length > 60) {
    const ok = confirm(`本次将生成 ${normalized.length} 个草稿版本，可能耗时较长。是否继续？`);
    if (!ok) return;
  }
  const pre = $("docgenBatchStatus");
  if (pre) {
    const previewLines = [];
    previewLines.push(`批量预览：记录 ${normalized.length} 条，缺少产品名称 ${missingName} 条。`);
    const samples = normalized.slice(0, 3).map((r) => r.doc_title || r.product.product_name || r.product["产品名称"] || "未命名");
    previewLines.push(`示例：${samples.join("、")}`);
    pre.textContent = previewLines.join("\n");
  }
  docgenBatchCreateInstances(normalized, { source_file: file.name || "batch" });
}

function docgenBatchCreateInstances(rows, meta = {}) {
  const tpl = currentTemplate();
  const dt = currentDocType();
  if (!tpl || !dt) return;
  const basePayload = buildDocgenPayload();
  if (!basePayload) return;
  const mode = state.docgen?.prefs?.batch_mode || $("docgenBatchMode")?.value || "draft";
  const refText = state.docgen?.reference_text || "";

  let created = 0;
  let failed = 0;
  let skipped = 0;
  const sampleTitles = [];
  const existingKeys = new Set(
    (state.docgen?.doc_instances || []).map((inst) => `${inst.title || ""}::${inst.version || ""}`)
  );
  for (const row of rows) {
    try {
      const payload = deepClone(basePayload);
      payload.product = { ...(basePayload.product || {}), ...(row.product || {}) };
      payload.doc_title =
        row.doc_title ||
        `${dt?.name || basePayload.doc_type?.name || "质量文档"}（${payload.product.product_name || payload.product["产品名称"] || "产品"}）`;
      payload.version = row.version || basePayload.version || "DRAFT.1";
      const key = `${payload.doc_title}::${payload.version}`;
      if (existingKeys.has(key)) {
        skipped++;
        continue;
      }
      if (mode === "mock") {
        const generated = docgenGenerateMock(tpl, payload, refText);
        payload.sections = generated.sections || payload.sections;
        payload.fields = generated.fields || payload.fields;
      }
      const inst = buildDocgenInstanceFromPayload(payload, tpl, dt, { status: "draft" });
      inst.batch_meta = { row_index: created + failed + 1, source_file: meta.source_file || null };
      state.docgen.doc_instances.unshift(inst);
      existingKeys.add(key);
      created++;
      if (sampleTitles.length < 3) sampleTitles.push(inst.title);
    } catch {
      failed++;
    }
  }
  saveTenantState();
  renderDocgenInstances();
  renderDocgenDiffSelectors();

  const pre = $("docgenBatchStatus");
  if (pre) {
    const lines = [];
    lines.push(`批量生成完成：成功 ${created}，失败 ${failed}，跳过重复 ${skipped}。`);
    lines.push(`模式：${mode === "mock" ? "生成草稿（mock）" : "仅创建草稿"}`);
    if (sampleTitles.length > 0) lines.push(`示例：${sampleTitles.join("、")}`);
    pre.textContent = lines.join("\n");
  }
  addAudit("docgen_batch_created", { created, failed, skipped, mode, source_file: meta.source_file || null });
}

function docgenBatchSampleCsv() {
  const headers = ["产品名称", "型号", "分类", "预期用途", "生产商", "风险等级", "法规路径", "文档标题", "版本"];
  const rows = [
    ["植入式泵", "IP-100", "III类", "用于药物输注", "示例医疗器械有限公司", "高", "注册证路径", "质量手册（植入式泵）", "DRAFT.1"],
    ["输液监护仪", "IM-200", "II类", "用于监测输液", "示例医疗器械有限公司", "中", "510(k)", "风险管理计划（输液监护仪）", "DRAFT.1"]
  ];
  const lines = [];
  lines.push(headers.map(csvEscape).join(","));
  for (const row of rows) lines.push(row.map(csvEscape).join(","));
  downloadText(`docgen_batch_sample_${Date.now()}.csv`, lines.join("\n"), "text/csv");
}

function collectDocgenTypeFromForm() {
  const id = String($("docgenTypeId")?.value || "").trim();
  const name = String($("docgenTypeName")?.value || "").trim();
  const desc = String($("docgenTypeDesc")?.value || "").trim();
  const frameworks = [];
  if ($("docgenFwNmpa")?.checked) frameworks.push("nmpa_demo");
  if ($("docgenFwFda")?.checked) frameworks.push("fda_demo");
  if ($("docgenFwCe")?.checked) frameworks.push("eu_mdr_demo");
  if ($("docgenFwIso")?.checked) frameworks.push("iso13485_demo");
  const tplId = $("docgenTypeTemplate")?.value || null;
  return { doc_type_id: id, name, description: desc, frameworks, template_id: tplId };
}

function saveDocgenTypeFromForm() {
  ensureDocgenState();
  const payload = collectDocgenTypeFromForm();
  if (!payload.doc_type_id || !payload.name) {
    alert("请填写文档类型 ID 与名称。");
    return;
  }
  const idx = state.docgen.doc_types.findIndex((d) => d.doc_type_id === payload.doc_type_id);
  const next = { ...payload, updated_at: nowIso(), created_at: idx >= 0 ? state.docgen.doc_types[idx].created_at : nowIso() };
  if (idx >= 0) state.docgen.doc_types[idx] = next;
  else state.docgen.doc_types.push(next);
  state.docgen.prefs.selected_doc_type_id = payload.doc_type_id;
  if (payload.template_id) setCurrentTemplate(payload.template_id);
  addAudit("docgen_type_saved", { doc_type_id: payload.doc_type_id });
  saveTenantState();
  renderDocgen();
}

function newDocgenTypeFromForm() {
  ensureDocgenState();
  const payload = collectDocgenTypeFromForm();
  if (!payload.doc_type_id) {
    alert("请填写文档类型 ID。");
    return;
  }
  if (state.docgen.doc_types.some((d) => d.doc_type_id === payload.doc_type_id)) {
    alert("该文档类型 ID 已存在。请使用“保存”。");
    return;
  }
  payload.name = payload.name || payload.doc_type_id;
  payload.updated_at = nowIso();
  payload.created_at = nowIso();
  state.docgen.doc_types.push(payload);
  state.docgen.prefs.selected_doc_type_id = payload.doc_type_id;
  addAudit("docgen_type_created", { doc_type_id: payload.doc_type_id });
  saveTenantState();
  renderDocgen();
}

function deleteDocgenTypeCurrent() {
  ensureDocgenState();
  const dt = currentDocType();
  if (!dt) return;
  if (!confirm(`确认删除文档类型：${dt.name || dt.doc_type_id}？`)) return;
  state.docgen.doc_types = state.docgen.doc_types.filter((d) => d.doc_type_id !== dt.doc_type_id);
  state.docgen.prefs.selected_doc_type_id = state.docgen.doc_types[0]?.doc_type_id || null;
  addAudit("docgen_type_deleted", { doc_type_id: dt.doc_type_id });
  saveTenantState();
  renderDocgen();
}

function docgenExtractTemplateFromDoc() {
  if (isReadOnlyRole()) return;
  const id = $("docgenExtractDocSelect")?.value || "";
  const doc = evidenceDocs().find((d) => d.doc_id === id);
  if (!doc) {
    alert("请选择一个证据文档。");
    return;
  }
  const dt = currentDocType();
  const tpl = buildTemplateFromText(doc.excerpt || "", {
    kind: "extracted",
    doc_id: doc.doc_id,
    name: `模板（${doc.doc_id}）`,
    doc_type_id: dt?.doc_type_id || null
  });
  tpl.doc_type_id = dt?.doc_type_id || null;
  addAudit("docgen_template_extracted_from_doc", { doc_id: doc.doc_id, template_id: tpl.template_id });
  openTemplateEditor(tpl);
}

function docgenFileExt(name) {
  const lower = String(name || "").toLowerCase();
  const idx = lower.lastIndexOf(".");
  if (idx < 0) return "";
  return lower.slice(idx);
}

async function docgenReadFileText(file, opts = {}) {
  if (!file) throw new Error("missing_file");
  const name = String(file.name || "file");
  const ext = docgenFileExt(name);
  const needsServer = ext === ".docx" || ext === ".pdf";
  if (needsServer) {
    if (!api.enabled) throw new Error("server_required");
    if (opts.confirm !== false) {
      const purpose = opts.purpose ? `用于${opts.purpose}，` : "";
      const ok = confirm(`解析 ${ext.slice(1)} 需要上传到服务器进行解析（不保存）。${purpose}是否继续？`);
      if (!ok) throw new Error("user_cancel");
    }
    const form = new FormData();
    form.append("file", file, name);
    const res = await apiFetchForm("/api/docgen/parse-file", form);
    return {
      text: String(res?.text || ""),
      parsed: true,
      ext,
      truncated: !!res?.truncated,
      source: res?.source || { name, ext }
    };
  }
  const text = await file.text();
  return { text: String(text || ""), parsed: false, ext, truncated: false, source: { name, ext } };
}

function docgenFileErrorMessage(err) {
  const code = err?.body?.error || err?.message || err;
  if (code === "user_cancel") return null;
  if (code === "server_required") return "解析 docx/pdf 需要服务器模式（LAN）。请先启动 server。";
  if (code === "unsupported_format") return "文件格式不支持。支持 txt/md/json/docx/pdf。";
  if (code === "missing_file") return "未选择文件。";
  return `读取失败：${String(code)}`;
}

async function docgenUploadDocxTemplate(file) {
  if (isReadOnlyRole()) return;
  if (!file) return;
  if (!api.enabled) {
    alert("上传 docx 模板需要服务器模式（LAN）。");
    return;
  }
  const tid = state.selectedTenant?.tenant_id || "";
  if (!tid) {
    alert("请先选择租户。");
    return;
  }
  const ext = docgenFileExt(file.name);
  if (ext !== ".docx") {
    alert("仅支持 .docx 模板文件。");
    return;
  }
  try {
    const form = new FormData();
    form.append("file", file, file.name);
    const res = await apiFetchForm(`/api/docgen/docx-template/${encodeURIComponent(tid)}`, form);
    const meta = res?.template;
    if (!meta || !meta.template_id) throw new Error("bad_response");
    upsertDocgenDocxTemplate(meta);
    addAudit("docgen_docx_template_uploaded", { template_id: meta.template_id, file: meta.name || file.name });
    renderDocgenDocxTemplates();
    alert("模板已上传。");
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    const detail = err?.body?.detail ? `${err.body.error}: ${err.body.detail}` : err?.body?.error || err?.status || err;
    alert(`上传失败：${String(detail)}`);
  }
}

async function docgenDownloadDocxTemplate() {
  const id = docgenSelectedDocxTemplateId();
  if (!id) return;
  if (!api.enabled) {
    alert("下载模板需要服务器模式（LAN）。");
    return;
  }
  const tid = state.selectedTenant?.tenant_id || "";
  if (!tid) {
    alert("请先选择租户。");
    return;
  }
  try {
    const res = await apiFetchBlob(`/api/docgen/docx-template/${encodeURIComponent(tid)}/${encodeURIComponent(id)}`, { method: "GET" });
    const blob = await res.blob();
    const cd = res.headers.get("content-disposition") || "";
    const name = filenameFromDisposition(cd) || `docgen_template_${id}.docx`;
    downloadBlob(name, blob);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    alert(`下载失败：${String(err?.body?.error || err?.status || err)}`);
  }
}

async function docgenDeleteDocxTemplate() {
  if (isReadOnlyRole()) return;
  const id = docgenSelectedDocxTemplateId();
  if (!id) return;
  if (!api.enabled) {
    alert("删除模板需要服务器模式（LAN）。");
    return;
  }
  const tid = state.selectedTenant?.tenant_id || "";
  if (!tid) {
    alert("请先选择租户。");
    return;
  }
  const ok = confirm("确定删除当前模板？删除后不可恢复。");
  if (!ok) return;
  try {
    await apiFetchJson(`/api/docgen/docx-template/${encodeURIComponent(tid)}/delete`, {
      method: "POST",
      body: JSON.stringify({ template_id: id })
    });
    removeDocgenDocxTemplate(id);
    addAudit("docgen_docx_template_deleted", { template_id: id });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    alert(`删除失败：${String(err?.body?.error || err?.status || err)}`);
  }
}

async function docgenExtractTemplateFromFile(file) {
  if (isReadOnlyRole()) return;
  if (!file) return;
  try {
    const res = await docgenReadFileText(file, { purpose: "模板提取" });
    const dt = currentDocType();
    const tpl = buildTemplateFromText(res.text || "", {
      kind: "extracted",
      file_name: res?.source?.name || file.name,
      name: `模板（${res?.source?.name || file.name}）`
    });
    tpl.doc_type_id = dt?.doc_type_id || null;
    addAudit("docgen_template_extracted_from_file", {
      file: res?.source?.name || file.name,
      template_id: tpl.template_id,
      parsed: res?.parsed,
      ext: res?.ext,
      chars: (res?.text || "").length,
      truncated: res?.truncated
    });
    openTemplateEditor(tpl);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    const msg = docgenFileErrorMessage(err);
    if (msg) alert(`提取失败：${msg}`);
  }
}

function docgenCompareWithDoc() {
  const tpl = currentTemplate();
  if (!tpl) {
    alert("当前没有模板。请先新建或提取一个模板。");
    return;
  }
  const id = $("docgenExtractDocSelect")?.value || "";
  const doc = evidenceDocs().find((d) => d.doc_id === id);
  if (!doc) {
    alert("请选择一个证据文档。");
    return;
  }
  const result = compareTemplateAgainstText(tpl, doc.excerpt || "", { kind: "evidence_doc", doc_id: doc.doc_id, title: doc.title });
  addAudit("docgen_template_compared", { template_id: tpl.template_id, doc_id: doc.doc_id, summary: result?.summary || null });
  openTemplateCompareDialog(result);
}

async function docgenCompareWithFile(file) {
  const tpl = currentTemplate();
  if (!tpl) {
    alert("当前没有模板。请先新建或提取一个模板。");
    return;
  }
  if (!file) return;
  try {
    const res = await docgenReadFileText(file, { purpose: "模板对比" });
    const result = compareTemplateAgainstText(tpl, res.text || "", {
      kind: "file",
      file: res?.source?.name || file.name,
      parsed: res?.parsed,
      ext: res?.ext
    });
    addAudit("docgen_template_compared_file", {
      template_id: tpl.template_id,
      file: res?.source?.name || file.name,
      parsed: res?.parsed,
      ext: res?.ext,
      summary: result?.summary || null
    });
    openTemplateCompareDialog(result);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    const msg = docgenFileErrorMessage(err);
    if (msg) alert(`对比失败：${msg}`);
  }
}

const DOCGEN_SECTION_SYNONYMS = {
  目的: ["目标", "宗旨"],
  范围: ["适用范围", "适用性"],
  职责: ["责任", "职责分工"],
  术语: ["定义", "缩略语"],
  风险: ["风险管理", "危害"],
  验证: ["验证与确认", "确认", "试验"],
  文件控制: ["文控", "文件管理"],
  记录: ["记录保存", "记录要求"]
};

function docgenSectionTitleVariants(title) {
  const base = String(title || "").trim();
  if (!base) return [];
  const variants = [base];
  for (const [key, list] of Object.entries(DOCGEN_SECTION_SYNONYMS)) {
    if (includesAny(base, [key])) variants.push(...list);
  }
  return Array.from(new Set(variants.filter(Boolean)));
}

function docgenFindReferenceSectionContent(sections, title) {
  const targetKeys = docgenSectionTitleVariants(title).map((t) => normalizeLooseKey(t));
  for (const sec of sections || []) {
    const key = normalizeLooseKey(sec.title || "");
    if (!key) continue;
    if (targetKeys.some((t) => t === key || t.includes(key) || key.includes(t))) return sec.content || "";
  }
  for (const sec of sections || []) {
    if (looseIncludes(sec.title || "", title || "") || looseIncludes(title || "", sec.title || "")) return sec.content || "";
  }
  return "";
}

function docgenMapReferenceToTemplate() {
  const tpl = currentTemplate();
  if (!tpl) {
    alert("当前没有模板。");
    return;
  }
  const refText = String(state.docgen.reference_text || "");
  if (!refText) {
    alert("请先选择参考文档。");
    return;
  }
  const overwrite = $("docgenGenerateOverwrite")?.value === "yes";
  const sections = splitTextByHeadings(refText);

  const secValues = docgenSectionValuesForTemplate(tpl.template_id);
  let filledSections = 0;
  for (const s of tpl.sections || []) {
    const title = s.title || "";
    if (!title) continue;
    const content = docgenFindReferenceSectionContent(sections, title);
    if (!content) continue;
    const existing = secValues[s.section_id]?.content || "";
    if (existing && !overwrite) continue;
    secValues[s.section_id] = secValues[s.section_id] || {};
    secValues[s.section_id].content = content;
    secValues[s.section_id].updated_at = nowIso();
    filledSections++;
  }

  const labelMap = [
    { key: "product_name", labels: ["产品名称", "品名"] },
    { key: "model", labels: ["型号", "规格", "型号/规格"] },
    { key: "classification", labels: ["分类", "管理类别"] },
    { key: "intended_use", labels: ["预期用途", "适用范围", "适应症"] },
    { key: "manufacturer", labels: ["生产商", "注册人", "企业名称"] },
    { key: "device_family", labels: ["产品族", "系列"] },
    { key: "risk_class", labels: ["风险等级", "风险类别"] },
    { key: "regulatory_path", labels: ["法规路径", "注册路径"] }
  ];
  for (const item of labelMap) {
    if (state.docgen.product_meta[item.key]) continue;
    let val = "";
    for (const label of item.labels) {
      val = extractFieldValueFromText(refText, label);
      if (val) break;
    }
    if (val) {
      state.docgen.product_meta[item.key] = val;
      const map = docgenProductSources();
      map[item.key] = map[item.key] || {};
      map[item.key].source = "reference";
      map[item.key].sources = [];
      map[item.key].updated_at = nowIso();
    }
  }
  renderDocgenProductMeta();
  renderDocgenProductSourcesTable();

  const fieldValues = docgenFieldValuesForTemplate(tpl.template_id);
  let filledFields = 0;
  for (const f of tpl.fields || []) {
    if (!f) continue;
    const existing = fieldValues[f.field_id]?.value || "";
    if (existing && !overwrite) continue;
    let val = extractFieldValueFromText(refText, f.label || "");
    if (!val) {
      const mapped = labelMap.find((x) => x.labels.some((k) => String(f.label || "").includes(k)));
      if (mapped && state.docgen.product_meta[mapped.key]) val = state.docgen.product_meta[mapped.key];
    }
    if (!val) continue;
    fieldValues[f.field_id] = fieldValues[f.field_id] || {};
    fieldValues[f.field_id].value = val;
    fieldValues[f.field_id].source = "reference";
    fieldValues[f.field_id].updated_at = nowIso();
    filledFields++;
  }

  saveTenantState();
  renderDocgenFieldValues();
  renderDocgenSectionValues();
  renderDocgenEvidenceSummary();
  renderDocgenEvidenceMatrix();
  renderDocgenQuality();
  renderDocgenValidation(docgenValidatePayload(buildDocgenPayload(), tpl));
  addAudit("docgen_reference_mapped", { template_id: tpl.template_id, sections: filledSections, fields: filledFields });
  alert(`已映射：章节 ${filledSections}，字段 ${filledFields}。`);
}

function setDocgenReferenceText(text, source) {
  ensureDocgenState();
  state.docgen.reference_text = String(text || "");
  state.docgen.reference_source = source || null;
  state.docgen.reference_local_only = false;
  saveTenantState();
  renderDocgenReference();
}

function renderDocgenReference() {
  const status = $("docgenRefStatus");
  const pre = $("docgenRefPreview");
  if (!status || !pre) return;
  const text = String(state.docgen.reference_text || "");
  const src = state.docgen.reference_source;
  if (!text) {
    status.textContent = "未设置参考文档。可从证据或本地文件导入。";
    pre.textContent = "";
    return;
  }
  const label =
    src?.kind === "evidence_doc"
      ? `来源：证据文档 ${src.doc_id || ""}`
      : src?.kind === "file"
        ? `来源：本地文件 ${src.file || ""}`
        : "来源：自定义";
  const localOnly = state.docgen.reference_local_only ? " · 仅本机" : "";
  status.textContent = `${label} · 字符数=${text.length}${localOnly}`;
  pre.textContent = text.slice(0, 1600) + (text.length > 1600 ? "\n…(已截断)" : "");
}

function docgenUseReferenceFromDoc() {
  const id = $("docgenRefDocSelect")?.value || "";
  const doc = evidenceDocs().find((d) => d.doc_id === id);
  if (!doc) {
    alert("请选择一个证据文档。");
    return;
  }
  if (!doc.excerpt) {
    alert("所选证据没有原文内容（可能仅元数据或未在本机导入）。请先导入原文或选择其他文档。");
    return;
  }
  setDocgenReferenceText(doc.excerpt || "", { kind: "evidence_doc", doc_id: doc.doc_id, title: doc.title });
  addAudit("docgen_reference_from_doc", { doc_id: doc.doc_id });
}

async function docgenUseReferenceFromFile(file) {
  if (!file) return;
  try {
    const res = await docgenReadFileText(file, { purpose: "参考文档" });
    setDocgenReferenceText(res.text || "", {
      kind: "file",
      file: res?.source?.name || file.name,
      parsed: res?.parsed,
      ext: res?.ext,
      truncated: res?.truncated
    });
    addAudit("docgen_reference_from_file", {
      file: res?.source?.name || file.name,
      parsed: res?.parsed,
      ext: res?.ext,
      chars: (res?.text || "").length,
      truncated: res?.truncated
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(err);
    const msg = docgenFileErrorMessage(err);
    if (msg) alert(`读取失败：${msg}`);
  }
}

function docgenClearReference() {
  setDocgenReferenceText("", null);
  addAudit("docgen_reference_cleared", {});
}

function docgenGenerateMock(template, payload, refText) {
  const sectionsByHeading = splitTextByHeadings(refText || "");
  const sectionMap = new Map(sectionsByHeading.map((s) => [s.title, s.content]));
  const values = payload.fields || [];
  const product = payload.product || {};
  const productName = product.product_name || "";

  const labelMap = [
    { key: "product_name", labels: ["产品名称", "品名"] },
    { key: "model", labels: ["型号", "规格", "型号/规格"] },
    { key: "classification", labels: ["分类", "管理类别"] },
    { key: "intended_use", labels: ["预期用途", "适用范围", "适应症"] },
    { key: "manufacturer", labels: ["生产商", "注册人", "企业名称"] },
    { key: "device_family", labels: ["产品族", "系列"] },
    { key: "risk_class", labels: ["风险等级", "风险类别"] },
    { key: "regulatory_path", labels: ["法规路径", "注册路径"] }
  ];
  const findProductKeyFromLabel = (label) => {
    const l = String(label || "");
    for (const item of labelMap) {
      if (item.labels.some((k) => l.includes(k))) return item.key;
    }
    return null;
  };

  const outSections = (template.sections || []).map((s) => {
    let content = "";
    for (const [title, body] of sectionMap.entries()) {
      if (looseIncludes(title, s.title)) {
        content = body;
        break;
      }
    }
    if (!content) {
      content = `本章节围绕“${s.title}”展开，结合${productName || "产品"}的关键特性与质量控制要点，形成可执行的要求与记录。`;
    }
    return { title: s.title, content };
  });

  const outFields = values.map((f) => {
    if (f.value) return f;
    let val = "";
    const mappedKey = findProductKeyFromLabel(f.label || "");
    if (mappedKey && product[mappedKey]) val = product[mappedKey];
    if (!val && f.label && product && product[f.key || ""]) val = product[f.key || ""];
    if (!val && f.label) val = extractFieldValueFromText(refText, f.label);
    return { ...f, value: val || f.value || "" };
  });

  return { sections: outSections, fields: outFields };
}

async function docgenGenerateDraft() {
  const payload = buildDocgenPayload();
  const tpl = currentTemplate();
  if (!payload || !tpl) {
    alert("请先选择模板与文档类型。");
    return;
  }
  const templateCheck = docgenValidateTemplate(tpl);
  renderDocgenTemplateValidation();
  if (!templateCheck.ok) {
    alert("模板校验未通过，请先修复模板后再生成。");
    return;
  }
  const overwrite = $("docgenGenerateOverwrite")?.value === "yes";
  const refText = state.docgen.reference_text || "";
  if (!refText) {
    if (!confirm("参考文档为空，AI 将基于模板生成通用草稿。是否继续？")) return;
  }
  const input = {
    doc_title: payload.doc_title,
    doc_type: payload.doc_type,
    product: payload.product,
    fields: payload.fields,
    sections: tpl.sections || [],
    reference_text: refText,
    overwrite
  };

  let result = null;
  if (api.enabled) {
    try {
      const res = await apiFetchJson("/api/docgen/generate", { method: "POST", body: JSON.stringify(input) });
      result = res?.result || null;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`AI 生成失败：${String(err?.body?.error || err?.status || err)}，已回退为本地生成。`);
    }
  }
  if (!result) result = docgenGenerateMock(tpl, payload, refText);
  state.docgen.last_generation_meta = {
    mode: result.mode || api.llm_mode || "mock",
    model: api.llm_model || "",
    endpoint: api.llm_endpoint || "",
    prompt_version: "v1",
    generated_at: nowIso()
  };

  const secValues = docgenSectionValuesForTemplate(tpl.template_id);
  for (const s of result.sections || []) {
    const tplSec = (tpl.sections || []).find((x) => x.title === s.title);
    if (!tplSec) continue;
    const existing = secValues[tplSec.section_id]?.content || "";
    if (existing && !overwrite) continue;
    secValues[tplSec.section_id] = secValues[tplSec.section_id] || {};
    secValues[tplSec.section_id].content = s.content || "";
    secValues[tplSec.section_id].updated_at = nowIso();
  }

  const fieldValues = docgenFieldValuesForTemplate(tpl.template_id);
  for (const f of result.fields || []) {
    const tplField = (tpl.fields || []).find((x) => x.label === f.label || x.key === f.key);
    if (!tplField) continue;
    const existing = fieldValues[tplField.field_id]?.value || "";
    if (existing && !overwrite) continue;
    fieldValues[tplField.field_id] = fieldValues[tplField.field_id] || {};
    fieldValues[tplField.field_id].value = f.value || "";
    fieldValues[tplField.field_id].source = f.source || "ai";
    fieldValues[tplField.field_id].updated_at = nowIso();
  }

  saveTenantState();
  renderDocgenFieldValues();
  renderDocgenSectionValues();
  renderDocgenValidation(docgenValidatePayload(buildDocgenPayload(), tpl));
  renderDocgenEvidenceSummary();
  renderDocgenEvidenceMatrix();
  renderDocgenQuality();
  addAudit("docgen_generated", { mode: result.mode || "mock", overwrite });
  alert("AI 草稿已生成（未覆盖已有内容除非选择覆盖）。");
}

// renderDocgen provided by createDocgenRenderer

async function exportCurrentTemplate() {
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const tpl = currentTemplate();
  if (!tpl) {
    alert("当前没有可导出的模板。");
    return;
  }

  const txt = JSON.stringify(tpl, null, 2);
  const integrity = await sha256HexOrNull(txt);
  const wrapped = JSON.stringify({ version: "v1", integrity_sha256: integrity, template: tpl }, null, 2);
  downloadText(`template_${tid}_${tpl.template_id}_${Date.now()}.json`, wrapped, "application/json");
  addAudit("template_exported", { tenant_id: tid, template_id: tpl.template_id, integrity: integrity ? shortHash(integrity) : null });
}

async function verifyImportedTemplate(rawText) {
  const parsed = JSON.parse(rawText);
  const wrapper = parsed && typeof parsed === "object" && ("template" in parsed || "pack" in parsed);
  const expected = wrapper ? parsed.integrity_sha256 : null;
  const tpl = wrapper ? (parsed.template || parsed.pack) : parsed;

  let computed = null;
  let integrityOk = null;
  if (expected && globalThis.crypto?.subtle) {
    computed = await sha256Hex(JSON.stringify(tpl, null, 2));
    integrityOk = computed === expected;
  }

  const check = validateTemplateShape(tpl);
  const ok = check.ok && (integrityOk !== false);
  const fail_reason = !check.ok ? check.error : integrityOk === false ? "integrity_mismatch" : null;

  return {
    wrapper,
    expected_sha256: expected,
    computed_sha256: computed,
    integrity_ok: integrityOk,
    ok,
    fail_reason,
    template: tpl
  };
}

async function importTemplateFromFile(file) {
  if (isReadOnlyRole()) {
    addAudit("template_import_blocked", { reason: "read_only", file: file?.name || null });
    alert("当前角色为审计只读（auditor），不允许导入模板。");
    return;
  }
  if (!file) return;
  const raw = await file.text();
  const verification = await verifyImportedTemplate(raw);
  if (!verification.ok) {
    addAudit("template_import_failed", { file: file.name, reason: verification.fail_reason || "unknown" });
    alert(`导入失败：${verification.fail_reason || "unknown"}`);
    return;
  }
  const tpl = verification.template;
  tpl.updated_at = nowIso();
  upsertTemplate(tpl);
  renderTemplateStudio();
  alert("模板已导入并生效（已尝试保存到服务器/租户状态）。");
}

async function importReqbankFromFile(file) {
  if (isReadOnlyRole()) {
    addAudit("reqbank_import_blocked", { reason: "read_only", file: file?.name || null });
    alert("当前角色为审计只读（auditor），不允许导入要求库。");
    return;
  }
  if (!file) return;
  const raw = await file.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    addAudit("reqbank_import_failed", { file: file.name, reason: "invalid_json" });
    alert("导入失败：不是合法 JSON。");
    return;
  }

  const reqbank = json && typeof json === "object" && json.reqbank ? json.reqbank : json;
  const shape = validateReqbankShape(reqbank);
  if (!shape.ok) {
    addAudit("reqbank_import_failed", { file: file.name, reason: shape.reason });
    alert(`导入失败：${shape.reason}`);
    return;
  }

  if (api.enabled) {
    try {
      const r = await apiFetchJson("/api/reqbank", { method: "PUT", body: JSON.stringify(reqbank) });
      addAudit("reqbank_uploaded_to_server", {
        file: file.name,
        source: r?.source || "custom",
        integrity: r?.integrity_sha256 ? String(r.integrity_sha256).slice(0, 12) : null
      });
      await loadReqbankPreferServer();
    } catch (err) {
      addAudit("reqbank_upload_failed", { file: file.name, error: String(err?.body?.error || err?.status || err) });
      alert(`上传到服务器失败：${String(err?.body?.error || err?.status || err)}`);
      return;
    }
  } else {
    state.reqbank = reqbank;
    state.reqbank_source = "local";
    state.reqbank_integrity = null;
    addAudit("reqbank_imported_local", { file: file.name });
  }

  reconcileReqGovWithReqbank();
  renderServerChip();
  renderReqDiff();
  if (state.review) renderOutput();
  alert(api.enabled ? "要求库已上传并生效（服务器已保存 custom）。" : "要求库已导入并生效（仅本页会话）。");
}

async function resetReqbankToDefault() {
  if (isReadOnlyRole()) {
    addAudit("reqbank_reset_blocked", { reason: "read_only" });
    alert("当前角色为审计只读（auditor），不允许重置要求库。");
    return;
  }
  if (!confirm("确认重置要求库为内置默认版本？（会影响所有租户的要求库来源）")) return;

  if (api.enabled) {
    try {
      await apiFetchJson("/api/reqbank/reset", { method: "POST", body: JSON.stringify({}) });
      addAudit("reqbank_reset_server", {});
      await loadReqbankPreferServer();
    } catch (err) {
      addAudit("reqbank_reset_failed", { error: String(err?.body?.error || err?.status || err) });
      alert(`重置失败：${String(err?.body?.error || err?.status || err)}`);
      return;
    }
  } else {
    state.reqbank = await loadJson("./data/requirement_bank.json");
    state.reqbank_source = "static";
    state.reqbank_integrity = null;
    addAudit("reqbank_reset_local", {});
  }

  reconcileReqGovWithReqbank();
  renderServerChip();
  renderReqDiff();
  if (state.review) renderOutput();
  alert("要求库已重置为默认版本。");
}

async function exportReqbank() {
  const reqbank = state.reqbank || null;
  if (!reqbank) return;
  const txt = JSON.stringify(reqbank, null, 2);
  const integrity_sha256 = await sha256HexOrNull(txt);
  const payload = {
    version: "v1",
    exported_at: nowIso(),
    source: state.reqbank_source || null,
    integrity_sha256,
    reqbank
  };
  const out = JSON.stringify(payload, null, 2);
  downloadText(`requirement_bank_${(state.reqbank_source || "export").replaceAll("/", "-")}_${Date.now()}.json`, out, "application/json");
  addAudit("reqbank_exported", { source: state.reqbank_source || null });
}

async function importLocalFileAsEvidence() {
  if (isReadOnlyRole()) {
    addAudit("local_evidence_import_blocked", { reason: "read_only" });
    alert("当前角色为审计只读（auditor），不允许导入证据。");
    return;
  }
  const fileEl = $("localFile");
  const typeEl = $("localEvidenceType");
  if (!fileEl || !typeEl) return;
  const files = Array.from(fileEl.files || []);
  if (files.length === 0) {
    alert("请选择一个本地文件。");
    return;
  }

  const evidenceType = typeEl.value;
  if (!evidenceType) {
    alert("请选择证据类型。");
    return;
  }
  if (evidenceType === "doc_control") {
    alert("说明：doc_control 由系统固定提供，不通过本地导入。");
    return;
  }

  const mapped = mappedDocTypesForEvidenceTypes([evidenceType]);
  const docType = mapped[0] || evidenceType;

  const versionInput = ($("localVersion")?.value || "").trim();
  const anchorInput = ($("localAnchor")?.value || "").trim();

  const maxBytes = 300 * 1024;
  const imported = [];
  for (const file of files) {
    if (file.size > maxBytes) {
      addAudit("local_evidence_import_skipped", { file: file.name, reason: "too_large" });
      continue;
    }

    const text = await file.text();
    const excerpt = String(text || "").slice(0, 12000);
    const content_sha256 = await sha256HexOrNull(String(text || ""));

    const docId = `LOCAL-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 6)}`.toUpperCase();
    const doc = {
      doc_id: docId,
      title: `本地导入：${file.name}`,
      doc_type: docType,
      evidence_type_hint: evidenceType,
      version: versionInput || "LOCAL.1",
      status: "draft",
      anchor_hint: anchorInput || "local-file",
      excerpt,
      excerpt_local_only: true,
      content_location: "client",
      source_filename: file.name,
      source_bytes: file.size,
      content_sha256
    };

    state.selectedPackage.docs.unshift(doc);
    imported.push({ doc_id: docId, file: file.name });
    syncEvidenceOverrideFromSelectedPackage();
    addAudit("local_evidence_imported", {
      doc_id: docId,
      file: file.name,
      evidence_type: evidenceType,
      doc_type: docType,
      bytes: file.size,
      sha256: content_sha256 ? String(content_sha256).slice(0, 12) : null
    });
  }

  if (imported.length === 0) {
    alert("没有成功导入文件（可能都超过大小限制）。");
    return;
  }

  renderEvidence();
  renderCompatibility();
  setScanVisible(false);
  state.scan_findings = [];
  renderScan();
  fileEl.value = "";
  if ($("localVersion")) $("localVersion").value = "";
  if ($("localAnchor")) $("localAnchor").value = "";
}

function chip(text) {
  const el = document.createElement("div");
  el.className = "chip";
  el.textContent = text;
  return el;
}

function pill(text, level = "") {
  const el = document.createElement("div");
  el.className = level ? `pill ${level}` : "pill";
  el.textContent = text;
  return el;
}

function auditFilterState() {
  if (!state.audit_filters || typeof state.audit_filters !== "object") {
    state.audit_filters = { query: "", limit: 120 };
  }
  if (!Number.isFinite(Number(state.audit_filters.limit))) state.audit_filters.limit = 120;
  return state.audit_filters;
}

function auditEntryMatches(entry, query) {
  if (!query) return true;
  const q = query.toLowerCase();
  const head = `${entry.ts || ""} ${entry.event || ""}`.toLowerCase();
  if (head.includes(q)) return true;
  try {
    const details = JSON.stringify(entry.details || {}).toLowerCase();
    return details.includes(q);
  } catch {
    return false;
  }
}

function sanitizeAuditDetails(details, mode) {
  if (!details || typeof details !== "object") return details;
  if (mode === "full") return details;
  const out = {};
  for (const [k, v] of Object.entries(details)) {
    if (typeof v === "string") {
      const safe = exportSafeText(v);
      if (safe !== null) out[k] = String(safe).slice(0, 240);
      continue;
    }
    if (Array.isArray(v)) {
      out[k] = v
        .map((item) => (typeof item === "string" ? exportSafeText(item) : item))
        .filter((item) => item !== null)
        .slice(0, 20);
      continue;
    }
    out[k] = v;
  }
  return out;
}

function sanitizeAuditEntriesForExport(entries) {
  const mode = exportContentMode();
  return (entries || []).map((e) => ({
    ...e,
    details: sanitizeAuditDetails(e.details, mode)
  }));
}

function renderAudit() {
  const filters = auditFilterState();
  const query = String(filters.query || "").trim();
  const limit = Math.max(1, Math.min(600, Number(filters.limit) || 120));
  const lines = state.audit
    .filter((e) => auditEntryMatches(e, query))
    .slice(0, limit)
    .map(
      (e) =>
        `${e.ts}  ${e.event}  chain=${e.chain_hash ? shortHash(e.chain_hash) : "n/a"}  ${JSON.stringify(e.details)}`
    );
  $("auditLog").textContent = lines.join("\n");
}

function exportAuditLog() {
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const tenantName = state.selectedTenant?.name || null;
  const sanitized = sanitizeAuditEntriesForExport(state.audit.slice().reverse());
  const payload = {
    exported_at: nowIso(),
    tenant: { tenant_id: tid, name: tenantName },
    audit_chain_last_hash: state.audit_chain_last,
    audit: sanitized
  };
  const text = JSON.stringify(payload, null, 2);
  downloadText(`audit_${tid}_${Date.now()}.json`, text, "application/json");
  if (!isReadOnlyRole()) addAudit("audit_exported", { bytes: text.length, tenant_id: tid });
}

function renderReqDiff() {
  const details = $("reqDiffDetails");
  const pre = $("reqDiffText");
  if (!details || !pre) return;

  if (!state.req_diff) {
    details.classList.add("hidden");
    pre.textContent = "";
    return;
  }

  details.classList.remove("hidden");
  const d = state.req_diff;
  const lines = [];
  lines.push(`framework=${d.framework_id}  approved=${d.old_ver}  staged=${d.new_ver}`);
  lines.push("");
  lines.push(`added(${d.added.length}): ${d.added.join(", ") || "none"}`);
  lines.push(`removed(${d.removed.length}): ${d.removed.join(", ") || "none"}`);
  pre.textContent = lines.join("\n");
}

function reqbankVersionMetaMap() {
  const versions = Array.isArray(state.reqbank?.meta?.versions) ? state.reqbank.meta.versions : [];
  const map = new Map();
  for (const v of versions) {
    const id = String(v?.id || "").trim();
    if (!id) continue;
    map.set(id, {
      published_at: v?.published_at || "",
      source: v?.source || ""
    });
  }
  return map;
}

function reqbankCheckpointCountsByVersion() {
  const counts = {};
  for (const cp of state.reqbank?.checkpoints || []) {
    const ver = String(cp?.version_introduced || "").trim();
    if (!ver) continue;
    counts[ver] = (counts[ver] || 0) + 1;
  }
  return counts;
}

function renderReqbankVersionTable() {
  const table = $("reqbankVersionTable");
  if (!table) return;
  const vers = availableReqbankVersions();
  if (!Array.isArray(vers) || vers.length === 0) {
    table.innerHTML = "<tr><td>暂无版本记录</td></tr>";
    return;
  }
  const metaMap = reqbankVersionMetaMap();
  const counts = reqbankCheckpointCountsByVersion();
  const fw = state.selectedFramework?.id || null;
  const gov = fw ? ensureReqbankGovernanceEntry(fw) : null;
  table.innerHTML = "";
  const head = document.createElement("tr");
  head.innerHTML = "<th>版本</th><th>发布时间</th><th>来源</th><th>新增检查点</th><th>状态</th>";
  table.appendChild(head);
  for (const v of vers) {
    const row = document.createElement("tr");
    const meta = metaMap.get(v) || {};
    const status = gov?.approved_version === v ? "approved" : gov?.staged_version === v ? "staged" : "";
    row.innerHTML = `
      <td>${v}</td>
      <td>${meta.published_at || "n/a"}</td>
      <td>${meta.source || "n/a"}</td>
      <td>${counts[v] || 0}</td>
      <td>${status || "-"}</td>
    `;
    table.appendChild(row);
  }
}

function reqbankGovernanceSummary(gov) {
  if (!gov) return "";
  const lines = [];
  const freqLabel = {
    monthly: "每月",
    quarterly: "每季度",
    semiannual: "每半年",
    annual: "每年",
    manual: "手动"
  };
  const freq = freqLabel[gov.update_policy?.frequency] || gov.update_policy?.frequency || "未设置";
  lines.push(`更新频率：${freq}`);
  lines.push(`负责人：${gov.update_policy?.owner || "n/a"}`);
  lines.push(`来源：${gov.update_policy?.source || "n/a"}`);
  const sources = Array.isArray(gov.update_policy?.source_evidence) ? gov.update_policy.source_evidence.length : 0;
  lines.push(`来源证据：${sources} 条`);
  lines.push(`上次检查：${gov.update_policy?.last_checked_at || "n/a"}`);
  if (gov.update_policy?.last_review_at) {
    lines.push(`最近评估：${gov.update_policy.last_review_decision || "n/a"} · ${gov.update_policy.last_review_by || "n/a"} · ${gov.update_policy.last_review_at}`);
  }
  lines.push(`冻结：${gov.freeze?.on ? "是" : "否"}${gov.freeze?.on && gov.freeze.reason ? `（${gov.freeze.reason}）` : ""}`);
  if (gov.update_policy?.note) lines.push(`备注：${gov.update_policy.note}`);
  const warnings = reqbankGovernanceWarnings(gov);
  if (warnings.length > 0) {
    lines.push("待办/风险：");
    for (const w of warnings) lines.push(`- ${w}`);
  }
  return lines.join("\n");
}

function reqbankNextCheckAt(gov) {
  if (!gov) return null;
  const freq = gov.update_policy?.frequency || "quarterly";
  if (freq === "manual") return null;
  const base = gov.update_policy?.last_checked_at || gov.approved_at || gov.last_pull_at;
  if (!base) return null;
  const date = new Date(base);
  if (Number.isNaN(date.getTime())) return null;
  const addMonths = freq === "monthly" ? 1 : freq === "quarterly" ? 3 : freq === "semiannual" ? 6 : freq === "annual" ? 12 : 0;
  if (!addMonths) return null;
  date.setMonth(date.getMonth() + addMonths);
  return date.toISOString();
}

function reqbankIsOverdue(gov) {
  const next = reqbankNextCheckAt(gov);
  if (!next) return false;
  const d = new Date(next);
  if (Number.isNaN(d.getTime())) return false;
  return d.getTime() < Date.now();
}

function reqbankGovernanceWarnings(gov) {
  const warnings = [];
  if (!gov) return warnings;
  if (!gov.update_policy?.owner) warnings.push("未设置更新责任人");
  if (!gov.update_policy?.source) warnings.push("未设置来源/渠道");
  const sourceCount = Array.isArray(gov.update_policy?.source_evidence) ? gov.update_policy.source_evidence.length : 0;
  if (sourceCount === 0) warnings.push("未登记来源证据");
  if (!gov.update_policy?.last_checked_at) warnings.push("尚未记录上次检查");
  if (reqbankIsOverdue(gov)) warnings.push("更新检查已超期");
  if (gov.staged_version) {
    const lastReviewAt = gov.update_policy?.last_review_at ? new Date(gov.update_policy.last_review_at) : null;
    const pullAt = gov.last_pull_at ? new Date(gov.last_pull_at) : null;
    if (!lastReviewAt || (pullAt && lastReviewAt < pullAt)) {
      warnings.push("待批准版本尚未评估");
    } else if (gov.update_policy?.last_review_decision && gov.update_policy.last_review_decision !== "accept") {
      warnings.push("评估未通过仍处于待批准");
    }
  }
  return warnings;
}

function reqbankSourceEvidence(gov) {
  if (!gov) return [];
  if (!gov.update_policy || typeof gov.update_policy !== "object") gov.update_policy = defaultReqbankUpdatePolicy();
  if (!Array.isArray(gov.update_policy.source_evidence)) gov.update_policy.source_evidence = [];
  return gov.update_policy.source_evidence;
}

function addReqbankHistory(frameworkId, entry) {
  if (!frameworkId || !entry) return;
  const gov = ensureReqbankGovernanceEntry(frameworkId);
  const record = { at: nowIso(), ...entry };
  gov.update_history = Array.isArray(gov.update_history) ? gov.update_history : [];
  gov.update_history.unshift(record);
  if (gov.update_history.length > 60) gov.update_history = gov.update_history.slice(0, 60);
}

function renderReqbankHistory() {
  const pre = $("reqbankHistoryText");
  if (!pre) return;
  const fw = state.selectedFramework?.id;
  const gov = fw ? ensureReqbankGovernanceEntry(fw) : null;
  if (!gov) {
    pre.textContent = "暂无更新记录。";
    return;
  }
  const lines = [];
  for (const h of gov.update_history.slice(0, 12)) {
    const detail = h.detail ? ` | ${h.detail}` : "";
    lines.push(`${h.at}  ${h.action}${detail}`);
  }
  pre.textContent = lines.length > 0 ? lines.join("\n") : "暂无更新记录。";
}

function renderReqbankSourceEvidence(gov) {
  const wrap = $("reqbankSourceList");
  if (!wrap) return;
  wrap.innerHTML = "";
  const list = reqbankSourceEvidence(gov);
  if (list.length === 0) {
    const empty = document.createElement("div");
    empty.className = "hint small";
    empty.textContent = "暂无来源证据（建议附上发布链接或公告文件的 hash）。";
    wrap.appendChild(empty);
    return;
  }

  const ro = isReadOnlyRole();
  list.slice(0, 12).forEach((item, idx) => {
    const card = document.createElement("div");
    card.className = "card";
    const title = item.kind === "file" ? item.file_name || "来源文件" : "来源链接";
    const meta = [];
    if (item.url) meta.push(`url=${item.url}`);
    if (item.file_size) meta.push(`size=${item.file_size}`);
    if (item.sha256) meta.push(`sha256=${String(item.sha256).slice(0, 12)}`);
    if (item.added_by) meta.push(`by=${item.added_by}`);
    if (item.added_at) meta.push(`at=${item.added_at}`);
    card.innerHTML = `
      <div class="cardTop">
        <div class="cardTitle">${title}</div>
        <div class="pill ${item.kind === "file" ? "ok" : ""}">${item.kind || "n/a"}</div>
      </div>
      <div class="cardBody">
        <div class="hint small">${meta.join(" · ") || "n/a"}</div>
      </div>
    `;
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.style.padding = "8px 0 0 0";
    const btn = document.createElement("button");
    btn.className = "btn ghost";
    btn.textContent = "移除";
    btn.disabled = ro;
    btn.addEventListener("click", () => removeReqbankSourceEvidence(idx));
    actions.appendChild(btn);
    card.appendChild(actions);
    wrap.appendChild(card);
  });
}

function removeReqbankSourceEvidence(idx) {
  if (isReadOnlyRole()) return;
  const fw = state.selectedFramework?.id;
  if (!fw) return;
  const gov = ensureReqbankGovernanceEntry(fw);
  const list = reqbankSourceEvidence(gov);
  if (!Number.isFinite(idx) || idx < 0 || idx >= list.length) return;
  const removed = list.splice(idx, 1)[0];
  addReqbankHistory(fw, { action: "source_removed", detail: removed?.kind || "" });
  addAudit("reqbank_source_removed", { framework: fw, kind: removed?.kind || null });
  saveTenantState();
  renderReqbankGovernDialog();
}

async function addReqbankSourceUrl() {
  if (isReadOnlyRole()) return;
  const fw = state.selectedFramework?.id;
  if (!fw) return;
  const url = String($("reqbankSourceUrl")?.value || "").trim();
  if (!url) {
    alert("请输入来源链接。");
    return;
  }
  const gov = ensureReqbankGovernanceEntry(fw);
  const list = reqbankSourceEvidence(gov);
  const by = api.user?.display_name || api.user?.username || state.role || "";
  list.unshift({ kind: "url", url, added_at: nowIso(), added_by: by });
  if (list.length > 20) list.length = 20;
  addReqbankHistory(fw, { action: "source_added", detail: `url=${url}` });
  addAudit("reqbank_source_added", { framework: fw, kind: "url" });
  saveTenantState();
  if ($("reqbankSourceUrl")) $("reqbankSourceUrl").value = "";
  renderReqbankGovernDialog();
}

async function addReqbankSourceFile(file) {
  if (isReadOnlyRole()) return;
  const fw = state.selectedFramework?.id;
  if (!fw || !file) return;
  const maxBytes = 2 * 1024 * 1024;
  if (file.size > maxBytes) {
    alert("来源文件过大（>2MB）。请改用链接或较小文件。");
    return;
  }
  const buf = await file.arrayBuffer();
  const sha256 = await sha256HexFromBuffer(buf);
  const gov = ensureReqbankGovernanceEntry(fw);
  const list = reqbankSourceEvidence(gov);
  const by = api.user?.display_name || api.user?.username || state.role || "";
  list.unshift({
    kind: "file",
    file_name: file.name,
    file_size: file.size,
    sha256,
    added_at: nowIso(),
    added_by: by
  });
  if (list.length > 20) list.length = 20;
  addReqbankHistory(fw, { action: "source_added", detail: `file=${file.name}` });
  addAudit("reqbank_source_added", { framework: fw, kind: "file" });
  saveTenantState();
  renderReqbankGovernDialog();
}

function renderReqbankGovernDialog() {
  const dlg = $("reqbankGovernDialog");
  if (!dlg) return;
  const fw = state.selectedFramework;
  if (!fw) return;
  const gov = ensureReqbankGovernanceEntry(fw.id);
  const meta = state.reqbank?.meta || {};
  const versions = availableReqbankVersions();
  if ($("reqbankGovSource")) $("reqbankGovSource").textContent = `source=${state.reqbank_source || "n/a"}`;
  if ($("reqbankGovBank")) $("reqbankGovBank").textContent = `bank=${meta.bank_id || "n/a"}`;
  if ($("reqbankGovVersions")) $("reqbankGovVersions").textContent = `versions=${versions.length}`;
  if ($("reqbankGovApproved")) $("reqbankGovApproved").textContent = `approved=${gov.approved_version || "n/a"}`;
  if ($("reqbankGovStaged")) $("reqbankGovStaged").textContent = `staged=${gov.staged_version || "n/a"}`;
  if ($("reqbankGovLastPull")) $("reqbankGovLastPull").textContent = `last_pull=${gov.last_pull_at || "n/a"}`;
  if ($("reqbankGovApprovedAt")) $("reqbankGovApprovedAt").textContent = `approved_at=${gov.approved_at || "n/a"}`;
  if ($("reqbankGovFreeze")) $("reqbankGovFreeze").textContent = `freeze=${gov.freeze?.on ? "on" : "off"}`;
  const nextDue = reqbankNextCheckAt(gov);
  if ($("reqbankGovNextDue")) {
    const overdue = reqbankIsOverdue(gov);
    $("reqbankGovNextDue").textContent = `next_due=${nextDue || "n/a"}${overdue ? " (OVERDUE)" : ""}`;
  }
  if ($("reqbankGovLastCheck")) $("reqbankGovLastCheck").textContent = `last_check=${gov.update_policy?.last_checked_at || "n/a"}`;
  if ($("reqbankGovLastReview")) $("reqbankGovLastReview").textContent = `last_review=${gov.update_policy?.last_review_at || "n/a"}`;
  if ($("reqbankGovFramework")) $("reqbankGovFramework").value = `${fw.name || fw.id} (${fw.id})`;
  if ($("reqbankUpdateFrequency")) $("reqbankUpdateFrequency").value = gov.update_policy?.frequency || "quarterly";
  if ($("reqbankUpdateOwner")) $("reqbankUpdateOwner").value = gov.update_policy?.owner || "";
  if ($("reqbankUpdateSource")) $("reqbankUpdateSource").value = gov.update_policy?.source || "";
  if ($("reqbankUpdateNote")) $("reqbankUpdateNote").value = gov.update_policy?.note || "";
  if ($("reqbankFreeze")) $("reqbankFreeze").value = gov.freeze?.on ? "on" : "off";
  if ($("reqbankFreezeReason")) $("reqbankFreezeReason").value = gov.freeze?.reason || "";
  const status = $("reqbankGovernStatus");
  if (status) status.textContent = reqbankGovernanceSummary(gov);
  renderReqbankVersionTable();
  renderReqbankHistory();
  renderReqbankSourceEvidence(gov);
  const pullBtn = $("reqbankPullBtn");
  const approveBtn = $("reqbankApproveBtn");
  const checkBtn = $("reqbankCheckBtn");
  const saveBtn = $("reqbankGovernSaveBtn");
  const ro = isReadOnlyRole();
  if (pullBtn) pullBtn.disabled = ro || gov.freeze?.on;
  if (approveBtn) approveBtn.disabled = ro || !canApproveReqbank() || gov.freeze?.on;
  if (checkBtn) checkBtn.disabled = ro || gov.freeze?.on;
  if (saveBtn) saveBtn.disabled = ro;
}

function openReqbankGovernDialog() {
  const dlg = $("reqbankGovernDialog");
  if (!dlg) return;
  renderReqbankGovernDialog();
  dlg.showModal();
}

function saveReqbankGovernDialog() {
  if (isReadOnlyRole()) return;
  const fw = state.selectedFramework?.id;
  if (!fw) return;
  const gov = ensureReqbankGovernanceEntry(fw);
  const freq = String($("reqbankUpdateFrequency")?.value || "quarterly");
  gov.update_policy.frequency = REQBANK_UPDATE_FREQUENCIES.includes(freq) ? freq : "quarterly";
  gov.update_policy.owner = String($("reqbankUpdateOwner")?.value || "").trim();
  gov.update_policy.source = String($("reqbankUpdateSource")?.value || "").trim();
  gov.update_policy.note = String($("reqbankUpdateNote")?.value || "").trim();
  gov.update_policy.updated_at = nowIso();

  const freezeOn = String($("reqbankFreeze")?.value || "off") === "on";
  const freezeReason = String($("reqbankFreezeReason")?.value || "").trim();
  if (freezeOn && !gov.freeze?.on) {
    gov.freeze.on = true;
    gov.freeze.at = nowIso();
    gov.freeze.by = api.user?.display_name || api.user?.username || state.role || "";
    gov.freeze.reason = freezeReason;
    addReqbankHistory(fw, { action: "freeze_on", detail: freezeReason ? `reason=${freezeReason}` : "" });
  } else if (!freezeOn && gov.freeze?.on) {
    gov.freeze.on = false;
    gov.freeze.reason = "";
    gov.freeze.at = null;
    gov.freeze.by = "";
    addReqbankHistory(fw, { action: "freeze_off" });
  } else {
    gov.freeze.on = freezeOn;
    gov.freeze.reason = freezeReason;
  }

  state.req_gov[fw] = gov;
  saveTenantState();
  addAudit("reqbank_update_policy_saved", {
    framework: fw,
    frequency: gov.update_policy.frequency,
    frozen: gov.freeze?.on || false
  });
  addReqbankHistory(fw, { action: "policy_saved", detail: `frequency=${gov.update_policy.frequency}` });
  renderReqbankGovernDialog();
  const status = $("reqbankGovernStatus");
  if (status) status.textContent = "已保存更新策略。";
}

function saveReqbankReview() {
  if (isReadOnlyRole()) return;
  const fw = state.selectedFramework?.id;
  if (!fw) return;
  const gov = ensureReqbankGovernanceEntry(fw);
  const decision = String($("reqbankReviewDecision")?.value || "needs_more");
  const note = String($("reqbankReviewNote")?.value || "").trim();
  const by = api.user?.display_name || api.user?.username || state.role || "";
  const at = nowIso();
  gov.update_policy.last_review_at = at;
  gov.update_policy.last_review_by = by;
  gov.update_policy.last_review_decision = decision;
  addReqbankHistory(fw, { action: "review", detail: `decision=${decision}${note ? ` note=${note}` : ""}` });
  saveTenantState();
  renderReqbankGovernDialog();
  const status = $("reqbankGovernStatus");
  if (status) status.textContent = "已记录评估。";
}

function markReqbankChecked() {
  if (isReadOnlyRole()) return;
  const fw = state.selectedFramework?.id;
  if (!fw) return;
  const gov = ensureReqbankGovernanceEntry(fw);
  gov.update_policy.last_checked_at = nowIso();
  addReqbankHistory(fw, { action: "checked", detail: "manual" });
  addAudit("reqbank_checked_manual", { framework: fw });
  saveTenantState();
  renderReqbankGovernDialog();
  const status = $("reqbankGovernStatus");
  if (status) status.textContent = "已记录本次检查。";
}

function renderRunDiff() {
  const details = $("runDiffDetails");
  const pre = $("runDiffText");
  if (!details || !pre) return;

  if (!state.run_diff) {
    details.classList.add("hidden");
    pre.textContent = "";
    return;
  }

  details.classList.remove("hidden");
  const d = state.run_diff;
  const lines = [];
  lines.push(`prev=${d.prev?.review_id || "n/a"}  curr=${d.curr?.review_id || "n/a"}  ts=${d.curr?.ts || ""}`);
  lines.push(
    `coverage: ${d.prev_counts.covered}->${d.curr_counts.covered}  missing: ${d.prev_counts.missing}->${d.curr_counts.missing}  uncertain: ${d.prev_counts.uncertain}->${d.curr_counts.uncertain}  inconsistent: ${d.prev_counts.inconsistent}->${d.curr_counts.inconsistent}`
  );
  lines.push("");
  lines.push(`gaps_added(${d.gaps_added.length}): ${d.gaps_added.join(", ") || "none"}`);
  lines.push(`gaps_resolved(${d.gaps_resolved.length}): ${d.gaps_resolved.join(", ") || "none"}`);
  lines.push(`status_changed(${d.status_changed.length}): ${d.status_changed.join(", ") || "none"}`);
  pre.textContent = lines.join("\n");
}

function countStatuses(coverageRows) {
  const counts = { covered: 0, missing: 0, uncertain: 0, inconsistent: 0 };
  for (const r of coverageRows || []) {
    if (r.status === "covered") counts.covered++;
    else if (r.status === "missing") counts.missing++;
    else if (r.status === "uncertain") counts.uncertain++;
    else if (r.status === "inconsistent") counts.inconsistent++;
  }
  return counts;
}

function snapshotFromReview(review) {
  const ts = nowIso();
  const coverage_map = {};
  for (const r of review.coverage_rows || []) coverage_map[r.checkpoint_id] = r.status;
  const gaps = (review.gaps || []).map((g) => g.checkpoint_id);
  return {
    review_id: review.review_id,
    ts,
    framework: review.framework,
    req: review.requirement_bank,
    pkg: review.evidence_package,
    counts: countStatuses(review.coverage_rows),
    coverage_map,
    gaps,
    action_open: state.action_items.filter((a) => a.status === "open").length
  };
}

function computeRunDiff(prevSnap, currSnap) {
  if (!prevSnap || !currSnap) return null;

  const prevGaps = new Set(prevSnap.gaps || []);
  const currGaps = new Set(currSnap.gaps || []);
  const gaps_added = Array.from(currGaps).filter((x) => !prevGaps.has(x)).sort();
  const gaps_resolved = Array.from(prevGaps).filter((x) => !currGaps.has(x)).sort();

  const status_changed = [];
  const keys = new Set([...Object.keys(prevSnap.coverage_map || {}), ...Object.keys(currSnap.coverage_map || {})]);
  for (const id of Array.from(keys).sort()) {
    const a = prevSnap.coverage_map?.[id];
    const b = currSnap.coverage_map?.[id];
    if (!a || !b) continue;
    if (a !== b) status_changed.push(`${id}:${a}->${b}`);
  }

  return {
    prev: prevSnap,
    curr: currSnap,
    prev_counts: prevSnap.counts || { covered: 0, missing: 0, uncertain: 0, inconsistent: 0 },
    curr_counts: currSnap.counts || { covered: 0, missing: 0, uncertain: 0, inconsistent: 0 },
    gaps_added,
    gaps_resolved,
    status_changed
  };
}

function renderHistory() {
  const list = $("historyList");
  if (!list) return;
  list.innerHTML = "";

  if (state.review_history.length === 0) {
    const card = document.createElement("div");
    card.className = "card";
    card.textContent = "暂无历史。每次“一键审阅”会记录一次快照，用于审阅留痕与前后对比。";
    list.appendChild(card);
    return;
  }

  for (const snap of state.review_history.slice(0, 8)) {
    const card = document.createElement("div");
    card.className = "historyCard";

    const top = document.createElement("div");
    top.className = "historyTop";
    const title = document.createElement("div");
    title.className = "historyTitle";
    title.textContent = `${snap.framework.name} · req=${snap.req.version} · pkg=${snap.pkg.version}`;
    const when = document.createElement("div");
    when.className = "flowKind";
    when.textContent = snap.ts;
    top.appendChild(title);
    top.appendChild(when);
    card.appendChild(top);

    const meta = document.createElement("div");
    meta.className = "historyMeta";
    meta.appendChild(chip(`review_id: ${snap.review_id}`));
    meta.appendChild(chip(`covered: ${snap.counts.covered}`));
    meta.appendChild(chip(`missing: ${snap.counts.missing}`));
    meta.appendChild(chip(`uncertain: ${snap.counts.uncertain}`));
    meta.appendChild(chip(`inconsistent: ${snap.counts.inconsistent}`));
    meta.appendChild(chip(`action_open: ${snap.action_open}`));
    card.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "historyActions";
    const btn = document.createElement("button");
    btn.className = "btn";
    btn.textContent = "与当前对比";
    btn.addEventListener("click", () => {
      if (!state.review) return;
      const curr = snapshotFromReview(state.review);
      state.run_diff = computeRunDiff(snap, curr);
      addAudit("history_compare_clicked", { base: snap.review_id, curr: curr.review_id });
      renderRunDiff();
      $("runDiffDetails")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    actions.appendChild(btn);
    card.appendChild(actions);

    list.appendChild(card);
  }
}

const { renderFlowStatus, renderFlows } = createFlowRenderer({
  $,
  getFlows: () => state.flows || [],
  getRunFlow: () => runFlow,
  isReadOnlyRole,
  getPlaylistSummary: () => state.playlist_last_summary,
  isPlaylistRunning: () => state.playlist_running
});

function getUseCaseSteps(useCase) {
  if (useCase.flow_id) {
    const flow = state.flows.find((f) => f.flow_id === useCase.flow_id);
    return flow?.steps || [];
  }
  return useCase.steps || [];
}

const { renderUseCases, renderUseCaseResults } = createUseCaseRenderer({
  $,
  getUseCases: () => state.use_cases || [],
  getUseCaseResults: () => state.usecase_results || {},
  getRunUseCase: () => runUseCase,
  isReadOnlyRole,
  scrollToOutput: () => {
    const out = $("out");
    if (out) out.scrollIntoView({ behavior: "smooth", block: "start" });
  }
});

const { renderSummary, renderMatrix, renderGaps, renderActions } = createReviewRenderer({
  $,
  getReview: () => state.review,
  getActionItems: () => state.action_items,
  isReadOnlyRole,
  openRequirement,
  openDoc,
  openCheckpointEvidenceTrace,
  addAudit,
  nowIso,
  getFilteredCoverageRows: () => applyMatrixFilters(state.review?.coverage_rows || [])
});

const {
  renderDocgenTypeOptions,
  renderDocgenTypeForm,
  renderDocgenTemplatePreview,
  renderDocgenTemplateValidation,
  renderDocgenDocxTemplates
} = createDocgenTemplateRenderer({
  $,
  state,
  api,
  ensureDocgenDefaults,
  currentDocType,
  currentTemplateId,
  currentTemplate,
  docgenTemplateSpec,
  docgenValidateTemplate,
  docgenDocxTemplates,
  docgenSelectedDocxTemplateId,
  formatBytes,
  DOCGEN_DOCX_CORE_TAGS,
  isReadOnlyRole
});

const {
  renderDocgenFieldValues,
  renderDocgenSectionValues,
  renderDocgenProductMeta,
  renderDocgenProductSourcesTable
} = createDocgenValueRenderer({
  $,
  state,
  DOCGEN_PRODUCT_FIELDS,
  ensureDocgenState,
  currentTemplate,
  docgenFieldValuesForTemplate,
  docgenSectionValuesForTemplate,
  docgenSourcesForValue,
  docgenSourceSummary,
  docgenSuggestedEvidenceTypes,
  docgenProductSourcesForKey,
  docgenEvidenceStrategy,
  openDocgenEvidenceDialog,
  openDocgenEvidenceResolveDialog,
  docgenEvidenceCoverageStats,
  buildDocgenPayload,
  isReadOnlyRole,
  saveTenantState,
  nowIso
});

const {
  renderDocgenEvidenceSummary,
  renderDocgenEvidenceMatrix,
  renderDocgenQuality,
  renderDocgenMapping
} = createDocgenEvidenceRenderer({
  $,
  state,
  currentTemplate,
  buildDocgenPayload,
  docgenEvidenceMatrixRows,
  docgenEvidenceIssues,
  docgenEvidenceCoverageStats,
  docgenEvidenceConflictReport,
  docgenFieldDictionaryMeta,
  docgenQualityScore,
  docgenDeliveryRules,
  docgenRuleMapping
});

const { renderDocgenFieldDictionarySummary, renderDocgenFieldDict } = createDocgenDictionaryRenderer({
  $,
  state,
  currentTemplate,
  docgenFieldDictionary,
  docgenFieldDictionaryMeta,
  detectFieldDictionaryConflicts,
  ensureTemplateFieldKeys,
  saveTenantState,
  renderDocgenTemplateValidation,
  nowIso
});

const { renderDocgenValidation } = createDocgenValidationRenderer({ $ });

const { renderDocgenCompliance } = createDocgenComplianceRenderer({
  $,
  state,
  docgenComplianceReport,
  currentTemplate,
  docgenTemplateTargets,
  docgenFrameworkVersions,
  docgenBestTargetForCheckpoint
});

const {
  extractHeadingsFromText,
  extractFieldsFromText,
  splitTextByHeadings,
  extractFieldValueFromText,
  buildTemplateFromText
} = createTemplateExtractor({
  nowIso,
  newTemplateId,
  defaultTemplateSkeleton
});

const { renderOutput } = createMainRenderer({
  $,
  getReview: () => state.review,
  getReqGovEntry: (fw) => state.req_gov[fw] || {},
  getReqModeLabel: () => (state.req_mode === "approved" ? "已批准" : "待批准"),
  getSelectedFrameworkId: () => state.selectedFramework?.id || null,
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
});

const { renderDocgen } = createDocgenRenderer({
  $,
  state,
  ensureDocgenDefaults,
  renderDocgenTypeOptions,
  renderDocgenTypeForm,
  renderDocgenTemplatePreview,
  renderDocgenTemplateValidation,
  renderDocgenDocxTemplates,
  renderDocgenFieldDict,
  renderDocgenReference,
  renderDocgenProductMeta,
  renderDocgenProductSourcesTable,
  renderDocgenFieldValues,
  renderDocgenSectionValues,
  renderDocgenInstances,
  renderDocgenDiffSelectors,
  renderDocgenValidation,
  renderDocgenEvidenceSummary,
  renderDocgenEvidenceMatrix,
  renderDocgenQuality,
  renderDocgenMapping,
  currentDocType,
  docgenDeliveryRules,
  renderDocgenFieldDictionarySummary
});

function buildUseCaseResult(useCase, canceled = false) {
  const review = state.review;
  const rows = review?.coverage_rows || [];
  const c = (s) => rows.filter((x) => x.status === s).length;
  const summary = review
    ? {
        covered: c("covered"),
        missing: c("missing"),
        uncertain: c("uncertain"),
        inconsistent: c("inconsistent"),
        gaps: review.gaps?.length || 0,
        actions: state.action_items.length,
        signed: review.status === "signed"
      }
    : null;

  const strictMode = $("strictMode")?.value || "n/a";
  const pkg = review?.evidence_package || state.selectedPackage || {};
  const fw = review?.framework || state.selectedFramework || {};
  const req = review?.requirement_bank || {};
  const sample = state.audit_sample
    ? { mode: state.audit_sample.mode, size: state.audit_sample.size, selected: state.audit_sample.selected?.length || 0 }
    : null;

  return {
    case_id: useCase.case_id,
    name: useCase.name,
    finished_at: nowIso(),
    canceled: !!canceled,
    tenant: state.selectedTenant ? { tenant_id: state.selectedTenant.tenant_id, name: state.selectedTenant.name } : null,
    role: state.role,
    framework: fw?.id || null,
    package_id: pkg?.id || pkg?.package_id || null,
    req_version: req?.version || null,
    req_mode: review?.requirement_bank_mode || state.req_mode,
    strict_mode: strictMode,
    review_status: review?.status || "none",
    summary,
    audit_sample: sample
  };
}

function exportUseCaseResults() {
  const results = state.usecase_results || {};
  const payload = {
    exported_at: nowIso(),
    tenant: state.selectedTenant ? { tenant_id: state.selectedTenant.tenant_id, name: state.selectedTenant.name } : null,
    results
  };
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  downloadText(`usecase_results_${tid}_${Date.now()}.json`, JSON.stringify(payload, null, 2), "application/json");
  addAudit("usecase_results_exported", { tenant_id: tid, count: Object.keys(results).length });
}

function clearUseCaseResults() {
  if (!confirm("确认清空场景结果？")) return;
  state.usecase_results = {};
  addAudit("usecase_results_cleared", {});
  if (!isReadOnlyRole()) saveTenantState();
  renderUseCaseResults();
}

function runAuditSampleStep(step) {
  const mode = step?.mode || "risk";
  const size = Number(step?.size || 6);
  const modeEl = $("auditSampleMode");
  const sizeEl = $("auditSampleSize");
  if (modeEl) modeEl.value = mode;
  if (sizeEl) sizeEl.value = String(size);
  generateAuditSample();
}

const executeScenarioStep = createStepExecutor({
  setTenantById,
  setFrameworkById,
  setPackageById,
  setRole,
  setMode,
  setReqMode,
  loadSample,
  approveAllEvidence,
  syncLatest: () => syncLatestMock({ silent: true }),
  approveReq: () => approveReqbankMock({ silent: true }),
  runEvidenceScan,
  doReview,
  signReview: () => signReview({ force: true, silent: true }),
  exportReviewPack,
  openDoc,
  openRequirement,
  openCheckpointTrace: openCheckpointEvidenceTrace,
  runAuditSample: runAuditSampleStep,
  mutateEvidence,
  addAudit
});

function recordUseCaseResult(useCase, canceled = false, opts = {}) {
  if (!useCase) return;
  const result = buildUseCaseResult(useCase, canceled);
  if (opts && typeof opts === "object") result.batch = !!opts.batch;
  state.usecase_results = state.usecase_results || {};
  state.usecase_results[useCase.case_id] = result;
  if (!isReadOnlyRole()) saveTenantState();
  renderUseCaseResults();
}

const { runUseCase, runAllUseCases } = createUseCaseRunner({
  getUseCaseById: (caseId) => (state.use_cases || []).find((c) => c.case_id === caseId),
  getUseCases: () => state.use_cases || [],
  getUseCaseSteps,
  executeScenarioStep,
  isFlowRunning: () => state.flow_running,
  isPlaylistRunning: () => state.playlist_running,
  setFlowRunning,
  setFlowCancel: (v) => {
    state.flow_cancel = v;
  },
  getFlowCancel: () => state.flow_cancel,
  setFlowStatus: renderFlowStatus,
  sleep,
  getFlowDelayMs: () => state.flow_delay_ms,
  addAudit,
  onUseCaseFinished: recordUseCaseResult,
  notify: (msg) => alert(msg)
});

function renderTenantMappingHint() {
  const el = $("mappingHint");
  if (!el) return;
  const tid = state.selectedTenant?.tenant_id;
  const mapping = currentTenantMapping();
  const keys = Object.keys(mapping?.evidence_type_map || {});
  el.textContent = `tenant=${tid || "n/a"}：映射 ${keys.length} 个证据类型；审阅/扫描将按映射识别不同 doc_type 命名。`;
}

function openMappingDialog() {
  const mapping = currentTenantMapping();
  const tid = state.selectedTenant?.tenant_id || "n/a";
  const dialog = $("mappingDialog");
  const meta = $("mappingMeta");
  const text = $("mappingText");
  if (!dialog || !meta || !text) return;

  meta.innerHTML = "";
  meta.appendChild(chip(`tenant: ${tid}`));
  meta.appendChild(chip(`mapping: ${mapping ? "loaded" : "missing"}`));

  const payload = {
    tenant_id: tid,
    evidence_type_map: mapping?.evidence_type_map || null,
    qms_action_map: mapping?.qms_action_map || null
  };
  text.textContent = JSON.stringify(payload, null, 2);
  addAudit("tenant_mapping_opened", { tenant_id: tid });
  dialog.showModal();
}

function setScanVisible(visible) {
  const box = $("scanBox");
  if (!box) return;
  box.classList.toggle("hidden", !visible);
}

function renderScan() {
  const el = $("scanList");
  if (!el) return;
  el.innerHTML = "";

  if (!state.scan_findings || state.scan_findings.length === 0) {
    const card = document.createElement("div");
    card.className = "card";
    card.textContent = "未发现问题（基于当前规则）。";
    el.appendChild(card);
    return;
  }

  for (const f of state.scan_findings) {
    const card = document.createElement("div");
    card.className = "card";

    const top = document.createElement("div");
    top.className = "cardTop";

    const title = document.createElement("div");
    title.className = "cardTitle";
    title.textContent = f.title;

    const pill = document.createElement("div");
    pill.className = `pill ${f.severity === "high" ? "bad" : "warn"}`;
    pill.textContent = `${String(f.severity).toUpperCase()} · ${f.code}`;

    top.appendChild(title);
    top.appendChild(pill);
    card.appendChild(top);

    const body = document.createElement("div");
    body.className = "cardBody";
    body.textContent = f.detail || "";
    card.appendChild(body);

    const act = document.createElement("div");
    act.className = "evRow";
    if (f.doc_id) {
      const btn = document.createElement("button");
      btn.className = "evBtn";
      btn.textContent = `打开证据：${f.doc_id}`;
      btn.addEventListener("click", () => openDoc(f.doc_id));
      act.appendChild(btn);
    }
    if (f.checkpoint_id) {
      const btn2 = document.createElement("button");
      btn2.className = "evBtn";
      btn2.textContent = `打开检查点：${f.checkpoint_id}`;
      btn2.addEventListener("click", () => openRequirement(f.checkpoint_id));
      act.appendChild(btn2);
    }
    if (act.children.length > 0) card.appendChild(act);

    el.appendChild(card);
  }
}

function runEvidenceScan() {
  const strict = $("strictMode").value === "strict";
  const fw = state.selectedFramework.id;
  const reqVer = getReqBankVersion();
  const docs = evidenceDocs();
  const policy = ensureEvidencePolicy();
  const product = state.docgen?.product_meta || {};
  const strictEnforce = policy.strict_enforce && strict;

  const findings = [];
  const add = (severity, code, title, detail, extra = {}) =>
    findings.push({ severity, code, title, detail, ...extra });

  // Controlled status coverage
  if (strict) {
    for (const d of docs) {
      if (d.doc_type === "doc_control") continue;
      if (d.status !== "effective") {
        add(
          "high",
          "DOC_NOT_CONTROLLED",
          `未受控文件不可用于结论：${d.doc_id}`,
          `当前为 ${d.status}。严格模式下该文件不能作为证据引用，建议走受控入库/批准流程。`,
          { doc_id: d.doc_id }
        );
      }
    }
  }

  // Evidence governance: effective dates + applicability
  for (const d of docs) {
    if (isDocControlDoc(d)) continue;
    const eff = evidenceEffectiveStatus(d);
    if (eff === "unknown") {
      add("low", "EVIDENCE_EFFECTIVE_DATE_MISSING", `证据未配置有效期：${d.doc_id}`, "建议补充生效/失效日期以便审计。", {
        doc_id: d.doc_id
      });
    } else if (eff === "expired") {
      add("high", "EVIDENCE_EXPIRED", `证据已过期：${d.doc_id}`, "证据超出有效期，需更新或替换。", { doc_id: d.doc_id });
    } else if (eff === "not_yet") {
      add("medium", "EVIDENCE_NOT_YET_EFFECTIVE", `证据尚未生效：${d.doc_id}`, "证据尚未到生效日期，暂不可用于结论。", {
        doc_id: d.doc_id
      });
    }

    const app = evidenceAppliesToProduct(d, product);
    if (app === "not_applicable") {
      add("medium", "EVIDENCE_NOT_APPLICABLE", `证据适用范围不匹配：${d.doc_id}`, "证据适用范围与当前产品不一致。", {
        doc_id: d.doc_id
      });
    } else if (app === "unknown") {
      add("low", "EVIDENCE_SCOPE_MISSING", `证据未配置适用范围：${d.doc_id}`, "建议补充适用产品/型号。", {
        doc_id: d.doc_id
      });
    }

    const admission = evidenceAdmissionStatus(d, policy, product);
    if (!admission.ok) {
      const summary = admission.issues.map((i) => i.label).join("、") || "不满足准入规则";
      add(
        strictEnforce ? "high" : "medium",
        "EVIDENCE_POLICY_BLOCK",
        `证据不满足准入策略：${d.doc_id}`,
        `问题：${summary}。`,
        { doc_id: d.doc_id, issues: admission.issues.map((i) => i.code) }
      );
    }
  }

  // Required evidence types presence (by current checkpoints)
  const cps = currentCheckpoints(reqVer);
  const needTypes = new Set();
  for (const cp of cps) for (const t of cp.evidence_types || []) needTypes.add(t);

  const docTypesPresent = new Set(docs.map((d) => d.doc_type));
  for (const t of Array.from(needTypes).sort()) {
    const mappedTypes = mappedDocTypesForEvidenceTypes([t]);
    const ok = mappedTypes.some((dt) => docTypesPresent.has(dt));
    if (!ok) {
      const related = cps.find((c) => (c.evidence_types || []).includes(t));
      add(
        "high",
        "EVIDENCE_TYPE_MISSING",
        `缺少证据类型：${t}`,
        `当前框架=${fw} / 要求库版本=${reqVer} 下存在检查点要求该证据类型；租户映射可识别 doc_type=${mappedTypes.join(", ") || "n/a"}。`,
        { checkpoint_id: related?.checkpoint_id || null }
      );
    }

    // Draft-only warning for strict mode: evidence exists but none effective
    if (strict && ok) {
      const mappedDocs = docs.filter((d) => mappedTypes.includes(d.doc_type));
      const eff = mappedDocs.filter((d) => d.status === "effective");
      if (mappedDocs.length > 0 && eff.length === 0) {
        add(
          "medium",
          "EVIDENCE_DRAFT_ONLY",
          `严格模式下证据仅 draft：${t}`,
          `已命中 doc_type=${mappedTypes.join(", ")}，但没有 effective 文件；请先受控批准后再出结论。`,
          { checkpoint_id: cps.find((c) => (c.evidence_types || []).includes(t))?.checkpoint_id || null }
        );
      }
    }

    // Evidence admission policy: minimum admissible docs per type
    const minPerType = Number(policy.min_docs_per_type || 0);
    if (minPerType > 0) {
      const mappedDocs = docs.filter((d) => mappedTypes.includes(d.doc_type));
      const admissible = admissibleEvidenceDocs(mappedDocs, policy, product);
      if (admissible.length < minPerType) {
        add(
          strictEnforce ? "high" : "medium",
          "EVIDENCE_MIN_PER_TYPE",
          `证据数量不足：${t}`,
          `准入要求 ${minPerType} 份，当前仅 ${admissible.length} 份（doc_type=${mappedTypes.join(", ") || "n/a"}）。`,
          { checkpoint_id: cps.find((c) => (c.evidence_types || []).includes(t))?.checkpoint_id || null }
        );
      }
    }

    // Fallback mapping risk: evidence matched but no explicit mapping configured
    if (ok && !hasExplicitMappingForEvidenceType(t)) {
      add(
        "low",
        "MAPPING_FALLBACK_USED",
        `证据命中但缺少显式映射：${t}`,
        `当前通过 fallback（同名 doc_type）或其它默认方式命中；建议补齐 evidence_type_map 以降低集成不确定性。`,
        { checkpoint_id: cps.find((c) => (c.evidence_types || []).includes(t))?.checkpoint_id || null }
      );
    }
  }

  // Simple version sanity (demo): IFU version older than intended_use version
  const iu = docs.find((d) => d.doc_type === "intended_use");
  const ifu = docs.find((d) => d.doc_type === "if_u");
  if (iu && ifu && String(ifu.version) < String(iu.version)) {
    add(
      "medium",
      "VERSION_LAG",
      "IFU 版本可能滞后于产品概述/预期用途",
      `intended_use=${iu.doc_id}@${iu.version}，if_u=${ifu.doc_id}@${ifu.version}。建议核对是否存在未同步更新。`,
      { doc_id: ifu.doc_id }
    );
  }

  // Basic metadata quality
  for (const d of docs) {
    if (!d.anchor_hint || String(d.anchor_hint).trim().length < 2) {
      add(
        "medium",
        "ANCHOR_MISSING",
        `证据缺少锚点/定位信息：${d.doc_id}`,
        "建议为关键证据添加章节/页码/段落锚点，便于稽核回溯与复核。",
        { doc_id: d.doc_id }
      );
    }
    if (!d.version || String(d.version).trim().length < 1) {
      add(
        "medium",
        "VERSION_MISSING",
        `证据缺少版本：${d.doc_id}`,
        "建议补齐版本号（与受控文件版本一致），避免引用不明确。",
        { doc_id: d.doc_id }
      );
    }
    if (!d.excerpt || String(d.excerpt).trim().length < 8) {
      add(
        "low",
        "CONTENT_EMPTY",
        `证据内容为空/过短：${d.doc_id}`,
        "提示：RAG/审阅依赖可检索内容；若为空，通常表示解析失败或未上传关键页。",
        { doc_id: d.doc_id }
      );
    }
  }

  // Duplicate doc_id / suspicious duplicates
  const seen = new Set();
  const dups = new Set();
  for (const d of docs) {
    if (!d.doc_id) continue;
    if (seen.has(d.doc_id)) dups.add(d.doc_id);
    seen.add(d.doc_id);
  }
  if (dups.size > 0) {
    add(
      "high",
      "DOC_ID_DUPLICATE",
      "存在重复 doc_id（可能导致引用/审计混乱）",
      `doc_id=${Array.from(dups).join(", ")}`
    );
  }

  // Requirement governance guardrails
  const gov = state.req_gov[fw] || {};
  if (state.req_mode === "staged") {
    add(
      "medium",
      "REQBANK_STAGED_MODE",
      "当前为“待批准要求库”模式（预审）",
      `已批准=${gov.approved_version || "?"}，待批准=${gov.staged_version || "none"}。建议仅用于预审/准备，正式结论需切回“已批准”。`
    );
  }

  // Mapping validation: required evidence types must have mapping entries
  const mapping = currentTenantMapping();
  const map = mapping?.evidence_type_map || {};
  for (const t of Array.from(needTypes).sort()) {
    if (!map[t] || map[t].length === 0) {
      add(
        "medium",
        "MAPPING_MISSING",
        `租户映射缺少证据类型：${t}`,
        "建议在租户映射层配置该证据类型对应的 doc_type 别名，以融合不同公司的命名差异。"
      );
    }
  }

  // Mapping validation: mapping points to doc_type that doesn't exist in current package (integration check)
  for (const t of Array.from(needTypes).sort()) {
    const dts = map[t] || [];
    if (!Array.isArray(dts) || dts.length === 0) continue;
    const missing = dts.filter((dt) => !docTypesPresent.has(dt));
    if (missing.length === dts.length) {
      add(
        "low",
        "MAPPING_POINTS_TO_MISSING_DOCTYPE",
        `映射未命中当前资料包：${t}`,
        `映射 doc_type=${dts.join(", ")} 在当前资料包中都不存在；可能需要补齐资料或更新映射。`
      );
    }
  }

  // Mapping validation: doc_types in package that don't participate in mapping (integration risk)
  const mappedValues = new Set();
  for (const k of Object.keys(map)) for (const dt of map[k] || []) mappedValues.add(dt);
  const unmapped = docs
    .map((d) => d.doc_type)
    .filter((dt) => dt && !mappedValues.has(dt))
    .filter((v, i, arr) => arr.indexOf(v) === i)
    .sort();
  if (unmapped.length > 0) {
    add(
      "low",
      "DOCTYPE_UNMAPPED",
      "资料包存在未纳入租户映射的 doc_type",
      `doc_type=${unmapped.join(", ")}。提示：这类字段差异通常靠映射层/连接器适配。`
    );
  }

  state.scan_findings = findings;
  addAudit("evidence_scan_ran", {
    framework: fw,
    req_ver: reqVer,
    strict,
    findings: findings.length
  });
  setScanVisible(true);
  renderScan();
}

function getReqBankVersion() {
  const fw = state.selectedFramework?.id;
  const fallback = state.selectedReqVer || availableReqbankVersions()[0] || "v1";
  if (!fw) return fallback;

  const gov = state.req_gov[fw];
  if (!gov) return fallback;

  if (state.req_mode === "staged" && gov.staged_version) return gov.staged_version;
  return gov.approved_version || fallback;
}

function currentCheckpoints(versionOverride = null) {
  const fw = state.selectedFramework?.id;
  if (!fw) return [];
  const ver = versionOverride || getReqBankVersion();
  const at = reqbankVersionIndex(ver);
  return state.reqbank.checkpoints.filter((c) => c.frameworks.includes(fw) && reqbankVersionIndex(c.version_introduced) <= at);
}

function evidenceDocs() {
  const pkg = state.selectedPackage;
  if (!pkg || !Array.isArray(pkg.docs)) return [];
  return pkg.docs;
}

function approvedEvidenceDocs() {
  return evidenceDocs().filter((d) => d.status === "effective");
}

function approveAllEvidence() {
  for (const d of state.selectedPackage.docs) d.status = "effective";
  syncEvidenceOverrideFromSelectedPackage();
  addAudit("evidence_approved_all", { package_id: state.selectedPackage.package_id });
  renderEvidence();
}

function resetEvidenceFromSeed() {
  const seed = state.packages_seed.find((x) => x.package_id === state.selectedPackage.package_id);
  if (seed) state.selectedPackage.docs = deepClone(seed.docs);
}

function applyDemoDraftPolicy() {
  for (const d of state.selectedPackage.docs) if (!isDocControlDoc(d)) d.status = "draft";
}

function seedPackageById(packageId) {
  return state.packages_seed.find((x) => x.package_id === packageId) || null;
}

function buildSeedDocMap(packageId) {
  const seed = seedPackageById(packageId);
  const m = new Map();
  for (const d of seed?.docs || []) m.set(d.doc_id, d);
  return m;
}

function syncEvidenceOverrideFromSelectedPackage() {
  const pkg = state.selectedPackage;
  if (!pkg) return;
  const packageId = pkg.package_id;
  const seedMap = buildSeedDocMap(packageId);
  const currentDocs = pkg.docs || [];

  const status_by_doc_id = {};
  const edits_by_doc_id = {};
  const deleted_doc_ids = [];
  const local_docs = [];

  const currentById = new Map(currentDocs.map((d) => [d.doc_id, d]));
  for (const [docId, seedDoc] of seedMap.entries()) {
    if (!currentById.has(docId)) deleted_doc_ids.push(docId);
    else {
      const d = currentById.get(docId);
      if (String(d.status) !== String(seedDoc.status)) status_by_doc_id[docId] = d.status;
      const edits = {};
      if (String(d.title || "") !== String(seedDoc.title || "")) edits.title = d.title || "";
      if (String(d.doc_type || "") !== String(seedDoc.doc_type || "")) edits.doc_type = d.doc_type || "";
      if (String(d.version || "") !== String(seedDoc.version || "")) edits.version = d.version || "";
      if (String(d.anchor_hint || "") !== String(seedDoc.anchor_hint || "")) edits.anchor_hint = d.anchor_hint || "";
      if (Object.keys(edits).length > 0) edits_by_doc_id[docId] = edits;
    }
  }

  for (const d of currentDocs) {
    if (!d || !d.doc_id) continue;
    if (seedMap.has(d.doc_id)) continue;
    local_docs.push({
      doc_id: d.doc_id,
      title: d.title || d.doc_id,
      doc_type: d.doc_type || "unknown",
      version: d.version || "LOCAL.1",
      status: d.status || "draft",
      anchor_hint: d.anchor_hint || "local",
      evidence_type_hint: d.evidence_type_hint || null,
      content_location: d.content_location || (String(d.doc_id || "").startsWith("LOCAL-") ? "client" : undefined),
      source_filename: d.source_filename || null,
      source_bytes: typeof d.source_bytes === "number" ? d.source_bytes : null,
      content_sha256: d.content_sha256 || null,
      excerpt: String(d.excerpt || "").slice(0, 12000)
    });
  }

  const isEmpty =
    Object.keys(status_by_doc_id).length === 0 &&
    Object.keys(edits_by_doc_id).length === 0 &&
    deleted_doc_ids.length === 0 &&
    local_docs.length === 0;

  if (isEmpty) delete state.evidence_overrides[packageId];
  else {
    state.evidence_overrides[packageId] = {
      updated_at: nowIso(),
      status_by_doc_id,
      edits_by_doc_id,
      deleted_doc_ids,
      local_docs
    };
  }
}

function applyEvidenceOverridesToSelectedPackage() {
  const pkg = state.selectedPackage;
  if (!pkg) return;
  const ov = state.evidence_overrides?.[pkg.package_id];
  if (!ov) return;

  const deleted = new Set(Array.isArray(ov.deleted_doc_ids) ? ov.deleted_doc_ids : []);
  const statusBy = ov.status_by_doc_id || {};
  const editsBy = ov.edits_by_doc_id || {};

  let docs = (pkg.docs || []).filter((d) => !deleted.has(d.doc_id));
  for (const d of docs) {
    const st = statusBy[d.doc_id];
    if (st) d.status = st;
    const ed = editsBy[d.doc_id];
    if (ed) {
      if ("title" in ed) d.title = ed.title;
      if ("doc_type" in ed) d.doc_type = ed.doc_type;
      if ("version" in ed) d.version = ed.version;
      if ("anchor_hint" in ed) d.anchor_hint = ed.anchor_hint;
    }
  }

  const locals = Array.isArray(ov.local_docs) ? ov.local_docs : [];
  for (const ld of locals.slice().reverse()) {
    const doc = deepClone(ld);
    const desired = doc.doc_id;
    doc.doc_id = dedupeDocId(docs, doc.doc_id);
    if (doc.doc_id !== desired) doc.title = doc.title || doc.doc_id;
    docs.unshift(doc);
  }

  pkg.docs = docs;
}

function toggleEvidenceStatus(docId) {
  if (isReadOnlyRole()) {
    addAudit("evidence_status_toggle_blocked", { reason: "read_only", doc_id: docId });
    alert("当前角色为审计只读（auditor），不允许变更证据批准状态。");
    return;
  }
  const doc = evidenceDocs().find((d) => d.doc_id === docId);
  if (!doc) return;
  if (isDocControlDoc(doc)) {
    addAudit("evidence_status_toggle_blocked", { doc_id: doc.doc_id, doc_type: doc.doc_type });
    alert("当前版本中，文件控制程序（doc_control）默认视为有效受控，用于说明“受控引用”规则。");
    return;
  }
  const next = doc.status === "effective" ? "draft" : "effective";
  doc.status = next;
  syncEvidenceOverrideFromSelectedPackage();
  addAudit("evidence_status_toggled", { doc_id: doc.doc_id, status: doc.status });
  renderEvidence();
}

function findEvidenceForTypes(types) {
  const strict = $("strictMode").value === "strict";
  const docs = strict ? approvedEvidenceDocs() : evidenceDocs();
  const docTypes = new Set(mappedDocTypesForEvidenceTypes(types));
  return docs.filter((d) => docTypes.has(d.doc_type));
}

function evidenceDocsForCheckpoint(cp) {
  if (!cp) return [];
  const types = cp.evidence_types || [];
  const docTypes = new Set(mappedDocTypesForEvidenceTypes(types));
  return evidenceDocs().filter((d) => docTypes.has(d.doc_type));
}

function evidenceDetailWithAdmission(doc, policy, product) {
  const detail = docgenEvidenceDetail(doc, product || {});
  const admission = evidenceAdmissionStatus(doc, policy, product || {});
  return {
    ...detail,
    admission_ok: admission.ok,
    admission_issues: admission.issues.map((i) => i.label)
  };
}

function buildCheckpointEvidenceTrace(checkpointId) {
  const cp = currentCheckpoints().find((c) => c.checkpoint_id === checkpointId) || null;
  if (!cp) return null;
  const policy = ensureEvidencePolicy();
  const product = state.docgen?.product_meta || {};
  const docs = evidenceDocsForCheckpoint(cp);
  const details = docs.map((d) => evidenceDetailWithAdmission(d, policy, product));
  const admissible = details.filter((d) => d.admission_ok).length;
  const row = state.review?.coverage_rows?.find((r) => r.checkpoint_id === checkpointId) || null;
  return {
    checkpoint_id: cp.checkpoint_id,
    title: cp.title,
    severity: cp.severity,
    evidence_types: (cp.evidence_types || []).slice(),
    row_status: row?.status || null,
    row_reason: row?.reason || null,
    strict_mode: $("strictMode")?.value || "n/a",
    policy: policy,
    total_evidence: details.length,
    admissible_count: admissible,
    evidence: details
  };
}

function openCheckpointEvidenceTrace(checkpointId) {
  const trace = buildCheckpointEvidenceTrace(checkpointId);
  if (!trace) {
    alert("未找到检查点。");
    return;
  }
  const dlg = $("checkpointTraceDialog");
  const meta = $("checkpointTraceMeta");
  const list = $("checkpointTraceList");
  const pre = $("checkpointTraceText");
  if (!dlg || !meta || !list || !pre) return;

  meta.innerHTML = "";
  meta.appendChild(chip(`checkpoint: ${trace.checkpoint_id}`));
  meta.appendChild(chip(`severity: ${trace.severity}`));
  if (trace.row_status) meta.appendChild(chip(`status: ${trace.row_status}`));
  meta.appendChild(chip(`evidence: ${trace.admissible_count}/${trace.total_evidence}`));
  meta.appendChild(chip(`strict_mode: ${trace.strict_mode}`));
  if (trace.evidence_types.length > 0) meta.appendChild(chip(`types: ${trace.evidence_types.join(", ")}`));

  list.innerHTML = "";
  if (trace.evidence.length === 0) {
    const card = document.createElement("div");
    card.className = "card";
    card.textContent = "未找到匹配的证据文档。";
    list.appendChild(card);
  } else {
    for (const ev of trace.evidence) {
      const card = document.createElement("div");
      card.className = "card";
      const top = document.createElement("div");
      top.className = "cardTop";
      const title = document.createElement("div");
      title.className = "cardTitle";
      title.textContent = `${ev.doc_id} · ${ev.title || ev.doc_type || "证据"}`;
      const pillEl = document.createElement("div");
      pillEl.className = `pill ${ev.admission_ok ? "ok" : "bad"}`;
      pillEl.textContent = ev.admission_ok ? "准入OK" : "准入阻断";
      top.appendChild(title);
      top.appendChild(pillEl);
      card.appendChild(top);

      const body = document.createElement("div");
      body.className = "cardBody";
      const lines = [];
      lines.push(`doc_type=${ev.doc_type || "n/a"} · version=${ev.version || "n/a"} · status=${ev.status || "n/a"}`);
      lines.push(`anchor=${ev.anchor_hint || "n/a"} · effective=${ev.effective_status || "n/a"} · applicable=${ev.applicable_status || "n/a"}`);
      if (ev.content_status) lines.push(`content=${ev.content_status}`);
      if (!ev.admission_ok && ev.admission_issues.length > 0) lines.push(`准入问题：${ev.admission_issues.join("、")}`);
      body.textContent = lines.join("\n");
      card.appendChild(body);

      const act = document.createElement("div");
      act.className = "evRow";
      const btn = document.createElement("button");
      btn.className = "evBtn";
      btn.textContent = "打开证据";
      btn.addEventListener("click", () => openDoc(ev.doc_id));
      act.appendChild(btn);
      card.appendChild(act);

      list.appendChild(card);
    }
  }

  const lines = [];
  lines.push(`title: ${trace.title}`);
  if (trace.row_reason) lines.push(`reason: ${trace.row_reason}`);
  lines.push(`policy: ${evidencePolicySummary(trace.policy)}`);
  pre.textContent = lines.join("\n");
  dlg.showModal();
}

function clampNumber(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function riskScoreForRow(row) {
  const statusScore = { missing: 4, inconsistent: 3, uncertain: 2, covered: 1 };
  const severityScore = { high: 3, medium: 2, low: 1 };
  const s = statusScore[row.status] || 1;
  const v = severityScore[row.severity] || 1;
  return s * 10 + v;
}

function randomSampleRows(rows, size) {
  const copy = rows.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, size);
}

function parseAuditSampleSize() {
  const input = $("auditSampleSize");
  if (!input) return 6;
  const raw = parseInt(input.value, 10);
  const next = clampNumber(Number.isFinite(raw) ? raw : 6, 1, 50);
  input.value = String(next);
  return next;
}

function generateAuditSample() {
  if (!state.review) {
    alert("请先生成审阅结果。");
    return;
  }
  const mode = $("auditSampleMode")?.value || "risk";
  const size = parseAuditSampleSize();
  const allRows = state.review.coverage_rows || [];
  if (allRows.length === 0) {
    alert("暂无可抽样的检查点。");
    return;
  }

  let baseRows = applyMatrixFilters(allRows);
  if (baseRows.length === 0) baseRows = allRows.slice();

  let candidates = baseRows.slice();
  if (mode === "gaps") {
    const gaps = candidates.filter((r) => r.status !== "covered");
    candidates = gaps.length > 0 ? gaps : candidates;
  }

  let selected = [];
  if (mode === "random") {
    selected = randomSampleRows(candidates, size);
  } else {
    const ranked = candidates
      .map((r) => ({ r, score: riskScoreForRow(r) + Math.random() }))
      .sort((a, b) => b.score - a.score);
    selected = ranked.slice(0, size).map((x) => x.r);
  }

  const items = selected.map((r) => {
    const trace = buildCheckpointEvidenceTrace(r.checkpoint_id);
    return {
      checkpoint_id: r.checkpoint_id,
      title: r.title,
      severity: r.severity,
      status: r.status,
      reason: r.reason || null,
      evidence_count: (r.evidence || []).length,
      evidence_ids: (r.evidence || []).map((e) => e.doc_id).slice(0, 5),
      trace
    };
  });

  state.audit_sample = {
    sample_id: `audit_${Date.now().toString(16)}_${Math.random().toString(16).slice(2, 6)}`,
    generated_at: nowIso(),
    mode,
    size,
    total_rows: allRows.length,
    base_rows: baseRows.length,
    filters: { ...state.matrix_filters },
    selected: items
  };
  addAudit("audit_sample_generated", { mode, size, selected: items.length, base_rows: baseRows.length });
  if (!isReadOnlyRole()) saveTenantState();
  renderAuditSample();
}

function renderAuditSample() {
  const list = $("auditSampleList");
  const pre = $("auditSampleText");
  if (!list || !pre) return;
  list.innerHTML = "";

  if (!state.review) {
    pre.textContent = "请先生成审阅结果。";
    return;
  }

  const sample = state.audit_sample;
  if (!sample) {
    pre.textContent = "尚未生成抽样。";
    return;
  }

  const lines = [];
  lines.push(`sample_id: ${sample.sample_id}`);
  lines.push(`generated_at: ${sample.generated_at}`);
  lines.push(`mode: ${sample.mode}`);
  lines.push(`rows: ${sample.selected.length}/${sample.base_rows} (total=${sample.total_rows})`);
  const filters = sample.filters || {};
  const q = String(filters.query || "").trim();
  lines.push(
    `filters: status=${filters.status || "all"} severity=${filters.severity || "all"} only_gaps=${filters.onlyGaps || "no"} query=${q || "n/a"}`
  );
  pre.textContent = lines.join("\n");

  if (sample.selected.length === 0) {
    const card = document.createElement("div");
    card.className = "card";
    card.textContent = "抽样结果为空。";
    list.appendChild(card);
    return;
  }

  for (const item of sample.selected) {
    const card = document.createElement("div");
    card.className = "card";

    const top = document.createElement("div");
    top.className = "cardTop";

    const title = document.createElement("div");
    title.className = "cardTitle";
    title.textContent = `${item.checkpoint_id} · ${item.title}`;

    const pill = document.createElement("div");
    const pillClass =
      item.status === "covered" ? "ok" : item.status === "uncertain" ? "warn" : item.status === "missing" ? "bad" : "bad";
    pill.className = `pill ${pillClass}`;
    pill.textContent = `${item.status} · ${item.severity}`;

    top.appendChild(title);
    top.appendChild(pill);
    card.appendChild(top);

    const body = document.createElement("div");
    body.className = "cardBody";
    const trace = item.trace || buildCheckpointEvidenceTrace(item.checkpoint_id);
    const evSummary = trace ? `${trace.admissible_count}/${trace.total_evidence}` : `${item.evidence_count || 0}`;
    const linesBody = [];
    if (item.reason) linesBody.push(`reason: ${item.reason}`);
    linesBody.push(`evidence: ${evSummary}`);
    if (item.evidence_ids && item.evidence_ids.length > 0) linesBody.push(`evidence_ids: ${item.evidence_ids.join("、")}`);
    body.textContent = linesBody.join("\n");
    card.appendChild(body);

    const act = document.createElement("div");
    act.className = "evRow";
    const reqBtn = document.createElement("button");
    reqBtn.className = "evBtn";
    reqBtn.textContent = "查看检查点";
    reqBtn.addEventListener("click", () => openRequirement(item.checkpoint_id));
    act.appendChild(reqBtn);

    const traceBtn = document.createElement("button");
    traceBtn.className = "evBtn";
    traceBtn.textContent = "证据链";
    traceBtn.addEventListener("click", () => openCheckpointEvidenceTrace(item.checkpoint_id));
    act.appendChild(traceBtn);
    card.appendChild(act);

    list.appendChild(card);
  }
}

function exportAuditSample() {
  const sample = state.audit_sample;
  if (!sample) {
    alert("暂无抽样结果。");
    return;
  }
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const fw = state.review?.framework?.id || state.selectedFramework?.id || "n/a";
  const payload = { ...sample, exported_at: nowIso() };
  downloadText(`audit-sample_${tid}_${fw}_${Date.now()}.json`, JSON.stringify(payload, null, 2), "application/json");
  addAudit("audit_sample_exported", { sample_id: sample.sample_id, rows: sample.selected.length, tenant_id: tid });
}

function buildCoverageMatrix() {
  const strict = $("strictMode").value === "strict";
  const cps = currentCheckpoints();
  const rows = [];
  const gaps = [];

  for (const cp of cps) {
    const evidence = findEvidenceForTypes(cp.evidence_types);
    const hasApprovedEvidence = evidence.some((d) => d.status === "effective");

    let status = "covered";
    if (evidence.length === 0) status = strict ? "missing" : "uncertain";
    else if (!hasApprovedEvidence && strict) status = "missing";

    let reason = null;
    if (status === "covered") {
      const check = evaluateCheckpointHeuristic(cp, evidence);
      if (check && check.status && check.status !== "covered") {
        status = check.status;
        reason = check.reason || null;
      }
    } else {
      reason = status === "missing" ? "缺少可用于结论的受控证据。" : "证据不足，结论不确定。";
    }

    const evidenceRefs = evidence.slice(0, 3).map((d) => ({
      doc_id: d.doc_id,
      title: d.title,
      doc_type: d.doc_type,
      version: d.version,
      status: d.status,
      anchor_hint: d.anchor_hint
    }));

    rows.push({
      checkpoint_id: cp.checkpoint_id,
      title: cp.title,
      severity: cp.severity,
      status,
      reason,
      evidence: evidenceRefs
    });

    if (status !== "covered") {
      gaps.push({
        checkpoint_id: cp.checkpoint_id,
        title: cp.title,
        severity: cp.severity,
        status,
        reason,
        suggestion: buildSuggestion(cp, reason)
      });
    }
  }

  return { rows, gaps };
}

function getReqBankVersionForFramework(frameworkId) {
  const fwObj = state.frameworks.find((f) => f.id === frameworkId);
  if (!fwObj) return null;
  const fallback = availableReqbankVersions()[0] || null;
  const gov = state.req_gov?.[frameworkId] || null;
  if (gov) {
    if (state.req_mode === "staged" && gov.staged_version) return gov.staged_version;
    return gov.approved_version || gov.staged_version || fallback;
  }
  return fallback;
}

function currentCheckpointsForFramework(frameworkId, versionOverride = null) {
  const ver = versionOverride || getReqBankVersionForFramework(frameworkId);
  if (!ver) return [];
  const at = reqbankVersionIndex(ver);
  return state.reqbank.checkpoints.filter((c) => c.frameworks.includes(frameworkId) && reqbankVersionIndex(c.version_introduced) <= at);
}

function buildCoverageMatrixForFramework(frameworkId) {
  const strict = $("strictMode").value === "strict";
  const cps = currentCheckpointsForFramework(frameworkId);
  const rows = [];
  const gaps = [];

  for (const cp of cps) {
    const evidence = findEvidenceForTypes(cp.evidence_types);
    const hasApprovedEvidence = evidence.some((d) => d.status === "effective");

    let status = "covered";
    if (evidence.length === 0) status = strict ? "missing" : "uncertain";
    else if (!hasApprovedEvidence && strict) status = "missing";

    let reason = null;
    if (status === "covered") {
      const check = evaluateCheckpointHeuristic(cp, evidence);
      if (check && check.status && check.status !== "covered") {
        status = check.status;
        reason = check.reason || null;
      }
    } else {
      reason = status === "missing" ? "缺少可用于结论的受控证据。" : "证据不足，结论不确定。";
    }

    rows.push({
      checkpoint_id: cp.checkpoint_id,
      title: cp.title,
      severity: cp.severity,
      status,
      reason
    });

    if (status !== "covered") {
      gaps.push({
        checkpoint_id: cp.checkpoint_id,
        title: cp.title,
        severity: cp.severity,
        status,
        reason
      });
    }
  }

  return { rows, gaps };
}

function summarizeCoverageRows(rows) {
  const sum = { total: 0, covered: 0, missing: 0, uncertain: 0, inconsistent: 0, gaps: 0 };
  for (const r of rows || []) {
    sum.total++;
    if (r.status && r.status in sum) sum[r.status]++;
    if (r.status !== "covered") sum.gaps++;
  }
  return sum;
}

function openRegCompareDialog(result) {
  const dlg = $("regCompareDialog");
  const pre = $("regCompareText");
  if (!dlg || !pre) return;
  const r = result || {};
  const lines = [];
  const tenant = r.tenant?.tenant_id ? `${r.tenant.tenant_id} (${r.tenant.name || ""})` : "n/a";
  const pkg = r.package?.id ? `${r.package.id} (${r.package.version || ""})` : "n/a";
  lines.push(`tenant=${tenant}`);
  lines.push(`package=${pkg}`);
  lines.push(`req_mode=${r.req_mode || "n/a"}  strict_mode=${r.strict_mode || "n/a"}`);
  lines.push("");

  const reports = r.reports || {};
  for (const fwId of ["nmpa_demo", "fda_demo", "eu_mdr_demo"]) {
    const rep = reports[fwId];
    if (!rep) continue;
    const s = rep.summary || {};
    lines.push(`== ${rep.framework?.name || fwId} ==`);
    lines.push(`req_ver=${rep.req_ver || "n/a"}  total=${s.total || 0}  gaps=${s.gaps || 0}  missing=${s.missing || 0}  uncertain=${s.uncertain || 0}  inconsistent=${s.inconsistent || 0}`);
    if (Array.isArray(rep.top_gaps) && rep.top_gaps.length > 0) {
      lines.push("top_gaps:");
      for (const g of rep.top_gaps.slice(0, 8)) lines.push(`- ${g.checkpoint_id} [${g.status}/${g.severity}] ${g.title}`);
    } else {
      lines.push("top_gaps: none");
    }
    lines.push("");
  }

  if (Array.isArray(r.diff) && r.diff.length > 0) {
    lines.push("differences (first 20):");
    for (const d of r.diff.slice(0, 20)) {
      const a = d.status?.nmpa_demo || "n/a";
      const b = d.status?.fda_demo || "n/a";
      const c = d.status?.eu_mdr_demo || "n/a";
      lines.push(`- ${d.checkpoint_id}  nmpa=${a} fda=${b} ce=${c}  ${d.title || ""}`);
    }
    lines.push("");
  }

  lines.push("--- raw json ---");
  lines.push(JSON.stringify(r, null, 2));

  pre.textContent = lines.join("\n");
  dlg.showModal();
}

function compareRegFrameworks() {
  const fwIds = ["nmpa_demo", "fda_demo", "eu_mdr_demo"];
  if (!state.reqbank || !Array.isArray(state.reqbank.checkpoints)) {
    alert("要求库未加载完成，无法对比。");
    return;
  }
  const pkg = state.selectedPackage;
  if (!pkg) return;

  const reports = {};
  const matrices = {};
  for (const id of fwIds) {
    const fwObj = state.frameworks.find((f) => f.id === id);
    if (!fwObj) continue;
    const { rows, gaps } = buildCoverageMatrixForFramework(id);
    matrices[id] = { rows, rowById: new Map((rows || []).map((r) => [r.checkpoint_id, r])) };
    reports[id] = {
      framework: { id, name: fwObj.name },
      req_ver: getReqBankVersionForFramework(id),
      summary: summarizeCoverageRows(rows),
      top_gaps: gaps.slice(0, 12)
    };
  }

  const allIds = new Set();
  for (const fwId of Object.keys(reports)) {
    for (const r of matrices[fwId]?.rows || []) allIds.add(r.checkpoint_id);
  }

  const diff = [];
  for (const cid of Array.from(allIds).sort()) {
    const row = { checkpoint_id: cid, status: {} };
    let any = null;
    let differs = false;
    let title = null;
    for (const fwId of fwIds) {
      const r = matrices[fwId]?.rowById?.get(cid) || null;
      row.status[fwId] = r?.status || "n/a";
      if (r?.title && !title) title = r.title;
      const s = row.status[fwId];
      if (s !== "n/a") {
        if (any === null) any = s;
        else if (any !== s) differs = true;
      }
    }
    if (differs) diff.push({ checkpoint_id: cid, title, status: row.status });
  }

  addAudit("reg_frameworks_compared", { pkg: pkg.package_id, strict: $("strictMode").value, frameworks: fwIds });
  openRegCompareDialog({
    tenant: state.selectedTenant ? { tenant_id: state.selectedTenant.tenant_id, name: state.selectedTenant.name } : null,
    package: { id: pkg.package_id, name: pkg.name, version: pkg.version },
    req_mode: state.req_mode,
    strict_mode: $("strictMode").value,
    reports,
    diff: diff.slice(0, 40)
  });
}

function ensureEvaluationState() {
  if (!state.evaluation || typeof state.evaluation !== "object") state.evaluation = defaultEvaluationState();
  if (!Array.isArray(state.evaluation.golden_sets)) state.evaluation.golden_sets = [];
  if (!state.evaluation.prefs || typeof state.evaluation.prefs !== "object") {
    state.evaluation.prefs = { selected_set_id: null, selected_case_id: null };
  }
  return state.evaluation;
}

function evaluationSetLabel(set) {
  const name = set?.name || set?.set_id || "golden-set";
  const count = Array.isArray(set?.cases) ? set.cases.length : 0;
  return `${name}（${count}）`;
}

function selectedEvaluationSet() {
  const ev = ensureEvaluationState();
  const sets = ev.golden_sets || [];
  if (sets.length === 0) return null;
  const pref = ev.prefs?.selected_set_id;
  let current = pref ? sets.find((s) => s.set_id === pref) : null;
  if (!current) current = sets[0];
  if (current && ev.prefs.selected_set_id !== current.set_id) {
    ev.prefs.selected_set_id = current.set_id;
    saveTenantState();
  }
  return current;
}

function selectedEvaluationCase(set) {
  const ev = ensureEvaluationState();
  const cases = Array.isArray(set?.cases) ? set.cases : [];
  if (cases.length === 0) return null;
  const preferId = ev.prefs?.selected_case_id;
  let current = preferId ? cases.find((c) => c.case_id === preferId) : null;
  const pkgId = state.review?.evidence_package?.id || state.selectedPackage?.package_id || null;
  if (!current && pkgId) current = cases.find((c) => c.case_id === pkgId) || null;
  if (!current) current = cases[0];
  if (current && ev.prefs.selected_case_id !== current.case_id) {
    ev.prefs.selected_case_id = current.case_id;
    saveTenantState();
  }
  return current;
}

function renderEvaluationSummary(set, caseData, report) {
  const pre = $("evalText");
  if (!pre) return;
  const lines = [];
  if (!set) {
    lines.push("暂无黄金集。请先“保存当前审阅为黄金集”或导入黄金集 JSON。");
    pre.textContent = lines.join("\n");
    return;
  }
  lines.push(`golden_set=${set.set_id || "n/a"}  name=${set.name || "n/a"}`);
  lines.push(`cases=${Array.isArray(set.cases) ? set.cases.length : 0}`);
  if (caseData) lines.push(`case=${caseData.case_id || "n/a"}  label=${caseData.label || "n/a"}`);
  if (caseData?.scope) lines.push(`scope=${caseData.scope}`);
  lines.push("");

  const reportMatch = report && report.set_id === set.set_id && report.case_id === caseData?.case_id;
  if (report && !reportMatch) {
    lines.push("提示：当前选择与上次评测报告不一致，请重新运行评测。");
    lines.push("");
  }

  if (report && reportMatch) {
    const m = report.metrics || {};
    lines.push(`recall=${m.recall ?? "n/a"}  mismatch=${m.mismatch_total ?? "n/a"}  missing=${m.missing_total ?? "n/a"}  extra=${m.extra_in_review ?? "n/a"}`);
    if (Number.isFinite(m.evidence_match_rate)) {
      lines.push(`evidence_match_rate=${m.evidence_match_rate}  evidence_expected=${m.evidence_expected ?? 0}`);
    }
    if (report.by_status) {
      lines.push("");
      lines.push("by_status:");
      for (const [k, v] of Object.entries(report.by_status)) {
        lines.push(`- ${k}: expected=${v.expected} matched=${v.matched} recall=${v.recall}`);
      }
    }
    if (Array.isArray(report.mismatches) && report.mismatches.length > 0) {
      lines.push("");
      lines.push(`mismatches (first ${Math.min(10, report.mismatches.length)}):`);
      for (const item of report.mismatches.slice(0, 10)) {
        lines.push(`- ${item.checkpoint_id} expected=${item.expected} actual=${item.actual}`);
      }
    }
    if (Array.isArray(report.evidence_misses) && report.evidence_misses.length > 0) {
      lines.push("");
      lines.push(`evidence_misses (first ${Math.min(6, report.evidence_misses.length)}):`);
      for (const item of report.evidence_misses.slice(0, 6)) {
        lines.push(`- ${item.checkpoint_id} expected=${item.expected.join(", ")}`);
      }
    }
  } else {
    lines.push("暂无评测报告。请选择样本后点击“运行评测”。");
  }

  pre.textContent = lines.join("\n");
}

function renderEvaluation() {
  const ev = ensureEvaluationState();
  const setSel = $("evalGoldenSelect");
  const caseSel = $("evalCaseSelect");
  if (!setSel || !caseSel) return;

  const sets = ev.golden_sets || [];
  setSel.innerHTML = "";
  if (sets.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "暂无黄金集";
    setSel.appendChild(opt);
  } else {
    for (const s of sets) {
      const opt = document.createElement("option");
      opt.value = s.set_id || "";
      opt.textContent = evaluationSetLabel(s);
      setSel.appendChild(opt);
    }
  }

  const selectedSet = selectedEvaluationSet();
  setSel.value = selectedSet?.set_id || "";

  const cases = Array.isArray(selectedSet?.cases) ? selectedSet.cases : [];
  caseSel.innerHTML = "";
  if (cases.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "无样本";
    caseSel.appendChild(opt);
  } else {
    for (const c of cases) {
      const opt = document.createElement("option");
      opt.value = c.case_id || "";
      opt.textContent = c.label || c.case_id || "case";
      caseSel.appendChild(opt);
    }
  }

  const selectedCase = selectedEvaluationCase(selectedSet);
  caseSel.value = selectedCase?.case_id || "";

  renderEvaluationSummary(selectedSet, selectedCase, ev.last_report || null);
}

async function createGoldenSetFromReview() {
  if (!state.review) {
    alert("请先生成审阅结果。");
    return;
  }
  const name = prompt("黄金集名称", `黄金集-${new Date().toLocaleDateString()}`) || `黄金集-${new Date().toLocaleDateString()}`;
  const pkgId = state.review.evidence_package?.id || state.selectedPackage?.package_id || "case";
  const caseId = pkgId;
  const rows = state.review.coverage_rows || [];
  const expected = { covered: [], missing: [], uncertain: [], inconsistent: [] };
  const expectedEvidence = {};
  for (const r of rows) {
    if (expected[r.status]) expected[r.status].push(r.checkpoint_id);
    if (Array.isArray(r.evidence) && r.evidence.length > 0) {
      expectedEvidence[r.checkpoint_id] = r.evidence.map((e) => (e.version ? `${e.doc_id}@${e.version}` : e.doc_id));
    }
  }
  const mapping = currentTenantMapping();
  const mappingHash = mapping ? await sha256Hex(JSON.stringify(mapping)) : null;

  const set = {
    set_id: `golden_${Date.now().toString(16)}_${Math.random().toString(16).slice(2, 6)}`,
    name,
    created_at: nowIso(),
    updated_at: nowIso(),
    meta: {
      tenant_id: state.selectedTenant?.tenant_id || null,
      framework_id: state.review.framework?.id || state.selectedFramework?.id || null,
      req_version: state.review.requirement_bank?.version || getReqBankVersion(),
      req_mode: state.review.requirement_bank_mode || state.req_mode,
      strict_mode: $("strictMode")?.value || null,
      mapping_sha256: mappingHash ? shortHash(mappingHash) : null,
      reqbank_integrity: state.reqbank_integrity ? shortHash(state.reqbank_integrity) : null,
      llm_mode: api.llm_mode || null,
      llm_model: api.llm_model || null
    },
    cases: [
      {
        case_id: caseId,
        label: state.review.evidence_package?.name || state.selectedPackage?.name || caseId,
        scope: "all",
        expected,
        expected_evidence: expectedEvidence
      }
    ]
  };

  const ev = ensureEvaluationState();
  ev.golden_sets.unshift(set);
  ev.prefs.selected_set_id = set.set_id;
  ev.prefs.selected_case_id = caseId;
  saveTenantState();
  addAudit("evaluation_golden_created", { set_id: set.set_id, case_id: caseId });
  renderEvaluation();
  alert("已保存当前审阅为黄金集。");
}

function normalizeGoldenSet(raw) {
  if (!raw || typeof raw !== "object") return null;
  const set_id = String(raw.set_id || `golden_${Date.now().toString(16)}_${Math.random().toString(16).slice(2, 6)}`).trim();
  const name = String(raw.name || set_id).trim();
  const cases = Array.isArray(raw.cases) ? raw.cases : [];
  const cleanCases = [];
  for (const c of cases) {
    if (!c || typeof c !== "object") continue;
    const case_id = String(c.case_id || "").trim();
    if (!case_id) continue;
    cleanCases.push({
      case_id,
      label: String(c.label || case_id),
      scope: c.scope || "all",
      expected: c.expected || { covered: [], missing: [], uncertain: [], inconsistent: [] },
      expected_evidence: c.expected_evidence || {}
    });
  }
  return {
    set_id,
    name,
    created_at: raw.created_at || nowIso(),
    updated_at: nowIso(),
    meta: raw.meta || {},
    cases: cleanCases
  };
}

async function importGoldenSetFromFile(file) {
  const text = await file.text();
  const json = JSON.parse(text);
  const sets = Array.isArray(json) ? json : Array.isArray(json?.sets) ? json.sets : [json];
  const ev = ensureEvaluationState();
  let imported = 0;
  for (const raw of sets) {
    const set = normalizeGoldenSet(raw);
    if (!set) continue;
    if (ev.golden_sets.some((s) => s.set_id === set.set_id)) {
      set.set_id = `${set.set_id}_${Math.random().toString(16).slice(2, 5)}`;
    }
    ev.golden_sets.unshift(set);
    imported++;
  }
  saveTenantState();
  addAudit("evaluation_golden_imported", { count: imported });
  renderEvaluation();
  alert(`已导入 ${imported} 个黄金集。`);
}

function exportGoldenSet() {
  const set = selectedEvaluationSet();
  if (!set) {
    alert("暂无可导出的黄金集。");
    return;
  }
  downloadText(`golden-set_${set.set_id}_${Date.now()}.json`, JSON.stringify(set, null, 2), "application/json");
  addAudit("evaluation_golden_exported", { set_id: set.set_id });
}

function buildEvaluationReport(review, set, caseData) {
  const statusKeys = ["covered", "missing", "uncertain", "inconsistent"];
  const expected = caseData?.expected || {};
  const expectedMap = new Map();
  const byStatus = {};
  for (const k of statusKeys) {
    const ids = Array.isArray(expected[k]) ? expected[k].map((x) => String(x || "").trim()).filter(Boolean) : [];
    const uniq = Array.from(new Set(ids));
    byStatus[k] = { expected: uniq.length, matched: 0, missing: 0, mismatched: 0, recall: 0 };
    for (const id of uniq) expectedMap.set(id, k);
  }

  const rows = Array.isArray(review?.coverage_rows) ? review.coverage_rows : [];
  const actualStatus = new Map();
  const rowById = new Map();
  for (const r of rows) {
    const id = String(r.checkpoint_id || "").trim();
    if (!id) continue;
    actualStatus.set(id, r.status);
    rowById.set(id, r);
  }

  const mismatches = [];
  const missing = [];
  for (const [id, expStatus] of expectedMap.entries()) {
    const actual = actualStatus.get(id);
    if (!actual) {
      byStatus[expStatus].missing++;
      missing.push({ checkpoint_id: id, expected: expStatus, actual: "not_found" });
      continue;
    }
    if (actual === expStatus) {
      byStatus[expStatus].matched++;
    } else {
      byStatus[expStatus].mismatched++;
      mismatches.push({ checkpoint_id: id, expected: expStatus, actual });
    }
  }

  let expectedTotal = 0;
  let matchedTotal = 0;
  let missingTotal = 0;
  let mismatchTotal = 0;
  for (const k of statusKeys) {
    expectedTotal += byStatus[k].expected;
    matchedTotal += byStatus[k].matched;
    missingTotal += byStatus[k].missing;
    mismatchTotal += byStatus[k].mismatched;
    byStatus[k].recall = byStatus[k].expected > 0 ? Number((byStatus[k].matched / byStatus[k].expected).toFixed(3)) : null;
  }

  const scope = caseData?.scope || "all";
  let extraInReview = 0;
  if (scope === "all") {
    for (const id of actualStatus.keys()) {
      if (!expectedMap.has(id)) extraInReview++;
    }
  }

  const expectedEvidence = caseData?.expected_evidence || {};
  let evidenceExpected = 0;
  let evidenceMatched = 0;
  const evidenceMisses = [];
  for (const [cid, expectedList] of Object.entries(expectedEvidence)) {
    const exp = Array.isArray(expectedList) ? expectedList.map((x) => String(x || "").trim()).filter(Boolean) : [];
    if (exp.length === 0) continue;
    evidenceExpected++;
    const row = rowById.get(cid);
    const actualList = Array.isArray(row?.evidence)
      ? row.evidence.map((e) => (e.version ? `${e.doc_id}@${e.version}` : e.doc_id))
      : [];
    const match = exp.some((e) => actualList.includes(e) || actualList.includes(e.split("@")[0]));
    if (match) evidenceMatched++;
    else evidenceMisses.push({ checkpoint_id: cid, expected: exp });
  }
  const evidenceRate = evidenceExpected > 0 ? Number((evidenceMatched / evidenceExpected).toFixed(3)) : null;

  return {
    report_id: `eval_${Date.now().toString(16)}_${Math.random().toString(16).slice(2, 5)}`,
    generated_at: nowIso(),
    set_id: set?.set_id || null,
    set_name: set?.name || null,
    case_id: caseData?.case_id || null,
    case_label: caseData?.label || null,
    framework_id: review?.framework?.id || null,
    req_version: review?.requirement_bank?.version || null,
    req_mode: review?.requirement_bank_mode || null,
    strict_mode: $("strictMode")?.value || null,
    metrics: {
      expected_total: expectedTotal,
      matched_total: matchedTotal,
      mismatch_total: mismatchTotal,
      missing_total: missingTotal,
      recall: expectedTotal > 0 ? Number((matchedTotal / expectedTotal).toFixed(3)) : null,
      extra_in_review: extraInReview,
      evidence_expected: evidenceExpected,
      evidence_matched: evidenceMatched,
      evidence_match_rate: evidenceRate
    },
    by_status: byStatus,
    mismatches: mismatches.slice(0, 60),
    missing: missing.slice(0, 60),
    evidence_misses: evidenceMisses.slice(0, 40)
  };
}

function runEvaluation() {
  if (!state.review) {
    alert("请先生成审阅结果。");
    return;
  }
  const set = selectedEvaluationSet();
  if (!set) {
    alert("暂无黄金集，请先导入或创建。");
    return;
  }
  const caseData = selectedEvaluationCase(set);
  if (!caseData) {
    alert("当前黄金集缺少样本。");
    return;
  }
  const report = buildEvaluationReport(state.review, set, caseData);
  const ev = ensureEvaluationState();
  ev.last_report = report;
  saveTenantState();
  addAudit("evaluation_run", { set_id: set.set_id, case_id: caseData.case_id, recall: report.metrics.recall });
  renderEvaluation();
}

function exportEvaluationReport() {
  const ev = ensureEvaluationState();
  if (!ev.last_report) {
    alert("暂无评测报告，请先运行评测。");
    return;
  }
  downloadText(`evaluation_report_${Date.now()}.json`, JSON.stringify(ev.last_report, null, 2), "application/json");
  addAudit("evaluation_report_exported", { report_id: ev.last_report.report_id });
}

function ensureActionItemsFromGaps(gaps) {
  const now = nowIso();
  const existing = new Map(state.action_items.map((a) => [a.checkpoint_id, a]));
  const gapIds = new Set(gaps.map((g) => g.checkpoint_id));

  for (const g of gaps) {
    if (existing.has(g.checkpoint_id)) {
      const a = existing.get(g.checkpoint_id);
      a.last_seen_gap_at = now;
      a.severity = g.severity;
      a.title = g.title;
      a.status = a.status || "open";
      a.suggested = a.suggested || { evidence_types: inferEvidenceTypesForCheckpoint(g.checkpoint_id) };
      continue;
    }

    const owner_role = g.severity === "high" ? "qa_manager" : "ra_manager";
    state.action_items.push({
      action_id: `act_${Math.random().toString(16).slice(2)}`,
      checkpoint_id: g.checkpoint_id,
      title: g.title,
      severity: g.severity,
      status: "open",
      owner_role,
      notes: "",
      suggested: { evidence_types: inferEvidenceTypesForCheckpoint(g.checkpoint_id) },
      created_at: now,
      updated_at: now,
      last_seen_gap_at: now
    });
  }

  // Auto-resolve items that are no longer gaps (soft close).
  for (const a of state.action_items) {
    if (!a) continue;
    if (gapIds.has(a.checkpoint_id)) continue;
    if (a.status === "done") continue;
    a.status = "done";
    a.auto_resolved_at = now;
    a.updated_at = now;
  }

  addAudit("action_items_synced", { gaps: gaps.length, total: state.action_items.length });
}

function inferEvidenceTypesForCheckpoint(checkpointId) {
  const ver = getReqBankVersion();
  const fw = state.selectedFramework.id;
  const cp = state.reqbank.checkpoints.find(
    (c) => c.checkpoint_id === checkpointId && c.frameworks.includes(fw) && c.version_introduced <= ver
  );
  return (cp?.evidence_types || []).slice();
}

function buildSuggestion(cp, reason) {
  const needs = cp.evidence_types.join(", ");
  const r = reason ? `原因：${reason} ` : "";
  return `${r}建议补充/更新证据类型：${needs}；并确保文件已批准入库后再生成结论。`;
}

function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function includesAny(text, needles) {
  const t = normalizeText(text);
  for (const n of needles) if (t.includes(normalizeText(n))) return true;
  return false;
}

function evaluateCheckpointHeuristic(cp, evidenceDocsForCp) {
  // Demo heuristics: highlight “has evidence but inconsistent/needs fix”.
  // This is not a legal pass/fail judgement.
  const docsByType = new Map();
  for (const d of evidenceDocsForCp) {
    if (!docsByType.has(d.doc_type)) docsByType.set(d.doc_type, []);
    docsByType.get(d.doc_type).push(d);
  }

  if (cp.checkpoint_id === "CHK-001") {
    const iu = (docsByType.get("intended_use") || [])[0];
    const ifu = (docsByType.get("if_u") || [])[0];
    const iuTxt = iu?.excerpt || "";
    const ifuTxt = ifu?.excerpt || "";

    if (includesAny(ifuTxt, ["长期植入"]) && !includesAny(iuTxt, ["长期植入"])) {
      return { status: "inconsistent", reason: "IFU 出现“长期植入”声明，但产品概述/预期用途未对齐。" };
    }
  }

  if (cp.checkpoint_id === "CHK-005") {
    const vv = (docsByType.get("vv_report") || [])[0];
    const iu = findEvidenceForTypes(["intended_use"])[0];
    const vvTxt = vv?.excerpt || "";
    const iuTxt = iu?.excerpt || "";

    const perfNeedles = [];
    if (includesAny(iuTxt, ["扭矩"])) perfNeedles.push("扭矩");
    if (includesAny(iuTxt, ["通过性"])) perfNeedles.push("通过性");
    if (includesAny(iuTxt, ["流量"])) perfNeedles.push("流量");
    if (includesAny(iuTxt, ["报警"])) perfNeedles.push("报警");

    const missing = perfNeedles.filter((k) => !includesAny(vvTxt, [k]));
    if (missing.length > 0) {
      return { status: "inconsistent", reason: `关键性能声明与验证报告的表述可能未对齐：缺少 ${missing.join(", ")}。` };
    }
  }

  if (cp.checkpoint_id === "CHK-006") {
    const sw = (docsByType.get("software_doc") || [])[0];
    const txt = sw?.excerpt || "";
    if (!includesAny(txt, ["影响", "验证", "覆盖", "范围"])) {
      return { status: "inconsistent", reason: "软件变更条目未体现影响分析与验证覆盖范围的对应关系（内置规则）。" };
    }
  }

  if (cp.checkpoint_id === "CHK-003") {
    const ifu = (docsByType.get("if_u") || [])[0];
    const lbl = (docsByType.get("labeling") || [])[0];
    const ifuTxt = ifu?.excerpt || "";
    const lblTxt = lbl?.excerpt || "";
    const ifuUdi = includesAny(ifuTxt, ["udi", "追溯", "唯一标识"]);
    const lblUdi = includesAny(lblTxt, ["udi", "追溯", "唯一标识"]);
    if (ifuUdi !== lblUdi) {
      return { status: "inconsistent", reason: "IFU 与标签对 UDI/追溯信息的表述可能未对齐（内置规则）。" };
    }
  }

  return null;
}

function evidencePolicySummary(policy) {
  if (!policy) return "证据准入策略：未配置。";
  const yn = (v) => (v ? "是" : "否");
  const lines = [];
  lines.push(
    `准入条件：状态=${yn(policy.require_effective_status)}，锚点=${yn(policy.require_anchor)}，版本=${yn(
      policy.require_version
    )}，有效期=${yn(policy.require_effective_date)}，适用=${yn(policy.require_applicable)}，内容=${yn(policy.require_content)}`
  );
  lines.push(`每类证据最少份数：${Number(policy.min_docs_per_type || 0)}`);
  lines.push(`严格模式阻断：${yn(policy.strict_enforce)}`);
  return lines.join("\n");
}

function renderEvidencePolicy() {
  const policy = ensureEvidencePolicy();
  if ($("evPolicyRequireStatus")) $("evPolicyRequireStatus").checked = !!policy.require_effective_status;
  if ($("evPolicyRequireAnchor")) $("evPolicyRequireAnchor").checked = !!policy.require_anchor;
  if ($("evPolicyRequireVersion")) $("evPolicyRequireVersion").checked = !!policy.require_version;
  if ($("evPolicyRequireEffectiveDate")) $("evPolicyRequireEffectiveDate").checked = !!policy.require_effective_date;
  if ($("evPolicyRequireApplicable")) $("evPolicyRequireApplicable").checked = !!policy.require_applicable;
  if ($("evPolicyRequireContent")) $("evPolicyRequireContent").checked = !!policy.require_content;
  if ($("evPolicyMinPerType")) $("evPolicyMinPerType").value = String(policy.min_docs_per_type ?? 1);
  if ($("evPolicyStrictEnforce")) $("evPolicyStrictEnforce").checked = !!policy.strict_enforce;
  const status = $("evPolicyStatus");
  if (status) status.textContent = evidencePolicySummary(policy);
}

function saveEvidencePolicyFromForm() {
  if (isReadOnlyRole()) return;
  const policy = ensureEvidencePolicy();
  policy.require_effective_status = !!$("evPolicyRequireStatus")?.checked;
  policy.require_anchor = !!$("evPolicyRequireAnchor")?.checked;
  policy.require_version = !!$("evPolicyRequireVersion")?.checked;
  policy.require_effective_date = !!$("evPolicyRequireEffectiveDate")?.checked;
  policy.require_applicable = !!$("evPolicyRequireApplicable")?.checked;
  policy.require_content = !!$("evPolicyRequireContent")?.checked;
  const minRaw = Number($("evPolicyMinPerType")?.value || 0);
  policy.min_docs_per_type = Number.isFinite(minRaw) ? Math.max(0, Math.min(10, Math.floor(minRaw))) : 0;
  policy.strict_enforce = !!$("evPolicyStrictEnforce")?.checked;
  state.evidence_policy = policy;
  saveTenantState();
  addAudit("evidence_policy_saved", { ...policy });
  renderEvidence();
  if (state.scan_findings?.length) runEvidenceScan();
}

function renderEvidence() {
  const el = $("evidenceList");
  el.innerHTML = "";
  const readOnly = isReadOnlyRole();
  const policy = ensureEvidencePolicy();
  const product = state.docgen?.product_meta || {};
  for (const d of evidenceDocs()) {
    const card = document.createElement("div");
    card.className = "card";

    const top = document.createElement("div");
    top.className = "cardTop";

    const title = document.createElement("div");
    title.className = "cardTitle";
    title.textContent = `${d.doc_id} · ${d.title}`;

    const pill = document.createElement("div");
    pill.className = `pill ${d.status === "effective" ? "" : "warn"}`;
    if (isDocControlDoc(d)) pill.textContent = "文件控制(固定有效)";
    else pill.textContent = d.status === "effective" ? "有效受控" : "未批准(draft)";

    top.appendChild(title);
    top.appendChild(pill);
    const admission = evidenceAdmissionStatus(d, policy, product);
    const admPill = document.createElement("div");
    admPill.className = `pill ${admission.ok ? "ok" : "bad"}`;
    admPill.textContent = admission.ok ? "准入OK" : `准入阻断${admission.issues.length ? `(${admission.issues.length})` : ""}`;
    top.appendChild(admPill);
    card.appendChild(top);

    const body = document.createElement("div");
    body.className = "cardBody";
    const hint = d.evidence_type_hint ? ` · evidence_type=${d.evidence_type_hint}` : "";
    const contentFlag = renderContentStatusLabel(d);
    const effStatus = evidenceEffectiveStatus(d);
    const appStatus = evidenceAppliesToProduct(d, state.docgen?.product_meta || {});
    const effLabel =
      effStatus === "ok"
        ? "在有效期"
        : effStatus === "expired"
        ? "已过期"
        : effStatus === "not_yet"
        ? "未生效"
        : "未配置有效期";
    const appLabel = appStatus === "ok" ? "适用" : appStatus === "not_applicable" ? "不适用" : "未配置适用范围";
    const tag = document.createElement("div");
    tag.className = "tag";
    const admNote = admission.ok ? "准入=OK" : `准入=${admission.issues.map((i) => i.label).join("/") || "阻断"}`;
    tag.textContent = `doc_type=${d.doc_type}${hint} · version=${d.version} · anchor=${d.anchor_hint} · ${effLabel} · ${appLabel} · ${admNote}${
      contentFlag ? " · " + contentFlag : ""
    }`;
    body.appendChild(tag);
    card.appendChild(body);

    const ev = document.createElement("div");
    ev.className = "evRow";
    const btn = document.createElement("button");
    btn.className = d.status === "effective" ? "evBtn" : "evBtn blocked";
    btn.textContent = "查看片段";
    btn.addEventListener("click", () => openDoc(d.doc_id));
    ev.appendChild(btn);

    const edit = document.createElement("button");
    edit.className = "evBtn";
    edit.textContent = "编辑元数据";
    edit.disabled = isDocControlDoc(d) || readOnly;
    if (!edit.disabled) edit.addEventListener("click", () => openEditDialog(d.doc_id));
    ev.appendChild(edit);

    const toggle = document.createElement("button");
    toggle.className = "evBtn";
    toggle.textContent = d.status === "effective" ? "撤销批准" : "批准";
    toggle.disabled = isDocControlDoc(d) || readOnly;
    if (isDocControlDoc(d)) toggle.textContent = "固定有效";
    else if (readOnly) toggle.textContent = "只读";
    else toggle.addEventListener("click", () => toggleEvidenceStatus(d.doc_id));
    ev.appendChild(toggle);

    if (String(d.doc_id || "").startsWith("LOCAL-")) {
      const del = document.createElement("button");
      del.className = "evBtn";
      del.textContent = "删除";
      del.disabled = readOnly;
      if (!del.disabled) del.addEventListener("click", () => deleteEvidence(d.doc_id, { confirmFirst: true }));
      ev.appendChild(del);
    }

    card.appendChild(ev);

    el.appendChild(card);
  }

  renderCompatibility();
  renderExtractDocOptions();
  renderEvidencePolicy();
}

function renderContentStatusLabel(doc) {
  if (!doc) return "";
  if (doc.excerpt_local_only_missing) return "原文缺失(本机)";
  if (doc.excerpt_redacted && !doc.excerpt) return "原文未同步";
  if (doc.excerpt_local_only) return "原文仅本机";
  if (doc.content_location === "client") return "原文仅本机";
  return "";
}

function splitListInput(value) {
  return String(value || "")
    .split(/[，,;]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function formatListInput(list) {
  if (!Array.isArray(list) || list.length === 0) return "";
  return list.join(", ");
}

function evidenceEffectiveStatus(doc, at = new Date()) {
  const from = doc?.effective_from ? new Date(doc.effective_from) : null;
  const to = doc?.effective_to ? new Date(doc.effective_to) : null;
  if (!from && !to) return "unknown";
  if (from && at < from) return "not_yet";
  if (to && at > to) return "expired";
  return "ok";
}

function evidenceAppliesToProduct(doc, product) {
  const name = String(product?.product_name || product?.["产品名称"] || "").trim();
  const model = String(product?.model || product?.["型号"] || product?.["型号/规格"] || "").trim();
  const products = Array.isArray(doc?.applicable_products) ? doc.applicable_products : splitListInput(doc?.applicable_products);
  const models = Array.isArray(doc?.applicable_models) ? doc.applicable_models : splitListInput(doc?.applicable_models);
  if (products.length === 0 && models.length === 0) return "unknown";
  if (products.length > 0 && name && products.some((p) => name.includes(p) || p.includes(name))) return "ok";
  if (models.length > 0 && model && models.some((m) => model.includes(m) || m.includes(model))) return "ok";
  return "not_applicable";
}

function evidenceAdmissionIssues(doc, policy, product) {
  if (!doc || isDocControlDoc(doc)) return [];
  const rules = policy || defaultEvidencePolicy();
  const issues = [];
  const statusOk = ["approved", "controlled", "effective"].includes(doc.status || "");
  if (rules.require_effective_status && !statusOk) {
    issues.push({ code: "status_not_effective", label: "状态非受控/有效" });
  }
  if (rules.require_anchor && !doc.anchor_hint) {
    issues.push({ code: "anchor_missing", label: "缺少锚点" });
  }
  if (rules.require_version && !doc.version) {
    issues.push({ code: "version_missing", label: "缺少版本" });
  }
  const eff = evidenceEffectiveStatus(doc);
  if (rules.require_effective_date && eff === "unknown") {
    issues.push({ code: "effective_date_missing", label: "未配置有效期" });
  }
  if (eff === "expired") {
    issues.push({ code: "effective_expired", label: "已过期" });
  } else if (eff === "not_yet") {
    issues.push({ code: "effective_not_yet", label: "未生效" });
  }
  const app = evidenceAppliesToProduct(doc, product || {});
  if (rules.require_applicable && app !== "ok") {
    issues.push({ code: app === "unknown" ? "scope_missing" : "not_applicable", label: app === "unknown" ? "未配置适用范围" : "不适用当前产品" });
  }
  if (rules.require_content) {
    const content = String(doc.excerpt || "").trim();
    if (content.length < 8) issues.push({ code: "content_missing", label: "内容为空/过短" });
  }
  return issues;
}

function evidenceAdmissionStatus(doc, policy, product) {
  if (!doc) return { ok: false, issues: [] };
  if (isDocControlDoc(doc)) return { ok: true, issues: [] };
  const issues = evidenceAdmissionIssues(doc, policy, product);
  return { ok: issues.length === 0, issues };
}

function admissibleEvidenceDocs(docs, policy, product) {
  const out = [];
  for (const d of docs || []) {
    if (evidenceAdmissionStatus(d, policy, product).ok) out.push(d);
  }
  return out;
}

function openDoc(docId) {
  const doc = evidenceDocs().find((d) => d.doc_id === docId);
  if (!doc) return;

  const dialog = $("docDialog");
  const metaEl = $("docMeta");
  metaEl.innerHTML = "";
  metaEl.appendChild(chip(`doc_id: ${doc.doc_id}`));
  metaEl.appendChild(chip(`title: ${doc.title}`));
  metaEl.appendChild(chip(`doc_type: ${doc.doc_type}`));
  metaEl.appendChild(chip(`version: ${doc.version}`));
  if (doc.effective_from) metaEl.appendChild(chip(`effective_from: ${doc.effective_from}`));
  if (doc.effective_to) metaEl.appendChild(chip(`effective_to: ${doc.effective_to}`));
  if (doc.applicable_products) metaEl.appendChild(chip(`applicable_products: ${formatListInput(doc.applicable_products)}`));
  if (doc.applicable_models) metaEl.appendChild(chip(`applicable_models: ${formatListInput(doc.applicable_models)}`));
  metaEl.appendChild(chip(`status: ${doc.status}`));
  metaEl.appendChild(chip(`anchor: ${doc.anchor_hint}`));
  const contentFlag = renderContentStatusLabel(doc);
  if (contentFlag) metaEl.appendChild(chip(`content: ${contentFlag}`));
  if (doc.source_filename) metaEl.appendChild(chip(`source: ${doc.source_filename}`));
  if (doc.source_bytes) metaEl.appendChild(chip(`bytes: ${doc.source_bytes}`));
  if (doc.content_sha256) metaEl.appendChild(chip(`sha256: ${String(doc.content_sha256).slice(0, 12)}`));

  let body = String(doc.excerpt || "");
  if (!body) {
    if (doc.excerpt_local_only_missing) {
      body =
        "（本机未找到该证据原文：该证据来自“本地导入”，原文默认只保存在导入时的浏览器（localStorage），不会随服务器同步。）\n\n" +
        "建议：在当前电脑重新导入原文件，或从“证据包”导入包含原文的版本。";
    } else if (doc.excerpt_redacted) {
      body = "（该证据原文未随服务器同步：服务器仅保存元数据/审批/痕迹。若你在本机导入过原文，刷新后会自动从浏览器本地恢复。）";
    } else {
      body = "（无内容）";
    }
  }
  $("docText").textContent = body;
  addAudit("evidence_opened", { doc_id: doc.doc_id, status: doc.status });
  dialog.showModal();
}

function docTypeOptionsForTenant() {
  const mapping = currentTenantMapping();
  const map = mapping?.evidence_type_map || {};
  const set = new Set();
  for (const k of Object.keys(map)) for (const v of map[k] || []) set.add(v);
  for (const d of evidenceDocs()) if (d.doc_type) set.add(d.doc_type);
  return Array.from(set).sort();
}

function openEditDialog(docId) {
  if (isReadOnlyRole()) {
    addAudit("evidence_edit_blocked", { reason: "read_only", doc_id: docId });
    alert("当前角色为审计只读（auditor），不允许编辑证据。");
    return;
  }
  const doc = evidenceDocs().find((d) => d.doc_id === docId);
  if (!doc) return;
  if (isDocControlDoc(doc)) return;

  state._editing_doc_id = docId;

  const dialog = $("editDialog");
  const meta = $("editMeta");
  meta.innerHTML = "";
  meta.appendChild(chip(`doc_id: ${doc.doc_id}`));
  meta.appendChild(chip(`doc_type: ${doc.doc_type}`));
  if (doc.evidence_type_hint) meta.appendChild(chip(`evidence_type_hint: ${doc.evidence_type_hint}`));

  $("editTitle").value = doc.title || "";
  $("editVersion").value = doc.version || "";
  $("editAnchor").value = doc.anchor_hint || "";
  if ($("editEffectiveFrom")) $("editEffectiveFrom").value = doc.effective_from || "";
  if ($("editEffectiveTo")) $("editEffectiveTo").value = doc.effective_to || "";
  if ($("editApplicableProducts")) $("editApplicableProducts").value = formatListInput(doc.applicable_products);
  if ($("editApplicableModels")) $("editApplicableModels").value = formatListInput(doc.applicable_models);
  if ($("editOwnerDept")) $("editOwnerDept").value = doc.owner_dept || "";

  const opts = docTypeOptionsForTenant();
  setSelectOptions($("editDocType"), opts, (x) => x, (x) => x);
  $("editDocType").value = doc.doc_type;

  $("editStatus").value = doc.status === "effective" ? "effective" : "draft";

  const delBtn = $("deleteLocalBtn");
  delBtn.disabled = !String(doc.doc_id || "").startsWith("LOCAL-");

  addAudit("evidence_edit_opened", { doc_id: doc.doc_id });
  dialog.showModal();
}

function saveEvidenceEdit() {
  if (isReadOnlyRole()) {
    addAudit("evidence_edit_save_blocked", { reason: "read_only" });
    alert("当前角色为审计只读（auditor），不允许保存修改。");
    return;
  }
  const docId = state._editing_doc_id;
  if (!docId) return;
  const doc = evidenceDocs().find((d) => d.doc_id === docId);
  if (!doc) return;
  if (isDocControlDoc(doc)) return;

  doc.title = $("editTitle").value.trim() || doc.title;
  doc.doc_type = $("editDocType").value;
  doc.status = $("editStatus").value;
  doc.version = $("editVersion").value.trim() || doc.version;
  doc.anchor_hint = $("editAnchor").value.trim() || doc.anchor_hint;
  if ($("editEffectiveFrom")) doc.effective_from = $("editEffectiveFrom").value || "";
  if ($("editEffectiveTo")) doc.effective_to = $("editEffectiveTo").value || "";
  if ($("editApplicableProducts")) doc.applicable_products = splitListInput($("editApplicableProducts").value);
  if ($("editApplicableModels")) doc.applicable_models = splitListInput($("editApplicableModels").value);
  if ($("editOwnerDept")) doc.owner_dept = $("editOwnerDept").value.trim() || doc.owner_dept;

  syncEvidenceOverrideFromSelectedPackage();
  addAudit("evidence_edited", { doc_id: doc.doc_id, doc_type: doc.doc_type, status: doc.status, version: doc.version });
  renderEvidence();
  if (state.review) renderOutput();
  $("editDialog").close();
  state._editing_doc_id = null;
}

function deleteEvidence(docId, opts = {}) {
  if (isReadOnlyRole()) {
    addAudit("evidence_delete_blocked", { reason: "read_only", doc_id: docId });
    alert("当前角色为审计只读（auditor），不允许删除证据。");
    return;
  }
  const { confirmFirst = false } = opts;
  const idx = state.selectedPackage.docs.findIndex((d) => d.doc_id === docId);
  if (idx < 0) return;
  const doc = state.selectedPackage.docs[idx];
  if (confirmFirst && !confirm(`确认删除证据 ${docId}？（会同步到当前租户的审阅状态；原始文件不受影响）`)) return;
  if (isDocControlDoc(doc)) return;

  state.selectedPackage.docs.splice(idx, 1);
  syncEvidenceOverrideFromSelectedPackage();
  addAudit("evidence_deleted", { doc_id: docId });
  renderEvidence();
  if (state.review) renderOutput();
}

function normalizeImportedDoc(d) {
  const doc = deepClone(d || {});
  doc.doc_id = String(doc.doc_id || "").trim() || `IMP-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 6)}`.toUpperCase();
  doc.title = String(doc.title || "").trim() || doc.doc_id;
  doc.doc_type = String(doc.doc_type || "").trim() || "unknown";
  doc.version = String(doc.version || "").trim() || "IMP.1";
  doc.anchor_hint = String(doc.anchor_hint || "").trim() || "import";
  doc.status = isDocControlDoc(doc) ? "effective" : "draft"; // imported docs start as draft by default
  doc.excerpt = String(doc.excerpt || "");
  return doc;
}

function dedupeDocId(existingDocs, desiredId) {
  const existing = new Set((existingDocs || []).map((x) => x.doc_id));
  if (!existing.has(desiredId)) return desiredId;
  for (let i = 2; i <= 999; i++) {
    const next = `${desiredId}-${i}`;
    if (!existing.has(next)) return next;
  }
  return `${desiredId}-${Date.now().toString(16)}`.toUpperCase();
}

async function exportEvidenceBundle() {
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const pkg = state.selectedPackage;
  if (!pkg) return;

  const bundle = {
    exported_at: nowIso(),
    tenant: state.selectedTenant ? { tenant_id: state.selectedTenant.tenant_id, name: state.selectedTenant.name } : null,
    package: { id: pkg.package_id, name: pkg.name, version: pkg.version },
    content_mode: exportContentMode(),
    note: "说明：证据包导出用于跨电脑分享资料；导入后仍需受控批准才能用于严格模式结论。",
    docs: evidenceDocsForExport()
  };

  const txt = JSON.stringify(bundle, null, 2);
  const integrity = await sha256HexOrNull(txt);
  const wrapped = JSON.stringify({ version: "v1", integrity_sha256: integrity, bundle }, null, 2);
  downloadText(`evidence-bundle_${tid}_${pkg.package_id}_${bundle.content_mode}_${Date.now()}.json`, wrapped, "application/json");
  addAudit("evidence_bundle_exported", { tenant_id: tid, package_id: pkg.package_id, docs: bundle.docs.length, integrity: integrity ? shortHash(integrity) : null });
}

async function importEvidenceBundleFromFile(file) {
  if (isReadOnlyRole()) {
    addAudit("evidence_bundle_import_blocked", { reason: "read_only", file: file?.name || null });
    alert("当前角色为审计只读（auditor），不允许导入证据包。");
    return;
  }
  if (!file) return;
  const raw = await file.text();
  const verification = await verifyImportedEvidenceBundle(raw);
  openEvidenceBundleDialog(verification);
  if (!verification.ok) {
    addAudit("evidence_bundle_import_failed", { file: file.name, reason: verification.fail_reason || "unknown" });
    return;
  }

  const docs = verification.bundle?.docs || [];
  const existing = state.selectedPackage.docs;
  let added = 0;
  let idCollisions = 0;
  let skippedSame = 0;
  for (const d of docs) {
    const doc = normalizeImportedDoc(d);
    const exist = existing.find((x) => x.doc_id === doc.doc_id);
    if (exist && String(exist.version) === String(doc.version) && String(exist.excerpt) === String(doc.excerpt)) {
      skippedSame++;
      continue;
    }
    const desired = doc.doc_id;
    doc.doc_id = dedupeDocId(existing, doc.doc_id);
    if (doc.doc_id !== desired) idCollisions++;
    existing.unshift(doc);
    added++;
  }

  syncEvidenceOverrideFromSelectedPackage();
  addAudit("evidence_bundle_imported", { file: file.name, added, id_collisions: idCollisions, skipped_same: skippedSame });
  renderEvidence();
  renderCompatibility();
  setScanVisible(false);
  state.scan_findings = [];
  renderScan();
}

async function verifyImportedEvidenceBundle(rawText) {
  const parsed = JSON.parse(rawText);
  const wrapper = parsed && typeof parsed === "object" && "bundle" in parsed;
  const expected = wrapper ? parsed.integrity_sha256 : null;
  const bundle = wrapper ? parsed.bundle : parsed;

  let computed = null;
  let integrityOk = null;
  if (expected && globalThis.crypto?.subtle) {
    computed = await sha256Hex(JSON.stringify(bundle, null, 2));
    integrityOk = computed === expected;
  }

  const docs = Array.isArray(bundle?.docs) ? bundle.docs : [];
  const ok = docs.length > 0 && (integrityOk !== false);
  const fail_reason = docs.length === 0 ? "no_docs" : integrityOk === false ? "integrity_mismatch" : null;

  const byType = {};
  for (const d of docs) {
    const dt = String(d?.doc_type || "unknown");
    byType[dt] = (byType[dt] || 0) + 1;
  }

  return {
    wrapper,
    expected_sha256: expected,
    computed_sha256: computed,
    integrity_ok: integrityOk,
    ok,
    fail_reason,
    bundle: { ...(bundle || {}), docs }
  };
}

function openEvidenceBundleDialog(result) {
  const dialog = $("bundleDialog");
  const meta = $("bundleMeta");
  const text = $("bundleText");
  if (!dialog || !meta || !text) return;

  meta.innerHTML = "";
  meta.appendChild(chip(`integrity: ${result.integrity_ok === null ? "n/a" : result.integrity_ok ? "OK" : "FAIL"}`));
  meta.appendChild(chip(`docs: ${result.bundle?.docs?.length || 0}`));
  if (result.bundle?.content_mode) meta.appendChild(chip(`content_mode: ${result.bundle.content_mode}`));
  if (result.bundle?.tenant?.tenant_id) meta.appendChild(chip(`src_tenant: ${result.bundle.tenant.tenant_id}`));
  if (result.bundle?.package?.id) meta.appendChild(chip(`src_pkg: ${result.bundle.package.id}`));

  const summary = {
    ok: result.ok,
    fail_reason: result.fail_reason,
    integrity: {
      expected_sha256: result.expected_sha256,
      computed_sha256: result.computed_sha256,
      ok: result.integrity_ok
    },
    bundle_meta: {
      exported_at: result.bundle?.exported_at || null,
      tenant: result.bundle?.tenant || null,
      package: result.bundle?.package || null
    },
    content_mode: result.bundle?.content_mode || null,
    note: "导入策略：所有非doc_control证据一律按 draft 导入；如 doc_id 冲突会自动改名后缀；若 doc_id+version+excerpt 完全一致则跳过。"
  };

  text.textContent = JSON.stringify(summary, null, 2);
  dialog.showModal();
}

function initReqGovDefaults() {
  const vers = availableReqbankVersions();
  const first = vers[0] || "v1";
  for (const fw of state.frameworks || []) {
    if (!state.req_gov[fw.id]) state.req_gov[fw.id] = { approved_version: first, staged_version: null, last_pull_at: null, approved_at: null };
    if (!state.req_gov[fw.id].approved_version) state.req_gov[fw.id].approved_version = first;
  }
}

function resetCurrentTenant() {
  const tid = state.selectedTenant?.tenant_id;
  if (!tid) return;
  if (!confirm(`确认重置当前租户 ${tid} 的状态？${api.enabled ? "（会覆盖服务器保存的租户状态）" : "（仅影响本页内存，离线模式）"}`)) return;

  const blank = {
    req_gov: {},
    req_mode: "approved",
    action_items: [],
    review_history: [],
    run_diff: null,
    req_diff: null,
    scan_findings: [],
    evidence_overrides: {},
    audit: [],
    audit_chain_last: "GENESIS",
    audit_sample: null,
    usecase_results: {}
  };
  state.tenant_store[tid] = blank;
  if (api.enabled) apiFetchJson(`/api/state/${encodeURIComponent(tid)}`, { method: "PUT", body: JSON.stringify(blank) }).catch(() => {});

  loadTenantState(tid).catch(() => {});
  initReqGovDefaults();
  state.req_mode = "approved";
  $("reqMode").value = state.req_mode;
  resetEvidenceFromSeed();
  applyDemoDraftPolicy();
  renderEvidence();
  renderCompatibility();
  setOutVisible(false);
  state.review = null;
  state.req_diff = null;
  state.run_diff = null;
  state.scan_findings = [];
  renderReqDiff();
  renderRunDiff();
  renderScan();
  setScanVisible(false);
  renderHistory();
  renderActions();
  renderAudit();
  renderUseCaseResults();
  addAudit("tenant_reset", { tenant_id: tid });
}

function resetAllTenants() {
  if (!confirm(`确认重置全部租户状态？${api.enabled ? "（会覆盖服务器保存的租户状态）" : "（仅影响本页内存，离线模式）"}`)) return;
  state.tenant_store = {};
  if (api.enabled) {
    const blank = {
      req_gov: {},
      req_mode: "approved",
      action_items: [],
      review_history: [],
      run_diff: null,
      req_diff: null,
      scan_findings: [],
      evidence_overrides: {},
      audit: [],
      audit_chain_last: "GENESIS",
      audit_sample: null,
      usecase_results: {}
    };
    for (const t of state.tenants || []) {
      const tid = t.tenant_id;
      if (!tid) continue;
      apiFetchJson(`/api/state/${encodeURIComponent(tid)}`, { method: "PUT", body: JSON.stringify(blank) }).catch(() => {});
    }
  }
  const tid = state.selectedTenant?.tenant_id;
  if (tid) loadTenantState(tid).catch(() => {});
  initReqGovDefaults();
  state.req_mode = "approved";
  $("reqMode").value = state.req_mode;
  resetEvidenceFromSeed();
  applyDemoDraftPolicy();
  renderEvidence();
  renderCompatibility();
  setOutVisible(false);
  state.review = null;
  state.req_diff = null;
  state.run_diff = null;
  state.scan_findings = [];
  renderReqDiff();
  renderRunDiff();
  renderScan();
  setScanVisible(false);
  renderHistory();
  renderActions();
  renderAudit();
  renderUseCaseResults();
  addAudit("all_tenants_reset", {});
}

function openRequirement(checkpointId) {
  const ver = getReqBankVersion();
  const fw = state.selectedFramework.id;
  const at = reqbankVersionIndex(ver);
  const cp = state.reqbank.checkpoints.find(
    (c) => c.checkpoint_id === checkpointId && c.frameworks.includes(fw) && reqbankVersionIndex(c.version_introduced) <= at
  );
  if (!cp) return;

  const dialog = $("reqDialog");
  const metaEl = $("reqMeta");
  const checksEl = $("reqChecks");
  const evEl = $("reqEvidence");
  const actEl = $("reqAction");
  metaEl.innerHTML = "";
  checksEl.innerHTML = "";
  if (evEl) evEl.innerHTML = "";
  if (actEl) actEl.innerHTML = "";

  metaEl.appendChild(chip(`checkpoint: ${cp.checkpoint_id}`));
  metaEl.appendChild(chip(`severity: ${cp.severity}`));
  metaEl.appendChild(chip(`introduced: ${cp.version_introduced}`));
  metaEl.appendChild(chip(`evidence_types: ${cp.evidence_types.join(", ")}`));

  for (const check of cp.checks || []) {
    const item = document.createElement("div");
    item.className = "checkItem";
    item.textContent = check;
    checksEl.appendChild(item);
  }

  if (evEl) {
    const related = evidenceDocs().filter((d) => mappedDocTypesForEvidenceTypes(cp.evidence_types || []).includes(d.doc_type));
    if (related.length === 0) {
      const c = document.createElement("div");
      c.className = "card";
      c.textContent = "未找到匹配证据类型的文件。";
      evEl.appendChild(c);
    } else {
      for (const d of related) {
        const card = document.createElement("div");
        card.className = "card";

        const top = document.createElement("div");
        top.className = "cardTop";
        const title = document.createElement("div");
        title.className = "cardTitle";
        title.textContent = `${d.doc_id} · ${d.title}`;
        const pill = document.createElement("div");
        pill.className = `pill ${d.status === "effective" ? "" : "warn"}`;
        pill.textContent = d.status === "effective" ? "有效受控" : "未批准(draft)";
        top.appendChild(title);
        top.appendChild(pill);
        card.appendChild(top);

        const body = document.createElement("div");
        body.className = "cardBody";
        body.textContent = `doc_type=${d.doc_type} · version=${d.version} · anchor=${d.anchor_hint}`;
        card.appendChild(body);

        const row = document.createElement("div");
        row.className = "evRow";
        const btn = document.createElement("button");
        btn.className = d.status === "effective" ? "evBtn" : "evBtn blocked";
        btn.textContent = "打开片段";
        btn.addEventListener("click", () => openDoc(d.doc_id));
        row.appendChild(btn);
        card.appendChild(row);

        evEl.appendChild(card);
      }
    }
  }

  if (actEl) {
    const item = state.action_items.find((a) => a.checkpoint_id === cp.checkpoint_id);
    if (!item) {
      const c = document.createElement("div");
      c.className = "card";
      c.textContent = "暂无行动项。可在“行动项”区域点击“从当前 GAP 生成行动项”。";
      actEl.appendChild(c);
    } else {
      const card = document.createElement("div");
      card.className = "card";
      const top = document.createElement("div");
      top.className = "cardTop";
      const title = document.createElement("div");
      title.className = "cardTitle";
      title.textContent = `${item.checkpoint_id} · action`;
      const pill = document.createElement("div");
      pill.className = `pill ${item.severity === "high" ? "bad" : "warn"}`;
      pill.textContent = `${String(item.status).toUpperCase()} · owner=${item.owner_role}`;
      top.appendChild(title);
      top.appendChild(pill);
      card.appendChild(top);

      const body = document.createElement("div");
      body.className = "cardBody";
      body.textContent = item.notes ? `notes: ${item.notes}` : "notes: （空）";
      card.appendChild(body);

      const row = document.createElement("div");
      row.className = "evRow";
      const btn = document.createElement("button");
      btn.className = "evBtn";
      btn.textContent = "定位到行动项";
      btn.addEventListener("click", () => scrollToActionByCheckpoint(item.checkpoint_id));
      row.appendChild(btn);
      card.appendChild(row);

      actEl.appendChild(card);
    }
  }

  addAudit("requirement_opened", { checkpoint_id: cp.checkpoint_id, req_ver: ver });
  dialog.showModal();
}

function applyMatrixFilters(rows) {
  const q = normalizeText(state.matrix_filters.query);
  const st = state.matrix_filters.status;
  const sev = state.matrix_filters.severity;
  const onlyGaps = state.matrix_filters.onlyGaps === "yes";

  return rows.filter((r) => {
    if (st !== "all" && r.status !== st) return false;
    if (sev !== "all" && String(r.severity) !== sev) return false;
    if (onlyGaps && r.status === "covered") return false;
    if (!q) return true;
    return normalizeText(`${r.checkpoint_id} ${r.title} ${r.reason || ""}`).includes(q);
  });
}

function scrollToActionByCheckpoint(checkpointId) {
  const el = $("actionList");
  if (!el) return;
  const card = el.querySelector(`[data-checkpoint-id="${checkpointId}"]`);
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.style.outline = "2px solid rgba(104, 225, 255, 0.55)";
  card.style.outlineOffset = "4px";
  setTimeout(() => {
    card.style.outline = "";
    card.style.outlineOffset = "";
  }, 1200);
}

function setOutVisible(visible) {
  $("outEmpty").classList.toggle("hidden", visible);
  $("out").classList.toggle("hidden", !visible);
}

function canSign() {
  if (!state.review) return false;
  if (state.review.status !== "draft") return false;
  if (state.req_mode !== "approved") return false;
  return state.role === "ra_manager" || state.role === "qa_manager";
}

function doReview() {
  const fw = state.selectedFramework;
  const reqVer = getReqBankVersion();
  const pkg = state.selectedPackage;

  const { rows, gaps } = buildCoverageMatrix();
  ensureActionItemsFromGaps(gaps);
  state.audit_sample = null;

  const prevSnap = state.review_history.length > 0 ? state.review_history[0] : null;

  state.review = {
    review_id: `rev_${Math.random().toString(16).slice(2)}`,
    status: "draft",
    framework: { id: fw.id, name: fw.name },
    requirement_bank: { id: state.reqbank.meta.bank_id, version: reqVer },
    requirement_bank_mode: state.req_mode,
    evidence_package: { id: pkg.package_id, name: pkg.name, version: pkg.version },
    coverage_rows: rows,
    gaps,
    action_items_summary: {
      total: state.action_items.length,
      open: state.action_items.filter((a) => a.status === "open").length,
      planned: state.action_items.filter((a) => a.status === "planned").length,
      done: state.action_items.filter((a) => a.status === "done").length
    }
  };

  const currSnap = snapshotFromReview(state.review);
  state.review_history.unshift(currSnap);
  state.review_history = state.review_history.slice(0, 12);

  state.run_diff = prevSnap ? computeRunDiff(prevSnap, currSnap) : null;

  addAudit("review_generated", { framework: fw.id, req_ver: reqVer, pkg: pkg.package_id, gaps: gaps.length });
  renderOutput();
}

// renderOutput provided by createMainRenderer

function getDefaultSignProfile() {
  return state.ui_prefs?.sign_profile || {};
}

function getSignTemplate() {
  return (
    state.ui_prefs?.sign_template || {
      name: "默认模板",
      require_signer_id: false,
      require_sign_method: true,
      require_sign_token: false,
      require_dept: false,
      require_title: false,
      require_org: false,
      sign_token_label: "签名编号",
      default_sign_method: "digital"
    }
  );
}

function openSignTemplateDialog() {
  const dlg = $("signTemplateDialog");
  if (!dlg) return;
  const tpl = getSignTemplate();
  $("signTplName").value = tpl.name || "默认模板";
  $("signTplMethod").value = tpl.default_sign_method || "digital";
  $("signTplTokenLabel").value = tpl.sign_token_label || "签名编号";
  $("signTplReqSignerId").checked = !!tpl.require_signer_id;
  $("signTplReqMethod").checked = !!tpl.require_sign_method;
  $("signTplReqToken").checked = !!tpl.require_sign_token;
  $("signTplReqDept").checked = !!tpl.require_dept;
  $("signTplReqTitle").checked = !!tpl.require_title;
  $("signTplReqOrg").checked = !!tpl.require_org;
  $("signTplStatus").textContent = "";
  dlg.showModal();
}

function saveSignTemplate() {
  const name = $("signTplName").value.trim() || "默认模板";
  const tpl = {
    name,
    default_sign_method: $("signTplMethod").value || "digital",
    sign_token_label: $("signTplTokenLabel").value.trim() || "签名编号",
    require_signer_id: $("signTplReqSignerId").checked,
    require_sign_method: $("signTplReqMethod").checked,
    require_sign_token: $("signTplReqToken").checked,
    require_dept: $("signTplReqDept").checked,
    require_title: $("signTplReqTitle").checked,
    require_org: $("signTplReqOrg").checked
  };
  setUiPref("sign_template", tpl);
  $("signTplStatus").textContent = "已保存签发模板。";
  addAudit("sign_template_saved", { name: tpl.name });
  applySignTemplateToDialog();
}

function applySignTemplateToDialog() {
  const tpl = getSignTemplate();
  const show = (id, on) => {
    const el = $(id);
    if (el) el.style.display = on ? "" : "none";
  };
  show("signDeptRow", true);
  show("signTitleRow", true);
  show("signOrgRow", true);
  show("signSignerIdRow", true);
  show("signMethodRow", true);
  show("signTokenRow", true);

  if (tpl) {
    const label = $("signTokenLabel");
    if (label) label.textContent = tpl.sign_token_label || "签名编号";
  }
}

function openSignDialog() {
  if (!canSign()) {
    alert("当前角色无权签发。");
    return;
  }
  if (!state.review) {
    alert("请先生成审阅结果。");
    return;
  }
  const dlg = $("signDialog");
  if (!dlg) return;
  const p = getDefaultSignProfile();
  const name = p.name || api.user?.display_name || api.user?.username || "";
  $("signName").value = name;
  $("signDept").value = p.dept || "";
  $("signTitle").value = p.title || "";
  $("signOrg").value = p.org || "";
  $("signSignerId").value = p.signer_id || "";
  $("signMethod").value = p.sign_method || getSignTemplate().default_sign_method || "digital";
  $("signToken").value = "";
  $("signNote").value = "";
  $("signRemember").checked = !!p.name;
  $("signStatus").textContent = "";
  applySignTemplateToDialog();
  dlg.showModal();
}

function submitSignDialog() {
  if (!state.review) return;
  const name = $("signName").value.trim();
  if (!name) {
    $("signStatus").textContent = "请填写签发人姓名。";
    return;
  }
  const tpl = getSignTemplate();
  const dept = $("signDept").value.trim();
  const title = $("signTitle").value.trim();
  const org = $("signOrg").value.trim();
  const signer_id = $("signSignerId").value.trim();
  const sign_method = $("signMethod").value.trim();
  const sign_token = $("signToken").value.trim();

  const missing = [];
  if (tpl.require_dept && !dept) missing.push("部门");
  if (tpl.require_title && !title) missing.push("职务");
  if (tpl.require_org && !org) missing.push("组织");
  if (tpl.require_signer_id && !signer_id) missing.push("工号/ID");
  if (tpl.require_sign_method && !sign_method) missing.push("签发方式");
  if (tpl.require_sign_token && !sign_token) missing.push(tpl.sign_token_label || "签名编号");
  if (missing.length > 0) {
    $("signStatus").textContent = `缺少必填：${missing.join("、")}`;
    return;
  }

  const profile = {
    name,
    dept,
    title,
    org,
    signer_id,
    sign_method
  };
  const note = $("signNote").value.trim();
  const remember = $("signRemember").checked;
  if (remember) setUiPref("sign_profile", profile);
  const sign_meta = {
    template_name: tpl.name || null,
    sign_method,
    sign_token
  };
  signReview({ sign_profile: profile, sign_meta, note, force: true });
  $("signDialog").close();
}

function signReview(opts = {}) {
  const { force = false, silent = false, sign_profile = null, sign_meta = null, note = "" } = opts;
  if (!canSign()) return;
  if (!state.review) return;
  if (!force && !sign_profile) {
    openSignDialog();
    return;
  }
  if (!force && !confirm("确认签发？签发后导出审阅包用于审计留存。")) return;
  state.review.status = "signed";
  state.review.signed_at = nowIso();
  state.review.signed_by = state.role;
  state.review.signed_by_profile = sign_profile || null;
  state.review.signed_note = note || null;
  state.review.signed_meta = sign_meta || null;
  addAudit("review_signed", {
    review_id: state.review.review_id,
    signed_by: state.role,
    signer: sign_profile?.name || null,
    method: sign_meta?.sign_method || null
  });
  renderOutput();
  if (!silent) alert("已签发。");
}

function exportReviewPack() {
  if (!state.review || state.review.status !== "signed") return;
  const fw = state.selectedFramework.id;
  const productName = api.product_name || "法规符合性审阅助手";
  const pack = {
    schema_version: 2,
    pack_type: "review-pack",
    exported_at: nowIso(),
    role: state.role,
    tenant: state.selectedTenant ? { tenant_id: state.selectedTenant.tenant_id, name: state.selectedTenant.name } : null,
    connectors: state.selectedTenant?.connectors || null,
    tenant_mapping: currentTenantMapping(),
    templates: deepClone(state.templates || []).slice(0, 50),
    template_prefs: deepClone(state.template_prefs || {}),
    export_policy: {
      content_mode: exportContentMode(),
      note: "审阅包默认不携带证据原文；如需跨电脑共享证据内容请使用“证据包导出”（支持脱敏/仅元数据/原文）。"
    },
    sign_template: getSignTemplate(),
    review: state.review,
    action_items: actionItemsForExport(),
    reqbank_diff: state.req_diff,
    run_diff: state.run_diff,
    review_history: state.review_history,
    audit_sample: state.audit_sample,
    reqbank_governance: { framework_id: fw, ...(state.req_gov[fw] || {}) },
    audit: state.audit.slice().reverse(), // export oldest->newest for verification
    audit_chain_last_hash: state.audit_chain_last,
    build_meta: { product: productName, product_id: "regulatory_compliance_review_copilot", model_version: "local-rag-v1", prompt: "prompt-v1" }
  };
  Promise.resolve()
    .then(() => JSON.stringify(pack, null, 2))
    .then(async (txt) => {
      let integrity = null;
      if (globalThis.crypto?.subtle) integrity = await sha256Hex(txt);
      const finalText = JSON.stringify({ version: "v1", integrity_sha256: integrity, pack }, null, 2);
      const blob = new Blob([finalText], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `review-pack_${state.review.framework.id}_${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      addAudit("review_pack_exported", { bytes: blob.size, integrity: integrity ? shortHash(integrity) : null });
    });
}

function exportMatrixCsv() {
  const text = buildMatrixCsvText();
  if (!text) return;
  const fw = state.review.framework.id;
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  downloadText(`matrix_${tid}_${fw}_${Date.now()}.csv`, text, "text/csv");
  addAudit("matrix_csv_exported", { rows: applyMatrixFilters(state.review.coverage_rows || []).length, tenant_id: tid });
}

function exportActionsCsv() {
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const text = buildActionsCsvText();
  if (!text) return;
  downloadText(`actions_${tid}_${Date.now()}.csv`, text, "text/csv");
  addAudit("actions_csv_exported", { rows: (state.action_items || []).length, tenant_id: tid });
}

async function exportOpsHandoffPack() {
  if (!api.enabled) {
    alert("需要在产品模式（服务器）下使用。");
    return;
  }
  if (!canManageBackupServer()) {
    alert("当前账号无运维交接包导出权限。");
    return;
  }
  try {
    window.location.href = appUrl("/api/export/ops-handoff");
    addAudit("ops_handoff_export_requested", { tenant_id: state.selectedTenant?.tenant_id || null });
  } catch {
    // ignore
  }
}

function exportReportMarkdown() {
  const txt = buildReportMarkdownText();
  if (!txt) return;
  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const fw = state.review.framework?.id || state.selectedFramework?.id || "n/a";
  downloadText(`report_${tid}_${fw}_${Date.now()}.md`, txt, "text/markdown");
  addAudit("report_md_exported", { tenant_id: tid, framework: fw });
}

function buildReportMarkdownText() {
  if (!state.review) {
    alert("请先生成一次审阅结果。");
    return null;
  }

  const tid = state.selectedTenant?.tenant_id || "no_tenant";
  const tenantName = state.selectedTenant?.name || null;
  const fw = state.review.framework?.id || state.selectedFramework?.id || "n/a";
  const fwName = state.review.framework?.name || state.selectedFramework?.name || "n/a";
  const reqVer = state.review.requirement_bank?.version || getReqBankVersion();
  const mode = state.review.requirement_bank_mode || state.req_mode;
  const strictMode = $("strictMode")?.value || "n/a";
  const pkg = state.review.evidence_package?.id || state.selectedPackage?.package_id || "n/a";
  const pkgVer = state.review.evidence_package?.version || state.selectedPackage?.version || "n/a";
  const gov = state.req_gov[fw] || {};

  const counts = countStatuses(state.review.coverage_rows || []);
  const compatRows = computeCompatibilityRows();
  const compatSum = {
    ok: compatRows.filter((r) => r.status === "ok").length,
    draft_only: compatRows.filter((r) => r.status === "draft_only").length,
    missing: compatRows.filter((r) => r.status === "missing").length,
    need_mapping: compatRows.filter((r) => r.status === "ok" && !r.explicit_mapping).length
  };

  const actions = actionItemsForExport() || [];
  const actionSum = {
    total: actions.length,
    open: actions.filter((a) => a.status === "open").length,
    planned: actions.filter((a) => a.status === "planned").length,
    done: actions.filter((a) => a.status === "done").length
  };

  const scan = state.scan_findings || [];
  const sevCount = (s) => scan.filter((x) => x.severity === s).length;
  const scanSum = { high: sevCount("high"), medium: sevCount("medium"), low: sevCount("low") };

  const gapOrder = { high: 0, medium: 1, low: 2 };
  const gaps = (state.review.gaps || [])
    .slice()
    .sort((a, b) => (gapOrder[a.severity] ?? 9) - (gapOrder[b.severity] ?? 9))
    .slice(0, 12);

  const md = [];
  md.push(`# 审阅报告`);
  md.push("");
  md.push(`- 导出时间：${nowIso()}`);
  md.push(`- 租户：${tid}${tenantName ? `（${tenantName}）` : ""}`);
  md.push(`- 框架：${fwName} (${fw})`);
  md.push(
    `- 要求库：mode=${mode} version=${reqVer}（approved=${gov.approved_version || "?"}${gov.staged_version ? ` staged=${gov.staged_version}` : ""}）`
  );
  md.push(`- 资料包：${pkg} version=${pkgVer}`);
  md.push(`- 审阅模式：${strictMode}`);
  md.push(`- 审阅状态：${state.review.status}`);
  md.push(`- export_content_mode：${exportContentMode()}`);
  md.push("");
  md.push(`## 概览`);
  md.push(`- 覆盖：${counts.covered}`);
  md.push(`- 缺失：${counts.missing}`);
  md.push(`- 不确定：${counts.uncertain}`);
  md.push(`- 需整改：${counts.inconsistent}`);
  md.push(`- 行动项：total=${actionSum.total} open=${actionSum.open} planned=${actionSum.planned} done=${actionSum.done}`);
  md.push(`- 兼容性：ok=${compatSum.ok} draft_only=${compatSum.draft_only} missing=${compatSum.missing} need_mapping=${compatSum.need_mapping}`);
  md.push(`- 扫描问题：high=${scanSum.high} medium=${scanSum.medium} low=${scanSum.low}`);
  md.push("");
  md.push(`## 重点差距（Top ${gaps.length}）`);
  for (const g of gaps) md.push(`- ${g.checkpoint_id} [${g.severity}] status=${g.status}${g.reason ? ` reason=${g.reason}` : ""}`);
  md.push("");
  md.push(`## 行动项（Open/Planned）`);
  const active = actions.filter((a) => a.status !== "done");
  if (active.length === 0) md.push(`- （无）`);
  else {
    for (const a of active.slice(0, 20)) {
      md.push(
        `- ${a.checkpoint_id} status=${a.status} owner=${a.owner_role} severity=${a.severity}${a.notes ? ` notes=${a.notes}` : ""}`
      );
    }
  }
  md.push("");
  md.push(`## 兼容性问题（缺失/草稿阻断/需映射）`);
  const compatIssues = compatRows.filter((r) => r.status !== "ok" || !r.explicit_mapping);
  if (compatIssues.length === 0) md.push(`- （无）`);
  else {
    for (const r of compatIssues.slice(0, 30)) {
      md.push(
        `- ${r.evidence_type} needed=${r.needed ? "yes" : "no"} explicit_mapping=${r.explicit_mapping ? "yes" : "no"} status=${r.status} reason=${r.reason} mapped=${(r.mapped_doc_types || []).join("|")}`
      );
    }
  }
  md.push("");
  md.push(`## 证据扫描（节选）`);
  for (const f of scan.slice(0, 25)) {
    const detail = exportSafeText(f.detail || "");
    md.push(`- [${f.severity}] ${f.code} ${f.title}${detail ? ` :: ${detail}` : ""}`);
  }
  md.push("");
  md.push(`## 说明（重要）`);
  md.push(`- 本报告为自动生成的分析草稿（覆盖/差距/行动项），不构成法律意见或合规承诺。`);
  md.push(`- 要求库为“检查点库”，不包含标准原文。`);
  md.push("");
  md.push(`## 审计信息`);
  md.push(`- audit_chain_last_hash: ${state.audit_chain_last}`);
  return md.join("\n");
}

function exportQmsWritebackPayload() {
  if (!state.selectedTenant) return;

  const tenant = state.selectedTenant;
  const connector = tenant.connectors?.qms || { type: "unknown", writeback_mode: "export-payload" };
  const mapping = currentTenantMapping();
  const qmsMap = mapping?.qms_action_map || {};
  const statusMap = qmsMap.status_map || {};
  const ownerMap = qmsMap.owner_map || {};

  const payload = {
    exported_at: nowIso(),
    tenant: { tenant_id: tenant.tenant_id, name: tenant.name },
    connector,
    export_policy: { content_mode: exportContentMode() },
    context: {
      framework: state.selectedFramework ? { id: state.selectedFramework.id, name: state.selectedFramework.name } : null,
      requirement_bank: { mode: state.req_mode, version: getReqBankVersion() },
      evidence_package: state.selectedPackage
        ? { id: state.selectedPackage.package_id, name: state.selectedPackage.name, version: state.selectedPackage.version }
        : null,
      latest_review_id: state.review?.review_id || null
    },
    action_items: (state.action_items || []).map((a) => ({
      external_key: null,
      checkpoint_id: a.checkpoint_id,
      title: a.title,
      severity: a.severity,
      status: statusMap[a.status] || a.status,
      owner_role: ownerMap[a.owner_role] || a.owner_role,
      notes: exportSafeText(a.notes || ""),
      suggested_evidence_types: a.suggested?.evidence_types || []
    })),
    mapping_hint: {
      note: "说明：不同QMS字段/流程可由映射层适配；这里导出payload给各公司自研/厂商QMS对接。",
      endpoint_hint: connector.endpoint_hint || null
    },
    tenant_mapping: mapping
  };

  downloadText(`qms-writeback_${tenant.tenant_id}_${Date.now()}.json`, JSON.stringify(payload, null, 2), "application/json");
  addAudit("qms_writeback_payload_exported", { tenant_id: tenant.tenant_id, items: payload.action_items.length });
}

function printReport() {
  if (!state.review) return;
  addAudit("print_report", { review_id: state.review.review_id });
  window.print();
}

function exportTenantMapping() {
  const tid = state.selectedTenant?.tenant_id;
  if (!tid) return;
  const raw = state.tenant_mappings?.[tid] || null;
  const resolved = currentTenantMapping();
  downloadText(
    `tenant-mapping_${tid}_${Date.now()}.json`,
    JSON.stringify({ tenant_id: tid, mapping: raw, resolved_mapping: resolved, base_mapping_id: raw?.base_mapping_id || null }, null, 2),
    "application/json"
  );
  addAudit("tenant_mapping_exported", { tenant_id: tid });
}

function suggestDocTypesForEvidenceType(evidenceType) {
  const allDocTypes = Array.from(new Set(evidenceDocs().map((d) => d.doc_type).filter(Boolean)));
  const e = String(evidenceType || "").toLowerCase();

  const pick = (pred) => allDocTypes.filter((dt) => pred(String(dt).toLowerCase()));
  const byIncludes = (needle) => pick((dt) => dt.includes(needle));

  if (e === "if_u") return byIncludes("ifu");
  if (e === "risk_mgmt") return pick((dt) => dt === "rm" || dt.includes("risk") || dt.includes("rm"));
  if (e === "vv_report") return pick((dt) => dt === "vv" || dt.includes("vv") || dt.includes("verify") || dt.includes("validation"));
  if (e === "labeling") return pick((dt) => dt === "label" || dt.includes("label") || dt.includes("ifu_label"));
  if (e === "software_doc") return pick((dt) => dt === "sw" || dt.includes("sw") || dt.includes("software"));
  if (e === "intended_use") return pick((dt) => dt.includes("intended") || dt.includes("overview") || dt.includes("product_overview"));
  if (e === "doc_control") return pick((dt) => dt.includes("doc_control") || dt.includes("sop"));

  return [];
}

function exportMappingRecommendations() {
  const tid = state.selectedTenant?.tenant_id;
  if (!tid) return;

  const rec = computeMappingRecommendations();

  const payload = {
    exported_at: nowIso(),
    tenant_id: tid,
    framework_id: state.selectedFramework?.id || null,
    req_version_effective: getReqBankVersion(),
    note: "说明：这是“建议补齐的 evidence_type_map 键”。真实对接应以各公司现有 doc_type/字段命名为准。",
    recommended_evidence_type_map_additions: rec
  };

  downloadText(`tenant-mapping-recommend_${tid}_${Date.now()}.json`, JSON.stringify(payload, null, 2), "application/json");
  addAudit("tenant_mapping_recommend_exported", { tenant_id: tid, keys: Object.keys(rec).length });
}

function computeMappingRecommendations() {
  const rows = computeCompatibilityRows();
  const neededRows = rows.filter((r) => r.needed);
  const missingExplicit = neededRows.filter((r) => !r.explicit_mapping);

  const rec = {};
  for (const r of missingExplicit) {
    const suggested = suggestDocTypesForEvidenceType(r.evidence_type);
    // Always include fallback to same-name for safety; list suggestions first.
    const merged = Array.from(new Set([...(suggested || []), r.evidence_type]));
    rec[r.evidence_type] = merged;
  }
  return rec;
}

function validateTenantMappingShape(mapping) {
  if (!mapping || typeof mapping !== "object") return { ok: false, error: "mapping must be an object" };
  const etm = mapping.evidence_type_map;
  if (!etm || typeof etm !== "object") return { ok: false, error: "missing evidence_type_map" };

  for (const [k, v] of Object.entries(etm)) {
    if (!k || typeof k !== "string") return { ok: false, error: "evidence_type_map keys must be strings" };
    if (!Array.isArray(v)) return { ok: false, error: `evidence_type_map[${k}] must be array` };
    for (const dt of v) if (typeof dt !== "string") return { ok: false, error: `evidence_type_map[${k}] items must be strings` };
  }

  if (mapping.qms_action_map && typeof mapping.qms_action_map !== "object") return { ok: false, error: "qms_action_map must be object" };
  return { ok: true };
}

async function importTenantMappingFromFile(file) {
  if (isReadOnlyRole()) {
    addAudit("tenant_mapping_import_blocked", { reason: "read_only", file: file?.name || null });
    alert("当前角色为审计只读（auditor），不允许导入映射。");
    return;
  }
  const tid = state.selectedTenant?.tenant_id;
  if (!tid || !file) return;
  const raw = await file.text();
  const parsed = JSON.parse(raw);
  const mapping = parsed?.mapping || parsed;
  if (parsed?.base_mapping_id && typeof parsed.base_mapping_id === "string") mapping.base_mapping_id = parsed.base_mapping_id;

  const check = validateTenantMappingShape(mapping);
  if (!check.ok) {
    alert(`映射格式不正确：${check.error}`);
    addAudit("tenant_mapping_import_failed", { tenant_id: tid, file: file.name, error: check.error });
    return;
  }

  state.tenant_mappings[tid] = mapping;
  state.tenant_mapping = currentTenantMapping();
  renderTenantMappingHint();
  renderLocalEvidenceTypeOptions();
  renderCompatibility();
  addAudit("tenant_mapping_imported", { tenant_id: tid, file: file.name, keys: Object.keys(mapping.evidence_type_map || {}).length });
  scheduleRemotePersist();
  alert(api.enabled ? "映射已导入并生效（已尝试保存到服务器）。" : "映射已导入并生效（仅当前页面内存，离线模式）。");
}

async function verifyImportedReviewPack(rawText) {
  const parsed = JSON.parse(rawText);
  const wrapperHasIntegrity = parsed && typeof parsed === "object" && "pack" in parsed;
  const pack = wrapperHasIntegrity ? parsed.pack : parsed;
  const expectedIntegrity = wrapperHasIntegrity ? parsed.integrity_sha256 : null;
  const schemaVersion = Number(pack?.schema_version || 1);
  const schemaOk = schemaVersion <= 2;

  // Integrity: compare sha256(JSON.stringify(pack, null, 2)) with expected.
  let integrityOk = null;
  let computedIntegrity = null;
  if (expectedIntegrity && globalThis.crypto?.subtle) {
    const txt = JSON.stringify(pack, null, 2);
    computedIntegrity = await sha256Hex(txt);
    integrityOk = computedIntegrity === expectedIntegrity;
  }

  // Audit chain verification (if audit entries present)
  let auditOk = null;
  let auditChecked = 0;
  let auditFail = null;
  if (Array.isArray(pack?.audit) && pack.audit.length > 0 && globalThis.crypto?.subtle) {
    let prev = "GENESIS";
    for (const entry of pack.audit) {
      const storedPrev = entry.chain_prev || null;
      const storedHash = entry.chain_hash || null;
      const stripped = { ...entry };
      delete stripped.chain_prev;
      delete stripped.chain_hash;
      const payload = JSON.stringify({ prev, entry: stripped });
      const h = await sha256Hex(payload);
      auditChecked++;
      if (storedPrev !== prev || storedHash !== h) {
        auditOk = false;
        auditFail = { at: entry.ts || null, event: entry.event || null, expected_prev: prev, stored_prev: storedPrev };
        break;
      }
      prev = h;
    }
    if (auditOk !== false) {
      auditOk = pack.audit_chain_last_hash ? prev === pack.audit_chain_last_hash : true;
      if (!auditOk) auditFail = { at: "final", expected_last: prev, stored_last: pack.audit_chain_last_hash };
    }
  }

  return {
    wrapperHasIntegrity,
    expectedIntegrity,
    computedIntegrity,
    integrityOk,
    auditOk,
    auditChecked,
    auditFail,
    schemaVersion,
    schemaOk,
    pack
  };
}

function openPackDialog(result) {
  const dialog = $("packDialog");
  const meta = $("packMeta");
  const text = $("packText");
  if (!dialog || !meta || !text) return;

  meta.innerHTML = "";
  meta.appendChild(chip(`integrity: ${result.integrityOk === null ? "n/a" : result.integrityOk ? "OK" : "FAIL"}`));
  meta.appendChild(chip(`audit_chain: ${result.auditOk === null ? "n/a" : result.auditOk ? "OK" : "FAIL"}`));
  meta.appendChild(chip(`schema: v${result.schemaVersion}${result.schemaOk ? "" : " (unsupported)"}`));

  const tenant = result.pack?.tenant?.tenant_id || "n/a";
  const fw = result.pack?.review?.framework?.id || "n/a";
  const reqVer = result.pack?.review?.requirement_bank?.version || "n/a";
  const mode = result.pack?.review?.requirement_bank_mode || result.pack?.requirement_bank_mode || "n/a";
  meta.appendChild(chip(`tenant: ${tenant}`));
  meta.appendChild(chip(`framework: ${fw}`));
  meta.appendChild(chip(`req: ${reqVer} (${mode})`));

  const summary = {
    tenant: result.pack?.tenant || null,
    framework: result.pack?.review?.framework || null,
    requirement_bank: result.pack?.review?.requirement_bank || null,
    evidence_package: result.pack?.review?.evidence_package || null,
    review_status: result.pack?.review?.status || null,
    integrity: {
      expected_sha256: result.expectedIntegrity,
      computed_sha256: result.computedIntegrity,
      ok: result.integrityOk
    },
    audit_chain: {
      checked_entries: result.auditChecked,
      ok: result.auditOk,
      fail: result.auditFail
    },
    signer: result.pack?.review?.signed_by_profile || null,
    sign_meta: result.pack?.review?.signed_meta || null
  };
  text.textContent = JSON.stringify(summary, null, 2);
  dialog.showModal();
}

async function importReviewPackFromFile(file) {
  if (!file) return;
  const raw = await file.text();
  const result = await verifyImportedReviewPack(raw);
  addAudit("review_pack_imported", {
    file: file.name,
    integrity_ok: result.integrityOk,
    audit_ok: result.auditOk,
    tenant: result.pack?.tenant?.tenant_id || null
  });
  openPackDialog(result);
}

async function verifyImportedDeliveryPack(rawText) {
  const parsed = JSON.parse(rawText);
  const wrapperHasIntegrity = parsed && typeof parsed === "object" && "pack" in parsed;
  const pack = wrapperHasIntegrity ? parsed.pack : parsed;
  const expectedIntegrity = wrapperHasIntegrity ? parsed.integrity_sha256 : null;
  const wrapperVersion = wrapperHasIntegrity ? parsed.version || null : null;

  let integrityOk = null;
  let computedIntegrity = null;
  if (expectedIntegrity && globalThis.crypto?.subtle) {
    const txt = JSON.stringify(pack, null, 2);
    computedIntegrity = await sha256Hex(txt);
    integrityOk = computedIntegrity === expectedIntegrity;
  }

  return {
    wrapperHasIntegrity,
    expectedIntegrity,
    computedIntegrity,
    integrityOk,
    wrapperVersion,
    pack
  };
}

function openDeliveryPackDialog(result) {
  const dialog = $("deliveryPackDialog");
  const meta = $("deliveryPackMeta");
  const text = $("deliveryPackText");
  if (!dialog || !meta || !text) return;

  const pack = result.pack || {};
  const context = pack.context || {};
  const review = pack.review || {};
  const framework = context.framework || review.framework || null;
  const reqbank = context.requirement_bank || review.requirement_bank || null;
  const evidencePkg = context.evidence_package || review.evidence_package || null;

  meta.innerHTML = "";
  meta.appendChild(chip(`integrity: ${result.integrityOk === null ? "n/a" : result.integrityOk ? "OK" : "FAIL"}`));
  meta.appendChild(chip(`wrapper: ${result.wrapperVersion || "n/a"}`));
  meta.appendChild(chip(`review: ${review.status || "n/a"}`));
  meta.appendChild(chip(`tenant: ${pack.tenant?.tenant_id || "n/a"}`));
  meta.appendChild(chip(`framework: ${framework?.id || "n/a"}`));
  meta.appendChild(chip(`req: ${reqbank?.version || "n/a"} (${reqbank?.mode || "n/a"})`));

  const summary = {
    exported_at: pack.exported_at || null,
    export_policy: pack.export_policy || null,
    tenant: pack.tenant || null,
    framework,
    requirement_bank: reqbank,
    evidence_package: evidencePkg,
    review_status: review.status || null,
    signer: review.signed_by_profile || null,
    sign_meta: review.signed_meta || null,
    docgen: pack.docgen || null,
    integrity: {
      expected_sha256: result.expectedIntegrity,
      computed_sha256: result.computedIntegrity,
      ok: result.integrityOk
    },
    support_bundle_meta: pack.support_bundle_meta || null
  };
  text.textContent = JSON.stringify(summary, null, 2);
  dialog.showModal();
}

async function importDeliveryPackFromFile(file) {
  if (!file) return;
  const raw = await file.text();
  const result = await verifyImportedDeliveryPack(raw);
  addAudit("delivery_pack_imported", {
    file: file.name,
    integrity_ok: result.integrityOk,
    tenant: result.pack?.tenant?.tenant_id || null
  });
  openDeliveryPackDialog(result);
}

function syncLatestMock(opts = {}) {
  const { silent = false } = opts;
  const vers = availableReqbankVersions();
  if (!Array.isArray(vers) || vers.length === 0) {
    if (!silent) alert("未找到要求库版本列表（reqbank.meta.versions 为空）。");
    addAudit("reqbank_pull_failed", { reason: "no_versions" });
    return;
  }
  const fw = state.selectedFramework.id;
  const gov = ensureReqbankGovernanceEntry(fw);
  if (gov.freeze?.on) {
    if (!silent) alert(`要求库已冻结：${gov.freeze.reason || "无说明"}。请先解除冻结再拉取最新版。`);
    addAudit("reqbank_pull_blocked", { framework: fw, reason: "frozen" });
    return;
  }
  const oldVer = gov.approved_version;
  const newVer = vers[vers.length - 1];

  gov.staged_version = newVer;
  gov.last_pull_at = nowIso();
  gov.update_policy.last_checked_at = nowIso();
  state.req_gov[fw] = gov;

  const oldSet = new Set(currentCheckpoints(oldVer).map((c) => c.checkpoint_id));
  const newSet = new Set(currentCheckpoints(newVer).map((c) => c.checkpoint_id));
  const added = Array.from(newSet).filter((x) => !oldSet.has(x)).sort();
  const removed = Array.from(oldSet).filter((x) => !newSet.has(x)).sort();
  state.req_diff = { framework_id: fw, old_ver: oldVer, new_ver: newVer, added, removed };

  addAudit("reqbank_pulled", {
    framework: fw,
    approved_version: oldVer,
    staged_version: newVer,
    added,
    removed
  });
  addReqbankHistory(fw, { action: "pulled", detail: `from=${oldVer} to=${newVer} added=${added.length} removed=${removed.length}` });
  renderReqDiff();
  renderReqbankGovernDialog();
  if (!silent) alert(`待批准版本已切换到最新：${newVer}（已批准仍为 ${oldVer}）。`);
}

function canApproveReqbank() {
  return state.role === "qa_manager" || state.role === "ra_manager";
}

function approveReqbankMock(opts = {}) {
  const { silent = false } = opts;
  const fw = state.selectedFramework.id;
  const vers = availableReqbankVersions();
  const gov = ensureReqbankGovernanceEntry(fw);
  if (gov.freeze?.on) {
    if (!silent) alert(`要求库已冻结：${gov.freeze.reason || "无说明"}。请先解除冻结再批准。`);
    addAudit("reqbank_approve_blocked", { framework: fw, reason: "frozen" });
    return;
  }

  if (!canApproveReqbank()) {
    if (!silent) alert("当前角色无权批准要求库：仅 ra_manager / qa_manager。");
    addAudit("reqbank_approve_denied", { framework: fw, role: state.role });
    return;
  }

  if (!gov.staged_version || gov.staged_version === gov.approved_version) {
    if (!silent) alert("没有待批准版本（请先拉取最新版）。");
    addAudit("reqbank_approve_noop", { framework: fw });
    return;
  }

  const from = gov.approved_version;
  const to = gov.staged_version;
  gov.approved_version = to;
  gov.approved_at = nowIso();
  gov.staged_version = null;
  state.req_gov[fw] = gov;

  addAudit("reqbank_approved", { framework: fw, from, to, approved_by: state.role });
  addReqbankHistory(fw, { action: "approved", detail: `from=${from} to=${to} by=${state.role}` });
  if (!silent) alert(`已批准：已批准版本从 ${from} -> ${to}。`);

  state.req_diff = null;
  // If user is in approved mode, this will take effect immediately in review.
  renderReqDiff();
  renderReqbankGovernDialog();
  if (state.review) renderOutput();
}

function loadSample() {
  resetEvidenceFromSeed();
  applyDemoDraftPolicy();
  applyEvidenceOverridesToSelectedPackage();
  addAudit("sample_loaded", { package_id: state.selectedPackage.package_id });
  renderEvidence();
  renderCompatibility();
  setOutVisible(false);
  state.review = null;
  state.req_diff = null;
  renderReqDiff();
  state.run_diff = null;
  renderRunDiff();
  state.scan_findings = [];
  renderScan();
  setScanVisible(false);
  if ($("reqMode")) $("reqMode").value = state.req_mode;
  if ($("approveReqBtn")) $("approveReqBtn").disabled = !canApproveReqbank();
  state.matrix_filters = { query: "", status: "all", severity: "all", onlyGaps: "no" };
  if ($("matrixQuery")) $("matrixQuery").value = "";
  if ($("matrixStatus")) $("matrixStatus").value = "all";
  if ($("matrixSeverity")) $("matrixSeverity").value = "all";
  if ($("matrixOnlyGaps")) $("matrixOnlyGaps").value = "no";
  $("exportBtn").disabled = true;
  $("signBtn").disabled = true;
}

function onFrameworkChange() {
  const id = $("frameworkSelect").value;
  state.selectedFramework = state.frameworks.find((x) => x.id === id);
  setUiPref("selected_framework_id", id);
  const vers = availableReqbankVersions();
  const first = vers[0] || "v1";
  const gov = ensureReqbankGovernanceEntry(id);
  if (!gov.approved_version) gov.approved_version = first;
  state.selectedReqVer = gov.approved_version;
  addAudit("framework_changed", { framework: id, req_approved: state.req_gov[id].approved_version, req_mode: state.req_mode });
  state.req_diff = null;
  state.action_items = [];
  state.run_diff = null;
  state.scan_findings = [];
  renderReqDiff();
  renderActions();
  renderRunDiff();
  renderScan();
  setScanVisible(false);
  setOutVisible(false);
  state.review = null;
  $("exportBtn").disabled = true;
  $("signBtn").disabled = true;
}

function onPackageChange() {
  // Persist evidence edits from previous package into per-tenant overrides.
  syncEvidenceOverrideFromSelectedPackage();
  const id = $("packageSelect").value;
  state.selectedPackage = state.packages.find((x) => x.package_id === id);
  setUiPref("selected_package_id", id);
  addAudit("package_changed", { package_id: id });
  state.action_items = [];
  state.run_diff = null;
  state.scan_findings = [];
  renderActions();
  renderRunDiff();
  renderScan();
  setScanVisible(false);
  loadSample();
  renderLocalEvidenceTypeOptions();
  renderCompatibility();
}

function onRoleChange() {
  state.role = $("roleSelect").value;
  addAudit("role_changed", { role: state.role });
  if ($("approveReqBtn")) $("approveReqBtn").disabled = !canApproveReqbank();
  if ($("exportContentMode") && $("exportContentMode").value === "full" && !canExportFull()) {
    $("exportContentMode").value = "redacted";
    addAudit("export_content_mode_auto_downgrade", { from: "full", to: "redacted", role: state.role });
  }
  applyRoleGates();
  renderEvidence();
  renderUseCases();
  renderUseCaseResults();
  renderFlows();
  renderTemplateStudio();
  renderOutput();
}

async function onTenantChange() {
  const id = $("tenantSelect").value;
  const tenant = state.tenants.find((t) => t.tenant_id === id);
  if (!tenant) return;

  // Persist per-tenant state before switching.
  saveTenantState();

  state.selectedTenant = tenant;
  await loadTenantState(tenant.tenant_id);
  state.tenant_mapping = currentTenantMapping();
  ensureDefaultTemplateIfEmpty();
  ensureDocgenDefaults();
  renderTemplateStudio();
  renderDocgen();
  renderEvaluation();

  // Reset only the evidence package contents so two tenants don't “share approvals” in the demo.
  // Keep per-tenant governance/history/action items intact.
  resetEvidenceFromSeed();
  applyDemoDraftPolicy();
  applyEvidenceOverridesToSelectedPackage();
  renderEvidence();
  renderCompatibility();
  setOutVisible(false);
  state.review = null;
  $("exportBtn").disabled = true;
  $("signBtn").disabled = true;

  renderAudit();
  renderHistory();
  renderActions();
  renderRunDiff();
  renderReqDiff();
  renderScan();
  setScanVisible(state.scan_findings.length > 0);
  renderFlowStatus("未执行流程");
  renderUseCaseResults();
  renderTenantMappingHint();
  renderLocalEvidenceTypeOptions();
  renderCompatibility();

  addAudit("tenant_changed", { tenant_id: tenant.tenant_id });
}

function setFlowRunning(running) {
  state.flow_running = running;
  $("stopFlowBtn").disabled = !running;

  const locked = running || state.playlist_running;
  $("stopFlowBtn").disabled = !locked;

  for (const id of [
    "tenantSelect",
    "frameworkSelect",
    "packageSelect",
    "roleSelect",
    "reqMode",
    "syncBtn",
    "approveReqBtn",
    "reqbankCheckBtn",
    "reqbankSourceAddBtn",
    "reqbankSourceFileBtn",
    "exportBtn",
    "approveBtn",
    "reviewBtn",
    "signBtn",
    "scanBtn",
    "flowSpeed",
    "flowResetMode",
    "playRecommendedBtn",
    "playDemoBtn",
    "playCommonBtn",
    "playAllBtn",
    "loadSampleBtn",
    "strictMode",
    "matrixQuery",
    "matrixStatus",
    "matrixSeverity",
    "matrixOnlyGaps",
    "evPolicySaveBtn",
    "useCaseRunAllBtn",
    "useCaseExportBtn",
    "useCaseClearBtn",
    "evPolicyRequireStatus",
    "evPolicyRequireAnchor",
    "evPolicyRequireVersion",
    "evPolicyRequireEffectiveDate",
    "evPolicyRequireApplicable",
    "evPolicyRequireContent",
    "evPolicyMinPerType",
    "evPolicyStrictEnforce",
    "genActionsBtn",
    "clearActionsBtn",
    "clearHistoryBtn",
    "resetTenantBtn",
    "resetAllBtn",
    "exportEvidenceBtn",
    "importEvidenceBtn",
    "exportCompatCsvBtn",
    "refreshCompatBtn",
    "exportCompatMappingRecBtn",
    "importPackBtn",
    "deliveryPackImportBtn",
    "supportBtn",
    "viewMappingBtn",
    "exportMappingBtn",
    "exportMappingRecBtn",
    "importMappingBtn"
  ]) {
    const el = $(id);
    if (!el) continue;
    el.disabled = locked;
  }

  document.querySelectorAll(".flowRunBtn").forEach((btn) => {
    btn.classList.toggle("running", locked);
    btn.disabled = locked || isReadOnlyRole();
  });

  if (!locked) {
    $("exportBtn").disabled = !state.review || state.review.status !== "signed";
    $("signBtn").disabled = !canSign();
    renderReqDiff();
    renderFlowStatus("未执行流程");
    renderRunDiff();
    renderHistory();
  }
}

function applyFlowSpeed() {
  const v = $("flowSpeed")?.value || "normal";
  state.flow_delay_ms = v === "fast" ? 140 : 420;
  addAudit("flow_speed_changed", { speed: v, delay_ms: state.flow_delay_ms });
}

function currentResetMode() {
  return $("flowResetMode")?.value || "none";
}

function resetCurrentTenantNoConfirm() {
  const tid = state.selectedTenant?.tenant_id;
  if (!tid) return;
  const blank = {
    req_gov: {},
    req_mode: "approved",
    action_items: [],
    review_history: [],
    run_diff: null,
    req_diff: null,
    scan_findings: [],
    evidence_overrides: {},
    audit: [],
    audit_chain_last: "GENESIS",
    audit_sample: null,
    usecase_results: {}
  };
  state.tenant_store[tid] = blank;
  if (api.enabled) apiFetchJson(`/api/state/${encodeURIComponent(tid)}`, { method: "PUT", body: JSON.stringify(blank) }).catch(() => {});
  loadTenantState(tid).catch(() => {});
  initReqGovDefaults();
  state.req_mode = "approved";
  if ($("reqMode")) $("reqMode").value = state.req_mode;
  resetEvidenceFromSeed();
  applyDemoDraftPolicy();
  renderEvidence();
  renderCompatibility();
  setOutVisible(false);
  state.review = null;
  state.req_diff = null;
  state.run_diff = null;
  state.scan_findings = [];
  renderReqDiff();
  renderRunDiff();
  renderScan();
  setScanVisible(false);
  renderHistory();
  renderActions();
  renderAudit();
  renderUseCaseResults();
  addAudit("tenant_reset", { tenant_id: tid, silent: true });
}

function resetAllTenantsNoConfirm() {
  state.tenant_store = {};
  if (api.enabled) {
    const blank = {
      req_gov: {},
      req_mode: "approved",
      action_items: [],
      review_history: [],
      run_diff: null,
      req_diff: null,
      scan_findings: [],
      evidence_overrides: {},
      audit: [],
      audit_chain_last: "GENESIS",
      audit_sample: null,
      usecase_results: {}
    };
    for (const t of state.tenants || []) {
      const tid = t.tenant_id;
      if (!tid) continue;
      apiFetchJson(`/api/state/${encodeURIComponent(tid)}`, { method: "PUT", body: JSON.stringify(blank) }).catch(() => {});
    }
  }
  const tid = state.selectedTenant?.tenant_id;
  if (tid) loadTenantState(tid).catch(() => {});
  initReqGovDefaults();
  state.req_mode = "approved";
  if ($("reqMode")) $("reqMode").value = state.req_mode;
  resetEvidenceFromSeed();
  applyDemoDraftPolicy();
  renderEvidence();
  renderCompatibility();
  setOutVisible(false);
  state.review = null;
  state.req_diff = null;
  state.run_diff = null;
  state.scan_findings = [];
  renderReqDiff();
  renderRunDiff();
  renderScan();
  setScanVisible(false);
  renderHistory();
  renderActions();
  renderAudit();
  renderUseCaseResults();
  addAudit("all_tenants_reset", { silent: true });
}

function recommendedPlaylistIds() {
  // A short, high-signal route for QA/RA demos.
  // Includes: strict missing -> approve -> staged reqbank -> tenant mapping -> sign/export
  return ["demo01", "demo02", "demo05", "demo09", "demo07", "ops20"];
}

async function runPlaylist(kind) {
  if (state.playlist_running || state.flow_running) return;
  state.playlist_running = true;
  state.playlist_cancel = false;
  state.playlist_errors = 0;
  state.playlist_last_summary = null;
  setFlowRunning(false);

  const flows = (() => {
    if (kind === "recommended") {
      const ids = recommendedPlaylistIds();
      return ids.map((id) => state.flows.find((f) => f.flow_id === id)).filter(Boolean);
    }
    if (kind === "demo") return state.flows.filter((f) => f.kind === "demo");
    if (kind === "common") return state.flows.filter((f) => f.kind === "common");
    return state.flows.slice();
  })();

  addAudit("playlist_started", { kind, count: flows.length });

  try {
    const resetMode = currentResetMode();
    for (let i = 0; i < flows.length; i++) {
      if (state.playlist_cancel) break;
      if (resetMode === "tenant") resetCurrentTenantNoConfirm();
      else if (resetMode === "all") resetAllTenantsNoConfirm();
      renderFlowStatus(`播放列表：${kind}  flow=${i + 1}/${flows.length}  ${flows[i].name}`);
      try {
        await runFlow(flows[i].flow_id);
      } catch (err) {
        state.playlist_errors++;
        addAudit("playlist_flow_error", { flow_id: flows[i].flow_id, err: String(err) });
      }
      await sleep(Math.max(120, Math.floor(state.flow_delay_ms / 2)));
    }
  } finally {
    state.playlist_running = false;
    state.playlist_last_summary = {
      kind,
      canceled: state.playlist_cancel,
      errors: state.playlist_errors,
      finished_at: nowIso()
    };
    addAudit("playlist_finished", state.playlist_last_summary);
    setFlowRunning(false);
    if (!state.playlist_cancel) {
      const e = state.playlist_errors;
      if (e > 0) alert(`播放完成（存在 ${e} 个错误，详见审计日志）。`);
      else alert("播放完成。");
    }
  }
}

function setFrameworkById(frameworkId) {
  $("frameworkSelect").value = frameworkId;
  onFrameworkChange();
}

function setTenantById(tenantId) {
  $("tenantSelect").value = tenantId;
  onTenantChange();
}

function setPackageById(packageId) {
  $("packageSelect").value = packageId;
  onPackageChange();
}

function setRole(role) {
  $("roleSelect").value = role;
  onRoleChange();
}

function setMode(mode) {
  $("strictMode").value = mode;
  addAudit("mode_changed", { mode });
  renderCompatibility();
}

function setReqMode(mode) {
  $("reqMode").value = mode;
  onReqModeChange();
}

function onReqModeChange() {
  const mode = $("reqMode").value;
  state.req_mode = mode;
  addAudit("req_mode_changed", { mode });
  if (mode === "staged" && $("strictMode").value === "strict") {
    // Guardrail: staged requirements are for review preparation, not strict conclusion.
    $("strictMode").value = "assistive";
    addAudit("mode_auto_switched", { from: "strict", to: "assistive", reason: "req_mode=staged" });
  }
  if (mode === "approved") {
    const fw = state.selectedFramework.id;
    const gov = state.req_gov[fw];
    if (gov?.approved_version) state.selectedReqVer = gov.approved_version;
  }
  renderCompatibility();
  if (state.review) renderOutput();
}

function mutateEvidence(step) {
  if (!step || step.action !== "mutate") return;
  const doc = evidenceDocs().find((d) => d.doc_id === step.doc_id);
  if (!doc) return;

  if (step.op === "bump_doc_version") {
    doc.version = step.new_version || doc.version;
    addAudit("evidence_mutated", { op: step.op, doc_id: doc.doc_id, new_version: doc.version });
    renderEvidence();
    return;
  }

  if (step.op === "append_excerpt") {
    doc.excerpt = `${doc.excerpt || ""}${step.text || ""}`;
    addAudit("evidence_mutated", { op: step.op, doc_id: doc.doc_id });
    return;
  }
}

function clearFlowRunningUI() {
  document.querySelectorAll(".flowCard").forEach((c) => c.classList.remove("running"));
}

function markFlowRunning(cardIndex) {
  const list = $("flowList");
  const card = list?.children?.[cardIndex];
  if (card) card.classList.add("running");
}

const runFlow = createFlowRunner({
  getFlowById: (flowId) => state.flows.find((f) => f.flow_id === flowId),
  getFlowIndex: (flowId) => state.flows.findIndex((f) => f.flow_id === flowId),
  isFlowRunning: () => state.flow_running,
  setFlowRunning,
  setFlowCancel: (v) => {
    state.flow_cancel = v;
  },
  getFlowCancel: () => state.flow_cancel,
  clearFlowRunningUI,
  markFlowRunning,
  setFlowStatus: renderFlowStatus,
  executeScenarioStep,
  sleep,
  getFlowDelayMs: () => state.flow_delay_ms,
  addAudit
});

async function init() {
  await detectBackend();
  await ensureLoggedInIfNeeded();
  renderUserChip();
  applyRoleOptionsFromMe();
  renderPersistChip();
  renderServerChip();
  applyRoleGates();
  if (api.product_name) {
    const t = document.querySelector(".brandTitle");
    if (t) t.textContent = api.product_name;
  }

  let tenantsFromServer = null;
  if (api.enabled) {
    try {
      const r = await apiFetchJson("/api/tenants", { method: "GET" });
      if (Array.isArray(r?.tenants) && r.tenants.length > 0) tenantsFromServer = r.tenants;
    } catch {
      // ignore and fall back to static demo data
    }
  }
  state.tenants = tenantsFromServer || (await loadJson("./data/tenants.json"));
  state.tenant_mappings = await loadJson("./data/tenant_mappings.json");
  state.frameworks = await loadJson("./data/frameworks.json");
  await loadReqbankPreferServer();
  state.packages = await loadJson("./data/evidence_packages.json");
  state.packages_seed = deepClone(state.packages);
  state.flows = await loadJson("./data/flows.json");
  try {
    const useCases = await loadJson("./data/use_cases.json");
    state.use_cases = Array.isArray(useCases) ? useCases : [];
  } catch {
    state.use_cases = [];
  }

  renderServerChip();

  if (!Array.isArray(state.tenants) || state.tenants.length === 0) {
    alert("未找到租户配置（tenants.json 为空或服务器未提供 tenants）。");
    return;
  }
  state.selectedTenant = state.selectedTenant || state.tenants[0];
  applyTenantFilter();
  await loadTenantState(state.selectedTenant.tenant_id);
  ensureDefaultTemplateIfEmpty();
  applyUiPrefsToControls();
  reconcileReqGovWithReqbank();
  renderTenantMappingHint();
  renderLocalEvidenceTypeOptions();
  const auditFilters = auditFilterState();
  if ($("auditQuery")) $("auditQuery").value = auditFilters.query || "";
  if ($("auditLimit")) $("auditLimit").value = String(auditFilters.limit || 120);

  setSelectOptions($("frameworkSelect"), state.frameworks, (x) => x.id, (x) => x.name);
  $("frameworkSelect").value = state.selectedFramework?.id || state.frameworks[0].id;
  state.selectedFramework = state.selectedFramework || state.frameworks[0];
  initReqGovDefaults();
  state.selectedReqVer = state.req_gov[state.selectedFramework.id].approved_version;

  setSelectOptions($("packageSelect"), state.packages, (x) => x.package_id, (x) => x.name);
  $("packageSelect").value = state.selectedPackage?.package_id || state.packages[0].package_id;
  state.selectedPackage = state.selectedPackage || state.packages[0];
  renderTemplateStudio();

  $("reqMode").value = state.req_mode;
  $("approveReqBtn").disabled = !canApproveReqbank();

  $("tenantSelect").addEventListener("change", () => onTenantChange().catch(() => {}));
  $("frameworkSelect").addEventListener("change", onFrameworkChange);
  $("packageSelect").addEventListener("change", onPackageChange);
  $("roleSelect").addEventListener("change", onRoleChange);
  $("serverExportBtn")?.addEventListener("click", async () => {
    if (!api.enabled) return;
    const tid = state.selectedTenant?.tenant_id;
    if (!tid) return;
    try {
      // Use browser navigation for file download (keeps cookies).
      window.location.href = appUrl(`/api/export/tenant/${encodeURIComponent(tid)}`);
      addAudit("server_tenant_export_requested", { tenant_id: tid });
    } catch {
      // ignore
    }
  });
  $("serverAuditBtn")?.addEventListener("click", async () => {
    if (!api.enabled) return;
    const dlg = $("serverAuditDialog");
    const textEl = $("serverAuditText");
    const scopeSel = $("serverAuditScope");
    if (!dlg || !textEl) return;
    if (scopeSel) {
      const tid = state.selectedTenant?.tenant_id || "n/a";
      const opt = scopeSel.querySelector("option[value='tenant']");
      if (opt) opt.textContent = `当前租户（${tid}）`;
    }
    dlg.showModal();
    await refreshServerAuditTail();
  });
  $("refreshServerAuditBtn")?.addEventListener("click", () => refreshServerAuditTail().catch(() => {}));
  $("serverAuditScope")?.addEventListener("change", () => refreshServerAuditTail().catch(() => {}));
  $("serverAuditExportBtn")?.addEventListener("click", async () => {
    if (!api.enabled) return;
    const target = currentServerAuditTarget();
    const tid = target.id;
    if (!tid) return;
    try {
      window.location.href = appUrl(`/api/export/server-audit/${encodeURIComponent(tid)}?limit=2000`);
      addAudit("server_audit_export_requested", { tenant_id: tid });
    } catch {
      // ignore
    }
  });
  $("opsHandoffBtn")?.addEventListener("click", () => exportOpsHandoffPack().catch(() => {}));

  $("serverImportBtn")?.addEventListener("click", () => $("serverImportFile")?.click());
  $("serverImportFile")?.addEventListener("change", async (e) => {
    if (!api.enabled) return;
    const tid = state.selectedTenant?.tenant_id;
    const file = e.target.files?.[0];
    if (!tid || !file) return;
    try {
      const raw = await file.text();
      const json = JSON.parse(raw);
      const wrapper = json && typeof json === "object" && "pack" in json ? json : { pack: json };
      const res = await apiFetchJson(`/api/import/tenant/${encodeURIComponent(tid)}`, {
        method: "POST",
        body: JSON.stringify(wrapper)
      });
      addAudit("server_tenant_imported", { tenant_id: tid, integrity_ok: res?.integrity_ok ?? null });
      await loadTenantState(tid);
      renderTemplateStudio();
      renderTenantMappingHint();
      renderLocalEvidenceTypeOptions();
      renderEvidence();
      renderCompatibility();
      renderAudit();
      renderHistory();
      renderActions();
      renderRunDiff();
      renderReqDiff();
      renderScan();
      alert("已从服务器快照导入并刷新当前租户状态。");
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`导入失败：${String(err?.body?.error || err?.status || err)}`);
    } finally {
      e.target.value = "";
    }
  });

  $("logoutBtn")?.addEventListener("click", async () => {
    if (!api.enabled || !api.auth_required) return;
    try {
      await apiFetchJson("/api/logout", { method: "POST", body: JSON.stringify({}) });
    } catch {
      // ignore
    }
    location.reload();
  });
  $("userManagerBtn")?.addEventListener("click", async () => {
    if (!api.enabled) return;
    const dlg = $("userManagerDialog");
    if (!dlg) return;
    dlg.showModal();
    await refreshUserList();
  });
  $("refreshUsersBtn")?.addEventListener("click", () => refreshUserList().catch(() => {}));
  $("userSaveBtn")?.addEventListener("click", async () => {
    const username = $("userEditUsername").value.trim();
    const display_name = $("userEditDisplay").value.trim();
    const password = $("userEditPassword").value;
    const allowed_tenants = parseAllowedTenantsInput($("userEditTenants").value);
    const disabled = $("userEditDisabled").checked;
    const roles = collectRolesFromForm();
    if (roles.length === 0) {
      $("userManagerStatus").textContent = "请至少选择一个角色。";
      return;
    }
    try {
      await upsertUser({ username, display_name, password, allowed_tenants, disabled, roles });
      $("userManagerStatus").textContent = "已保存用户。";
      await refreshUserList();
    } catch (err) {
      $("userManagerStatus").textContent = `保存失败：${String(err?.body?.error || err?.status || err)}`;
    }
  });
  $("userClearBtn")?.addEventListener("click", clearUserForm);
  $("approveBtn").addEventListener("click", approveAllEvidence);
  $("reviewBtn").addEventListener("click", doReview);
  $("compareRegBtn")?.addEventListener("click", compareRegFrameworks);
  $("signBtn").addEventListener("click", openSignDialog);
  $("syncBtn").addEventListener("click", syncLatestMock);
  $("approveReqBtn").addEventListener("click", approveReqbankMock);
  $("reqbankGovernBtn")?.addEventListener("click", openReqbankGovernDialog);
  $("reqbankPullBtn")?.addEventListener("click", () => syncLatestMock({ silent: true }));
  $("reqbankApproveBtn")?.addEventListener("click", () => approveReqbankMock({ silent: true }));
  $("reqbankGovernSaveBtn")?.addEventListener("click", saveReqbankGovernDialog);
  $("reqbankReviewSaveBtn")?.addEventListener("click", saveReqbankReview);
  $("reqbankCheckBtn")?.addEventListener("click", markReqbankChecked);
  $("reqbankSourceAddBtn")?.addEventListener("click", () => addReqbankSourceUrl().catch(() => {}));
  $("reqbankSourceFileBtn")?.addEventListener("click", () => $("reqbankSourceFile")?.click());
  $("reqbankSourceFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await addReqbankSourceFile(file);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`添加来源文件失败：${String(err)}`);
    } finally {
      e.target.value = "";
    }
  });
  $("reqbankImportBtn")?.addEventListener("click", () => $("reqbankImportFile")?.click());
  $("reqbankImportFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importReqbankFromFile(file);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`导入要求库失败：${String(err)}`);
    } finally {
      e.target.value = "";
    }
  });
  $("reqbankExportBtn")?.addEventListener("click", () => exportReqbank().catch(() => {}));
  $("reqbankResetBtn")?.addEventListener("click", () => resetReqbankToDefault().catch(() => {}));
  $("signTemplateBtn")?.addEventListener("click", openSignTemplateDialog);
  $("signTplSaveBtn")?.addEventListener("click", saveSignTemplate);
  $("reqMode").addEventListener("change", onReqModeChange);
  $("exportBtn").addEventListener("click", exportReviewPack);
  $("loadSampleBtn").addEventListener("click", loadSample);
  $("exportMatrixCsvBtn").addEventListener("click", exportMatrixCsv);
  $("exportActionsCsvBtn").addEventListener("click", exportActionsCsv);
  $("exportReportMdBtn").addEventListener("click", exportReportMarkdown);
  $("printReportBtn").addEventListener("click", printReport);
  $("exportAuditBtn")?.addEventListener("click", exportAuditLog);
  $("auditQuery")?.addEventListener("input", (e) => {
    auditFilterState().query = e.target.value || "";
    renderAudit();
  });
  $("auditLimit")?.addEventListener("change", (e) => {
    auditFilterState().limit = Number(e.target.value) || 120;
    renderAudit();
  });
  $("deliveryBtn").addEventListener("click", () => exportDeliveryPack().catch(() => {}));
  $("viewMappingBtn").addEventListener("click", openMappingDialog);
  $("exportMappingBtn").addEventListener("click", exportTenantMapping);
  $("exportMappingRecBtn").addEventListener("click", exportMappingRecommendations);
  $("importMappingBtn").addEventListener("click", () => $("importMappingFile").click());
  $("importMappingFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importTenantMappingFromFile(file);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`导入映射失败：${String(err)}`);
    } finally {
      e.target.value = "";
    }
  });

  $("templateSelect")?.addEventListener("change", () => setCurrentTemplate($("templateSelect").value));
  $("newTemplateBtn")?.addEventListener("click", () => {
    if (isReadOnlyRole()) return;
    openTemplateEditor(defaultTemplateSkeleton());
  });
  $("editTemplateBtn")?.addEventListener("click", () => {
    if (isReadOnlyRole()) return;
    openTemplateEditor(currentTemplate() || defaultTemplateSkeleton());
  });
  $("templateExtractSummaryBtn")?.addEventListener("click", () => openTemplateExtractDialog(currentTemplate(), "current"));
  $("exportTemplateBtn")?.addEventListener("click", () => exportCurrentTemplate().catch(() => {}));
  $("importTemplateBtn")?.addEventListener("click", () => $("importTemplateFile")?.click());
  $("importTemplateFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importTemplateFromFile(file);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`导入模板失败：${String(err)}`);
    } finally {
      e.target.value = "";
    }
  });

  $("extractFromDocBtn")?.addEventListener("click", () => {
    if (isReadOnlyRole()) return;
    const id = $("extractDocSelect")?.value || "";
    const doc = evidenceDocs().find((d) => d.doc_id === id);
    if (!doc) {
      alert("请选择一个证据文档。");
      return;
    }
    const tpl = buildTemplateFromText(doc.excerpt || "", { kind: "extracted", doc_id: doc.doc_id, name: `模板（${doc.doc_id}）` });
    addAudit("template_extracted_from_doc", { doc_id: doc.doc_id, template_id: tpl.template_id });
    openTemplateEditor(tpl);
  });
  $("extractFromFileBtn")?.addEventListener("click", () => $("extractTemplateFile")?.click());
  $("extractTemplateFile")?.addEventListener("change", async (e) => {
    if (isReadOnlyRole()) return;
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await docgenReadFileText(file, { purpose: "模板提取" });
      const tpl = buildTemplateFromText(res.text || "", {
        kind: "extracted",
        file_name: res?.source?.name || file.name,
        name: `模板（${res?.source?.name || file.name}）`
      });
      addAudit("template_extracted_from_file", {
        file: res?.source?.name || file.name,
        template_id: tpl.template_id,
        parsed: res?.parsed,
        ext: res?.ext,
        chars: (res?.text || "").length,
        truncated: res?.truncated
      });
      openTemplateEditor(tpl);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      const msg = docgenFileErrorMessage(err);
      if (msg) alert(`提取失败：${msg}`);
    } finally {
      e.target.value = "";
    }
  });

  $("compareFromDocBtn")?.addEventListener("click", () => {
    const tpl = currentTemplate();
    if (!tpl) {
      alert("当前没有模板。请先新建或提取一个模板。");
      return;
    }
    const id = $("extractDocSelect")?.value || "";
    const doc = evidenceDocs().find((d) => d.doc_id === id);
    if (!doc) {
      alert("请选择一个证据文档。");
      return;
    }
    const result = compareTemplateAgainstText(tpl, doc.excerpt || "", { kind: "evidence_doc", doc_id: doc.doc_id, title: doc.title });
    addAudit("template_compared_against_doc", { template_id: tpl.template_id, doc_id: doc.doc_id, summary: result?.summary || null });
    openTemplateCompareDialog(result);
  });
  $("compareFromFileBtn")?.addEventListener("click", () => $("compareTemplateFile")?.click());
  $("compareTemplateFile")?.addEventListener("change", async (e) => {
    const tpl = currentTemplate();
    const file = e.target.files?.[0];
    if (!tpl || !file) return;
    try {
      const res = await docgenReadFileText(file, { purpose: "模板对比" });
      const result = compareTemplateAgainstText(tpl, res.text || "", { kind: "file", file: res?.source?.name || file.name });
      addAudit("template_compared_against_file", {
        template_id: tpl.template_id,
        file: res?.source?.name || file.name,
        parsed: res?.parsed,
        ext: res?.ext,
        summary: result?.summary || null
      });
      openTemplateCompareDialog(result);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      const msg = docgenFileErrorMessage(err);
      if (msg) alert(`对比失败：${msg}`);
    } finally {
      e.target.value = "";
    }
  });

  $("createEvidenceFromTemplateBtn")?.addEventListener("click", createEvidenceDraftFromTemplate);

  $("generateSkeletonBtn")?.addEventListener("click", () => {
    const tpl = currentTemplate();
    if (!tpl) {
      alert("当前没有模板。请先新建或提取一个模板。");
      return;
    }
    const dlg = $("templateSkeletonDialog");
    const pre = $("templateSkeletonText");
    if (!dlg || !pre) return;
    pre.textContent = buildTemplateSkeletonMarkdown(tpl);
    dlg.showModal();
    addAudit("template_skeleton_opened", { template_id: tpl.template_id });
  });
  $("downloadSkeletonBtn")?.addEventListener("click", () => {
    const tpl = currentTemplate();
    const pre = $("templateSkeletonText");
    if (!tpl || !pre) return;
    downloadText(`template-skeleton_${tpl.template_id}_${Date.now()}.md`, pre.textContent || "", "text/markdown");
    addAudit("template_skeleton_downloaded", { template_id: tpl.template_id });
  });

  $("docgenTypeSelect")?.addEventListener("change", () => setCurrentDocType($("docgenTypeSelect").value));
  $("docgenTypeNewBtn")?.addEventListener("click", newDocgenTypeFromForm);
  $("docgenTypeSaveBtn")?.addEventListener("click", saveDocgenTypeFromForm);
  $("docgenTypeDeleteBtn")?.addEventListener("click", deleteDocgenTypeCurrent);
  $("docgenTypeTemplate")?.addEventListener("change", () => {
    const dt = currentDocType();
    if (!dt) return;
    dt.template_id = $("docgenTypeTemplate").value || null;
    if (dt.template_id) setCurrentTemplate(dt.template_id);
    saveTenantState();
    renderDocgen();
  });
  $("docgenExtractBtn")?.addEventListener("click", docgenExtractTemplateFromDoc);
  $("docgenCompareBtn")?.addEventListener("click", docgenCompareWithDoc);
  $("docgenExtractFileBtn")?.addEventListener("click", () => $("docgenExtractFile")?.click());
  $("docgenExtractFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await docgenExtractTemplateFromFile(file);
    e.target.value = "";
  });
  $("docgenDocxTemplateSelect")?.addEventListener("change", (e) => {
    setDocgenSelectedDocxTemplate(e.target.value || null);
  });
  $("docgenDocxUploadBtn")?.addEventListener("click", () => $("docgenDocxTemplateFile")?.click());
  $("docgenDocxTemplateFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await docgenUploadDocxTemplate(file);
    e.target.value = "";
  });
  $("docgenDocxDownloadBtn")?.addEventListener("click", docgenDownloadDocxTemplate);
  $("docgenDocxDeleteBtn")?.addEventListener("click", docgenDeleteDocxTemplate);
  $("docgenDocxValidateBtn")?.addEventListener("click", openDocgenDocxValidateDialog);
  $("docgenCompareFileBtn")?.addEventListener("click", () => $("docgenCompareFile")?.click());
  $("docgenCompareFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await docgenCompareWithFile(file);
    e.target.value = "";
  });
  $("docgenRefUseBtn")?.addEventListener("click", docgenUseReferenceFromDoc);
  $("docgenRefFileBtn")?.addEventListener("click", () => $("docgenRefFile")?.click());
  $("docgenRefFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await docgenUseReferenceFromFile(file);
    e.target.value = "";
  });
  $("docgenMapRefBtn")?.addEventListener("click", docgenMapReferenceToTemplate);
  $("docgenRefClearBtn")?.addEventListener("click", docgenClearReference);
  $("docgenGenerateOverwrite")?.addEventListener("change", (e) => {
    ensureDocgenState();
    state.docgen.generate_prefs.overwrite = e.target.value === "yes";
    saveTenantState();
  });
  $("docgenGenerateBtn")?.addEventListener("click", docgenGenerateDraft);
  $("docgenAutoLinkEvidenceBtn")?.addEventListener("click", docgenAutoLinkEvidence);
  $("docgenEvidenceCheckBtn")?.addEventListener("click", renderDocgenEvidenceSummary);
  $("docgenEvidenceConflictBtn")?.addEventListener("click", openDocgenEvidenceConflictDialog);
  $("docgenEvidenceConflictRefreshBtn")?.addEventListener("click", renderDocgenEvidenceConflictList);
  $("docgenEvidenceConflictAutoBtn")?.addEventListener("click", applyDocgenEvidenceResolveBatch);
  $("docgenEvidenceConflictExportBtn")?.addEventListener("click", exportDocgenEvidenceConflictsJson);
  $("docgenEvidenceConflictExportCsvBtn")?.addEventListener("click", exportDocgenEvidenceConflictsCsv);
  $("docgenEvidenceConflictHistoryBtn")?.addEventListener("click", openDocgenEvidenceConflictHistoryDialog);
  $("docgenEvidenceConflictResetBtn")?.addEventListener("click", resetDocgenConflictFilters);
  $("docgenConflictKindFilter")?.addEventListener("change", () => {
    readDocgenConflictFiltersFromUI(true);
    renderDocgenEvidenceConflictList();
  });
  $("docgenConflictSort")?.addEventListener("change", () => {
    readDocgenConflictFiltersFromUI(true);
    renderDocgenEvidenceConflictList();
  });
  $("docgenConflictQuery")?.addEventListener("input", () => {
    readDocgenConflictFiltersFromUI(true);
    renderDocgenEvidenceConflictList();
  });
  $("docgenEvidenceConflictHistoryRefreshBtn")?.addEventListener("click", renderDocgenEvidenceConflictHistoryList);
  $("docgenEvidenceConflictHistoryExportBtn")?.addEventListener("click", exportDocgenConflictHistoryJson);
  $("docgenEvidenceConflictHistoryExportCsvBtn")?.addEventListener("click", exportDocgenConflictHistoryCsv);
  $("docgenEvidenceConflictReportBtn")?.addEventListener("click", () => exportDocgenConflictHandlingReport("md"));
  $("docgenEvidenceConflictReportJsonBtn")?.addEventListener("click", () => exportDocgenConflictHandlingReport("json"));
  $("docgenConflictHistoryMode")?.addEventListener("change", () => {
    readDocgenConflictHistoryFiltersFromUI(true);
    renderDocgenEvidenceConflictHistoryList();
  });
  $("docgenConflictHistoryLimit")?.addEventListener("change", () => {
    readDocgenConflictHistoryFiltersFromUI(true);
    renderDocgenEvidenceConflictHistoryList();
  });
  $("docgenConflictHistoryQuery")?.addEventListener("input", () => {
    readDocgenConflictHistoryFiltersFromUI(true);
    renderDocgenEvidenceConflictHistoryList();
  });
  $("docgenConflictSignBtn")?.addEventListener("click", signDocgenConflictHistory);
  ["docgenConflictSignerName", "docgenConflictSignerType", "docgenConflictSignerRole", "docgenConflictSignerNote"].forEach((id) => {
    $(id)?.addEventListener("input", () => readDocgenConflictSignerFromUI(true));
  });
  $("docgenEvidenceMatrixExportBtn")?.addEventListener("click", exportDocgenEvidenceMatrixCsv);
  $("docgenEvidenceMatrixJsonBtn")?.addEventListener("click", exportDocgenEvidenceMatrixJson);
  $("docgenEvidenceGapExportBtn")?.addEventListener("click", exportDocgenEvidenceGaps);
  $("docgenEvidenceTraceExportBtn")?.addEventListener("click", exportDocgenEvidenceTrace);
  $("docgenNormalizeBtn")?.addEventListener("click", docgenNormalizeDraft);
  $("docgenMappingBtn")?.addEventListener("click", renderDocgenMapping);
  $("docgenMappingExportBtn")?.addEventListener("click", exportDocgenMapping);
  $("docgenMappingExportCsvBtn")?.addEventListener("click", exportDocgenMappingCsv);
  $("docgenComplianceExportBtn")?.addEventListener("click", exportDocgenComplianceGaps);
  $("docgenQualityExportBtn")?.addEventListener("click", exportDocgenQualityReport);
  $("docgenDeliveryMode")?.addEventListener("change", (e) => {
    ensureDocgenState();
    state.docgen.prefs.delivery_mode = e.target.value || "off";
    saveTenantState();
    renderDocgenQuality();
  });
  $("docgenDeliveryThreshold")?.addEventListener("input", (e) => {
    ensureDocgenState();
    const v = Number(e.target.value);
    if (!Number.isFinite(v)) return;
    state.docgen.prefs.delivery_threshold = Math.max(0, Math.min(100, v));
    saveTenantState();
    renderDocgenQuality();
  });
  const onDocgenGateChange = () => {
    const rules = docgenDeliveryRules();
    rules.require_template_approved = !!$("docgenGateTemplateApproved")?.checked;
    rules.require_template_policy_ok = !!$("docgenGateTemplatePolicy")?.checked;
    rules.require_dict_approved = !!$("docgenGateDictApproved")?.checked;
    rules.require_evidence = !!$("docgenGateEvidence")?.checked;
    rules.require_product_evidence = !!$("docgenGateProductEvidence")?.checked;
    rules.require_quality_score = !!$("docgenGateQuality")?.checked;
    rules.require_docx_core_tags = !!$("docgenGateDocxTags")?.checked;
    rules.require_bundle_approved = !!$("docgenGateBundleApproved")?.checked;
    saveTenantState();
    renderDocgenQuality();
  };
  [
    "docgenGateTemplateApproved",
    "docgenGateTemplatePolicy",
    "docgenGateDictApproved",
    "docgenGateEvidence",
    "docgenGateProductEvidence",
    "docgenGateQuality",
    "docgenGateDocxTags",
    "docgenGateBundleApproved"
  ].forEach((id) => $(id)?.addEventListener("change", onDocgenGateChange));
  ["docgenApprovalRoleQa", "docgenApprovalRoleRa", "docgenApprovalRoleEng"].forEach((id) => {
    $(id)?.addEventListener("change", () => {
      ensureDocgenState();
      const roles = [];
      if ($("docgenApprovalRoleQa")?.checked) roles.push("qa_manager");
      if ($("docgenApprovalRoleRa")?.checked) roles.push("ra_manager");
      if ($("docgenApprovalRoleEng")?.checked) roles.push("engineer");
      if (roles.length === 0) roles.push("qa_manager");
      state.docgen.prefs.approval_roles = roles;
      saveTenantState();
      renderDocgenInstances();
    });
  });
  $("docgenBatchMode")?.addEventListener("change", (e) => {
    ensureDocgenState();
    state.docgen.prefs.batch_mode = e.target.value || "draft";
    saveTenantState();
  });
  $("docgenBatchImportBtn")?.addEventListener("click", () => $("docgenBatchFile")?.click());
  $("docgenBatchSampleBtn")?.addEventListener("click", docgenBatchSampleCsv);
  $("docgenBatchFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await docgenBatchImportFile(file);
    e.target.value = "";
  });
  $("docgenAutoFillBtn")?.addEventListener("click", docgenAutoFillFromEvidence);
  $("docgenPreviewBtn")?.addEventListener("click", () => {
    const payload = buildDocgenPayload();
    const tpl = currentTemplate();
    const validation = docgenValidatePayload(payload, tpl);
    renderDocgenValidation(validation);
    docgenPreviewMarkdown();
  });
  $("docgenValidateBtn")?.addEventListener("click", () => {
    const payload = buildDocgenPayload();
    const tpl = currentTemplate();
    const validation = docgenValidatePayload(payload, tpl);
    renderDocgenValidation(validation);
  });
  $("docgenRenderBtn")?.addEventListener("click", docgenRenderDownload);
  $("docgenSaveDraftBtn")?.addEventListener("click", createDocgenInstance);
  $("docgenComplianceBtn")?.addEventListener("click", renderDocgenCompliance);
  $("docgenApprovalConfirmBtn")?.addEventListener("click", submitDocgenApprovalDialog);
  $("docgenDiffBtn")?.addEventListener("click", runDocgenDiff);
  $("docgenDiffExportJsonBtn")?.addEventListener("click", () => exportDocgenDiff("json"));
  $("docgenDiffExportMdBtn")?.addEventListener("click", () => exportDocgenDiff("md"));
  $("docgenPackImportBtn")?.addEventListener("click", () => $("docgenPackImportFile")?.click());
  $("docgenPackImportFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await importDocgenPackFromFile(file);
    e.target.value = "";
  });
  $("docgenDictFromTemplateBtn")?.addEventListener("click", () => {
    const tpl = currentTemplate();
    if (!tpl) return alert("暂无模板。");
    const prev = docgenFieldDictionary();
    const dict = buildFieldDictionaryFromTemplate(tpl, prev?.meta || null);
    state.docgen.field_dictionary = dict;
    saveTenantState();
    renderDocgenFieldDictionarySummary();
    alert("已从当前模板生成字段字典。");
  });
  $("docgenDictApplyBtn")?.addEventListener("click", () => {
    const tpl = currentTemplate();
    if (!tpl) return alert("暂无模板。");
    const res = applyFieldDictionaryToTemplate(tpl);
    renderDocgenFieldDict();
    renderDocgenTemplateValidation();
    alert(`已应用字段字典，更新字段 ${res.updated} 项。`);
  });
  $("docgenDictEditBtn")?.addEventListener("click", openDocgenDictDialog);
  $("docgenDictGovernBtn")?.addEventListener("click", openDocgenDictGovernDialog);
  $("docgenDictGovernSaveBtn")?.addEventListener("click", submitDocgenDictGovernDialog);
  $("docgenDictSaveBtn")?.addEventListener("click", saveDocgenDictDialog);
  $("docgenDictExportBtn")?.addEventListener("click", () => exportDocgenFieldDictionary().catch(() => {}));
  $("docgenDictImportBtn")?.addEventListener("click", () => $("docgenDictImportFile")?.click());
  $("docgenDictCheckBtn")?.addEventListener("click", () => {
    const dict = docgenFieldDictionary();
    const meta = docgenFieldDictionaryMeta();
    const conflicts = detectFieldDictionaryConflicts(dict);
    const lines = [];
    if (conflicts.duplicate_keys.length > 0) lines.push(`重复 key：${conflicts.duplicate_keys.join("、")}`);
    if (conflicts.duplicate_aliases.length > 0) lines.push(`重复别名：${conflicts.duplicate_aliases.join("、")}`);
    if (conflicts.unmapped_fields.length > 0) lines.push(`未映射字段：${conflicts.unmapped_fields.join("、")}`);
    if (meta.status !== "approved") lines.push(`字典状态：${meta.status || "draft"}（未批准）`);
    if (lines.length === 0) lines.push("未发现冲突。");
    alert(lines.join("\n"));
  });
  $("docgenDictImportFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await importDocgenFieldDictionary(file);
    e.target.value = "";
  });
  $("docgenBundleCreateBtn")?.addEventListener("click", createDocgenBundleFromCandidates);
  $("docgenBundleSubmitBtn")?.addEventListener("click", submitDocgenBundleForReview);
  $("docgenBundleApproveBtn")?.addEventListener("click", () => openDocgenBundleApprovalDialog("approve"));
  $("docgenBundleRejectBtn")?.addEventListener("click", () => openDocgenBundleApprovalDialog("reject"));
  $("docgenBundleExportBtn")?.addEventListener("click", () => exportDocgenBundlePack(docgenSelectedBundleId()));
  $("docgenBundleImportBtn")?.addEventListener("click", () => $("docgenBundleImportFile")?.click());
  $("docgenBundleImportFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await importDocgenBundlePackFromFile(file);
    e.target.value = "";
  });
  $("docgenBundleSelect")?.addEventListener("change", (e) => setDocgenSelectedBundleId(e.target.value || null));
  $("docgenBundleApprovalConfirmBtn")?.addEventListener("click", submitDocgenBundleApprovalDialog);
  $("docgenEvidenceSelectAllBtn")?.addEventListener("click", () => {
    const listWrap = $("docgenEvidenceList");
    listWrap?.querySelectorAll("[data-docgen-evidence]").forEach((el) => {
      el.checked = true;
    });
  });
  $("docgenEvidenceClearBtn")?.addEventListener("click", () => {
    const listWrap = $("docgenEvidenceList");
    listWrap?.querySelectorAll("[data-docgen-evidence]").forEach((el) => {
      el.checked = false;
    });
  });
  $("docgenEvidenceConfirmBtn")?.addEventListener("click", () => {
    applyDocgenEvidenceSelection();
    $("docgenEvidenceDialog")?.close();
  });
  $("docgenEvidenceResolveApplyBtn")?.addEventListener("click", () => {
    applyDocgenEvidenceResolveSelection();
  });

  $("evalGoldenSelect")?.addEventListener("change", () => {
    ensureEvaluationState();
    state.evaluation.prefs.selected_set_id = $("evalGoldenSelect").value || null;
    saveTenantState();
    renderEvaluation();
  });
  $("evalCaseSelect")?.addEventListener("change", () => {
    ensureEvaluationState();
    state.evaluation.prefs.selected_case_id = $("evalCaseSelect").value || null;
    saveTenantState();
    renderEvaluation();
  });
  $("evalCreateBtn")?.addEventListener("click", () => createGoldenSetFromReview().catch(() => {}));
  $("evalImportBtn")?.addEventListener("click", () => $("evalImportFile")?.click());
  $("evalImportFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importGoldenSetFromFile(file);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`导入黄金集失败：${String(err)}`);
    } finally {
      e.target.value = "";
    }
  });
  $("evalExportBtn")?.addEventListener("click", exportGoldenSet);
  $("evalRunBtn")?.addEventListener("click", runEvaluation);
  $("evalReportBtn")?.addEventListener("click", exportEvaluationReport);

  DOCGEN_PRODUCT_INPUTS.forEach((item) => {
    $(item.id)?.addEventListener("input", (e) => {
      docgenReadProductMetaFromForm();
      const val = String(e.target.value || "").trim();
      const map = docgenProductSources();
      map[item.key] = map[item.key] || {};
      map[item.key].source = val ? "manual" : "";
      if (!val) map[item.key].sources = [];
      map[item.key].updated_at = nowIso();
      saveTenantState();
      renderDocgenProductSourcesTable();
      renderDocgenEvidenceSummary();
      renderDocgenEvidenceMatrix();
      renderDocgenQuality();
    });
  });

  $("templateGovernBtn")?.addEventListener("click", openTemplateGovernDialog);
  $("templateGovernSaveBtn")?.addEventListener("click", submitTemplateGovernDialog);
  $("templateCloneBtn")?.addEventListener("click", cloneTemplateAsNewVersion);
  $("templateValidateBtn")?.addEventListener("click", () => validateTemplateEditorText());
  $("templateExtractPreviewBtn")?.addEventListener("click", () => {
    const obj = readTemplateFromEditor();
    if (!obj) {
      alert("模板 JSON 解析失败，请先修复格式。");
      return;
    }
    openTemplateExtractDialog(obj, "editor");
  });
  $("templateExtractRefreshBtn")?.addEventListener("click", refreshTemplateExtractDialog);
  $("templateExtractApplyBtn")?.addEventListener("click", applyFieldNormalizationPlan);
  $("templateExtractCancelBtn")?.addEventListener("click", cancelFieldNormalizationPlan);
  $("templateExtractUndoBtn")?.addEventListener("click", undoFieldNormalizationPlan);
  $("templateSaveBtn")?.addEventListener("click", () => {
    if (isReadOnlyRole()) return;
    const res = validateTemplateEditorText();
    if (!res.ok) return;
    const tpl = res.obj;
    tpl.created_at = tpl.created_at || nowIso();
    tpl.updated_at = nowIso();
    upsertTemplate(tpl);
    renderTemplateStudio();
    $("templateEditorDialog")?.close();
  });
  $("scanBtn").addEventListener("click", runEvidenceScan);
  $("evPolicySaveBtn")?.addEventListener("click", saveEvidencePolicyFromForm);
  $("importBtn").addEventListener("click", importLocalFileAsEvidence);
  $("strictMode")?.addEventListener("change", () => setUiPref("strict_mode", $("strictMode")?.value || "strict"));
  $("refreshCompatBtn").addEventListener("click", renderCompatibility);
  $("compatOnlyNeeded").addEventListener("change", renderCompatibility);
  $("exportCompatCsvBtn").addEventListener("click", exportCompatibilityCsv);
  $("supportBtn").addEventListener("click", exportSupportBundle);
  $("exportCompatMappingRecBtn").addEventListener("click", exportMappingRecommendations);
  $("resetTenantBtn").addEventListener("click", resetCurrentTenant);
  $("resetAllBtn").addEventListener("click", resetAllTenants);
  $("exportEvidenceBtn").addEventListener("click", () => exportEvidenceBundle().catch(() => {}));
  $("importEvidenceBtn").addEventListener("click", () => $("importEvidenceFile").click());
  $("localCacheBtn")?.addEventListener("click", openLocalCacheDialog);
  $("clearLocalCachePkgBtn")?.addEventListener("click", () => clearLocalCache("package"));
  $("clearLocalCacheTenantBtn")?.addEventListener("click", () => clearLocalCache("tenant"));
  $("exportContentMode").addEventListener("change", onExportContentModeChange);
  $("healthBtn")?.addEventListener("click", openHealthDialog);
  $("healthRefreshBtn")?.addEventListener("click", () => loadHealthStatus().catch(() => {}));
  $("metricsExportBtn")?.addEventListener("click", () => exportMetricsSnapshot().catch(() => {}));
  $("deliveryManifestBtn")?.addEventListener("click", () => exportDeliveryManifest().catch(() => {}));
  $("configWizardBtn")?.addEventListener("click", openConfigWizard);
  $("backupListBtn")?.addEventListener("click", openBackupDialog);
  $("backupRefreshBtn")?.addEventListener("click", () => loadBackupList().catch(() => {}));
  $("backupRunBtn")?.addEventListener("click", () => runBackupNow().catch(() => {}));
  $("backupRunNowBtn")?.addEventListener("click", () => runBackupNow().catch(() => {}));
  $("cfgGenerateBtn")?.addEventListener("click", generateConfigJson);
  $("cfgDownloadBtn")?.addEventListener("click", () => {
    const cfg = generateConfigJson();
    downloadText("config.json", JSON.stringify(cfg, null, 2), "application/json");
  });
  $("importEvidenceFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importEvidenceBundleFromFile(file);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`导入证据包失败：${String(err)}`);
    } finally {
      e.target.value = "";
    }
  });
  $("importPackBtn").addEventListener("click", () => $("importPackFile").click());
  $("importPackFile").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importReviewPackFromFile(file);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`导入失败：${String(err)}`);
    } finally {
      e.target.value = "";
    }
  });
  $("deliveryPackImportBtn")?.addEventListener("click", () => $("deliveryPackFile")?.click());
  $("deliveryPackFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importDeliveryPackFromFile(file);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(err);
      alert(`交付包验证失败：${String(err)}`);
    } finally {
      e.target.value = "";
    }
  });
  $("matrixQuery").addEventListener("input", (e) => {
    state.matrix_filters.query = e.target.value;
    if (state.review) renderOutput();
  });
  $("matrixStatus").addEventListener("change", (e) => {
    state.matrix_filters.status = e.target.value;
    if (state.review) renderOutput();
  });
  $("matrixSeverity").addEventListener("change", (e) => {
    state.matrix_filters.severity = e.target.value;
    if (state.review) renderOutput();
  });
  $("matrixOnlyGaps").addEventListener("change", (e) => {
    state.matrix_filters.onlyGaps = e.target.value;
    if (state.review) renderOutput();
  });
  $("auditSampleBtn")?.addEventListener("click", generateAuditSample);
  $("auditSampleExportBtn")?.addEventListener("click", exportAuditSample);
  $("useCaseRunAllBtn")?.addEventListener("click", runAllUseCases);
  $("useCaseExportBtn")?.addEventListener("click", exportUseCaseResults);
  $("useCaseClearBtn")?.addEventListener("click", clearUseCaseResults);
  $("genActionsBtn").addEventListener("click", () => {
    if (!state.review) return;
    ensureActionItemsFromGaps(state.review.gaps || []);
    renderActions();
  });
  $("clearActionsBtn").addEventListener("click", () => {
    state.action_items = [];
    addAudit("action_items_cleared", {});
    renderActions();
  });
  $("exportWritebackBtn").addEventListener("click", exportQmsWritebackPayload);
  $("clearHistoryBtn").addEventListener("click", () => {
    state.review_history = [];
    state.run_diff = null;
    addAudit("history_cleared", {});
    renderHistory();
    renderRunDiff();
  });
  $("stopFlowBtn").addEventListener("click", () => {
    if (!state.flow_running && !state.playlist_running) return;
    state.flow_cancel = true;
    state.playlist_cancel = true;
    addAudit("flow_cancel_requested", { playlist: state.playlist_running });
  });
  $("flowSpeed").addEventListener("change", applyFlowSpeed);
  $("flowResetMode").addEventListener("change", () => addAudit("flow_reset_mode_changed", { mode: currentResetMode() }));
  $("playRecommendedBtn").addEventListener("click", () => runPlaylist("recommended"));
  $("playDemoBtn").addEventListener("click", () => runPlaylist("demo"));
  $("playCommonBtn").addEventListener("click", () => runPlaylist("common"));
  $("playAllBtn").addEventListener("click", () => runPlaylist("all"));

  $("closeDialog").addEventListener("click", () => $("docDialog").close());
  $("closeReqDialog").addEventListener("click", () => $("reqDialog").close());
  $("closeMappingDialog").addEventListener("click", () => $("mappingDialog").close());
  $("closeEditDialog").addEventListener("click", () => $("editDialog").close());
  $("closePackDialog").addEventListener("click", () => $("packDialog").close());
  $("closeDeliveryPackDialog").addEventListener("click", () => $("deliveryPackDialog").close());
  $("closeCheckpointTraceDialog")?.addEventListener("click", () => $("checkpointTraceDialog")?.close());
  $("signConfirmBtn")?.addEventListener("click", submitSignDialog);
  $("closeBundleDialog").addEventListener("click", () => $("bundleDialog").close());
  $("saveEditBtn").addEventListener("click", saveEvidenceEdit);
  $("deleteLocalBtn").addEventListener("click", () => {
    const id = state._editing_doc_id;
    if (!id) return;
    deleteEvidence(id, { confirmFirst: true });
    $("editDialog").close();
    state._editing_doc_id = null;
  });
  $("docDialog").addEventListener("click", (e) => {
    const rect = $("docDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("docDialog").close();
  });
  $("reqDialog").addEventListener("click", (e) => {
    const rect = $("reqDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("reqDialog").close();
  });
  $("mappingDialog").addEventListener("click", (e) => {
    const rect = $("mappingDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("mappingDialog").close();
  });
  $("editDialog").addEventListener("click", (e) => {
    const rect = $("editDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("editDialog").close();
  });
  $("packDialog").addEventListener("click", (e) => {
    const rect = $("packDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("packDialog").close();
  });
  $("deliveryPackDialog").addEventListener("click", (e) => {
    const rect = $("deliveryPackDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("deliveryPackDialog").close();
  });
  $("checkpointTraceDialog")?.addEventListener("click", (e) => {
    const rect = $("checkpointTraceDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("checkpointTraceDialog").close();
  });
  $("bundleDialog").addEventListener("click", (e) => {
    const rect = $("bundleDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("bundleDialog").close();
  });

  loadSample();
  renderTemplateStudio();
  renderEvaluation();
  $("deliveryBtn").disabled = true;
  setUiPref("strict_mode", $("strictMode")?.value || "strict");
  renderReqDiff();
  renderUseCases();
  renderUseCaseResults();
  renderFlows();
  renderActions();
  renderFlowStatus("未执行流程");
  applyFlowSpeed();
  onExportContentModeChange();
  addAudit("app_initialized", { framework: state.selectedFramework.id, pkg: state.selectedPackage.package_id });
}

async function refreshServerAuditTail() {
  const textEl = $("serverAuditText");
  if (!api.enabled || !textEl) return;
  const target = currentServerAuditTarget();
  const tid = target.id;
  if (!tid) {
    textEl.textContent = "未选择租户。";
    return;
  }
  textEl.textContent = "加载中…";
  try {
    const data = await apiFetchJson(`/api/server-audit/${encodeURIComponent(tid)}?limit=200`, { method: "GET" });
    textEl.textContent = JSON.stringify({ scope: target.label, entries: data?.entries || [] }, null, 2);
  } catch (e) {
    textEl.textContent = `加载失败：${String(e?.body?.error || e?.status || e)}`;
  }
}

init().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  alert(`初始化失败：${String(e)}`);
});
