const $ = (id) => document.getElementById(id);

const state = {
  tenants: [],
  documents: [],
  samples: [],
  selectedTenant: null,
  mapping: null,
  mapping_text_from_file: null,
  currentRole: null,
  draft: null,
  audit: [],
  writeback: null,
  audit_chain_last: "GENESIS",
  replay_report: null,
  poc_pack: null,
  isolation_report: null,
  deploy_pack: null,
  quote: null,
  admin: {
    auth_mode: "custom",
    session_timeout_min: 60,
    export_policy: "qa_ra_only",
    version: {
      model: "demo-local-rag-v1",
      prompt: "prompt-v1",
      rules: "rules-v1",
      index: "index-v1"
    },
    history: []
  },
  support_bundle: null
};

function nowIso() {
  return new Date().toISOString();
}

async function sha256Hex(text) {
  const enc = new TextEncoder();
  const data = enc.encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function shortHash(h) {
  if (!h || typeof h !== "string") return String(h);
  return `${h.slice(0, 10)}…${h.slice(-6)}`;
}

function addAudit(event, details = {}) {
  // Best-effort hash chain (tamper-evident). Real product should sign with keys / WORM storage.
  const entry = { ts: nowIso(), event, details };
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
    })
    .catch(() => {
      state.audit.unshift(entry);
      renderAudit();
    });
}

function setJsonPreview(elId, obj) {
  const el = $(elId);
  if (!el) return;
  el.textContent = JSON.stringify(obj, null, 2);
}

function safeText(elId, text) {
  const el = $(elId);
  if (!el) return;
  el.textContent = String(text ?? "");
}

function downloadJson(filename, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function demoDelayMs() {
  const speed = $("demoSpeed")?.value || "normal";
  if (speed === "fast") return 260;
  if (speed === "slow") return 900;
  return 520;
}

function runnerLog(line) {
  const el = $("runnerLog");
  if (!el) return;
  const prefix = new Date().toLocaleTimeString();
  const next = `${prefix}  ${line}`;
  const lines = (el.textContent || "").split("\n").filter(Boolean);
  lines.unshift(next);
  el.textContent = lines.slice(0, 120).join("\n");
}

function clearRunnerLog() {
  const el = $("runnerLog");
  if (!el) return;
  el.textContent = "";
}

function highlight(id, ms = 900) {
  const el = typeof id === "string" ? $(id) : id;
  if (!el) return;
  el.classList.add("highlight");
  setTimeout(() => el.classList.remove("highlight"), ms);
}

function setDetailsOpen(detailsId, open) {
  const el = $(detailsId);
  if (!el) return;
  el.open = !!open;
}

function renderAudit() {
  const lines = state.audit
    .slice(0, 80)
    .map((e) => {
      const hash = e.chain_hash ? `  chain=${shortHash(e.chain_hash)}` : "";
      return `${e.ts}  ${e.event}${hash}  ${JSON.stringify(e.details)}`;
    });
  $("auditLog").textContent = lines.join("\n");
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

function normalizeCsv(value) {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function labelForChangeType(commonValue) {
  const mapping = state.mapping;
  const entries = Object.entries(mapping.term_mapping?.change_type || {});
  const hit = entries.find(([, v]) => v === commonValue);
  return hit ? hit[0] : commonValue;
}

function sampleById(sampleId) {
  return state.samples.find((s) => s.sample_id === sampleId) || null;
}

function buildTenantPayloadFromForm() {
  const m = state.mapping;
  const map = m.field_mapping || {};

  const payload = {};
  const titleKey = map["change.title"] || "title";
  const descKey = map["change.description"] || "description";
  const typeKey = map["change.change_type"] || "changeType";
  const sevKey = map["change.severity"] || "severity";
  const prodKey = map["change.scope.products"] || "products";
  const procKey = map["change.scope.processes"] || "processes";

  payload[titleKey] = $("changeTitle").value.trim();
  payload[descKey] = $("description").value.trim();
  payload[typeKey] = $("changeType").value; // tenant label in UI
  payload[sevKey] = $("severity").value;
  payload[prodKey] = $("products").value.trim();
  payload[procKey] = $("processes").value.trim();

  return payload;
}

function applyMappingToCommonChange(tenantPayload) {
  const m = state.mapping;
  const map = m.field_mapping || {};

  function getByCommonPath(commonPath) {
    const key = map[commonPath];
    if (!key) return undefined;
    return tenantPayload[key];
  }

  const typeLabel = getByCommonPath("change.change_type");
  const commonType = typeLabel
    ? m.term_mapping?.change_type?.[typeLabel] || typeLabel
    : undefined;

  const common = {
    change_id: `CHG-DEMO-${Math.floor(1000 + Math.random() * 9000)}`,
    title: getByCommonPath("change.title") || "",
    description: getByCommonPath("change.description") || "",
    reason: getByCommonPath("change.reason") || "效率提升/风险降低（demo）",
    change_type: commonType || "",
    severity: getByCommonPath("change.severity") || "medium",
    scope: {
      products: normalizeCsv(getByCommonPath("change.scope.products") || ""),
      processes: normalizeCsv(getByCommonPath("change.scope.processes") || "")
    },
    attachments: getByCommonPath("change.attachments") || []
  };

  return common;
}

function userHasAccess(doc, role) {
  if (!doc.access_roles || doc.access_roles.length === 0) return true;
  return doc.access_roles.includes(role);
}

function currentTenantId() {
  return state.selectedTenant?.company_id || state.mapping?.tenant?.company_id || null;
}

function docInTenant(doc, tenantId) {
  // Missing tenant_id is treated as shared (demo convenience).
  return !doc.tenant_id || doc.tenant_id === tenantId;
}

function getDoc(docId, version) {
  const tenantId = currentTenantId();
  return (
    state.documents.find(
      (d) =>
        d.doc_id === docId &&
        d.version === version &&
        (tenantId ? docInTenant(d, tenantId) : true)
    ) || null
  );
}

function effectiveDocsFor(role) {
  const tenantId = currentTenantId();
  return state.documents.filter((d) => {
    if (tenantId && !docInTenant(d, tenantId)) return false;
    return d.status === "effective" && userHasAccess(d, role);
  });
}

function draftDocsFor(role) {
  const tenantId = currentTenantId();
  return state.documents.filter((d) => {
    if (tenantId && !docInTenant(d, tenantId)) return false;
    return d.status === "draft" && userHasAccess(d, role);
  });
}

function approveDocument(docId) {
  const doc = state.documents.find((d) => d.doc_id === docId);
  if (!doc) return false;
  if (doc.status !== "draft") return false;
  doc.status = "effective";
  addAudit("document_approved", { doc_id: doc.doc_id, version: doc.version, doc_type: doc.doc_type });
  runnerLog(`已批准并入索引：${doc.doc_id} v${doc.version}`);
  renderIngestQueue();
  renderHealthPanel();
  return true;
}

function renderIngestQueue() {
  const el = $("ingestQueue");
  if (!el) return;

  const docs = draftDocsFor(state.currentRole || "qa_manager");
  if (docs.length === 0) {
    el.innerHTML = `<div class="empty">当前角色下没有“待批准”的受控文件。</div>`;
    return;
  }

  el.innerHTML = "";
  for (const d of docs) {
    const row = document.createElement("div");
    row.className = "ingestRow";

    const left = document.createElement("div");
    const title = document.createElement("div");
    title.className = "ingestTitle";
    title.textContent = `${d.doc_id} · ${d.title}`;

    const meta = document.createElement("div");
    meta.className = "ingestMeta";
    meta.textContent = `doc_type=${d.doc_type}  version=${d.version}  status=${d.status}  location=${d.location}`;

    const hint = document.createElement("div");
    hint.className = "ingestHint";
    hint.textContent = "批准后：进入可检索索引，可被引用为证据；否则只能存储但不用于结论。";

    left.appendChild(title);
    left.appendChild(meta);
    left.appendChild(hint);

    const btn = document.createElement("button");
    btn.className = "btn primary";
    btn.textContent = "批准并入索引";
    btn.addEventListener("click", () => approveDocument(d.doc_id));

    row.appendChild(left);
    row.appendChild(btn);
    el.appendChild(row);
  }
}

function findEvidence({ role, docTypes, processes, products, keywords, max }) {
  const docs = effectiveDocsFor(role);
  const wantedTypes = new Set(docTypes || []);
  const wantedProcesses = new Set(processes || []);
  const wantedProducts = new Set(products || []);
  const tokens = (keywords || [])
    .join(" ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const scored = docs
    .map((d) => {
      let score = 0;
      if (wantedTypes.size > 0 && wantedTypes.has(d.doc_type)) score += 4;
      if (
        wantedProcesses.size > 0 &&
        d.processes?.some((p) => wantedProcesses.has(p))
      )
        score += 2;
      if (
        wantedProducts.size > 0 &&
        d.products?.some((p) => wantedProducts.has(p))
      )
        score += 2;
      for (const t of tokens) {
        if ((d.title || "").toLowerCase().includes(t)) score += 1;
        if ((d.excerpt || "").toLowerCase().includes(t)) score += 1;
      }
      return { d, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, max).map((x) => x.d);
}

function riskModeAdjustments(mode) {
  if (mode === "conservative")
    return { extraDocTypes: ["training", "record"], cap: 12 };
  if (mode === "precise") return { extraDocTypes: [], cap: 6 };
  return { extraDocTypes: ["record"], cap: 8 };
}

function suggestOwner(docType) {
  if (docType === "ra_submission") return "ra_manager";
  if (docType === "validation") return "qa_manager";
  if (docType === "training") return "qa_manager";
  if (docType === "work_instruction") return "process_engineer";
  return "qa_manager";
}

function categoryForDocType(docType) {
  if (docType === "validation") return "Verification/Validation";
  if (docType === "training") return "Training";
  if (docType === "ra_submission") return "RA/Submission";
  if (docType === "supplier_eval") return "Suppliers";
  return "Documents";
}

function evidenceDocIdForFlow(flowId) {
  // Hard-coded evidence targets to make the demo deterministic.
  const m = {
    flow_01_process: ["WI-PRD-012", "3.2"],
    flow_02_material: ["SOP-SUP-003", "1.0"],
    flow_03_software: ["REG-TECH-020", "4.0"],
    flow_04_design: ["REG-OTH-010", "2.0"],
    flow_05_ster: ["VAL-STR-002", "1.0"],
    flow_06_pack: ["WI-PKG-003", "2.4"],
    flow_07_label: ["SOP-LBL-002", "1.8"],
    flow_08_insp: ["WI-INSP-006", "1.9"],
    flow_09_eqp: ["SOP-EQP-010-O", "1.0"],
    flow_10_form: ["FRM-QA-001", "1.0"],

    flow_11_pack_material: ["WI-PKG-003", "2.4"],
    flow_12_gauge: ["SOP-EQP-010", "5.2"],
    flow_13_ifu: ["SOP-LBL-002", "1.8"],
    flow_14_outsource_ster: ["SOP-SUP-003", "1.0"],
    flow_15_fixture: ["VAL-OTH-030", "1.0"],
    flow_16_cleaning: ["VAL-CLN-001", "1.0"],
    flow_17_env: ["SOP-ENV-001", "1.4"],
    flow_18_report: ["VAL-SW-001", "1.1"],
    flow_19_dhf_tpl: ["DHF-OTH-001", "1.0"],
    flow_20_dmr_route: ["DMR-INT-001", "2.0"]
  };
  return m[flowId] || null;
}

function buildTasks(change, impactItems, missingItems, approvalGates) {
  const tasks = [];
  const roleMap = state.mapping.role_mapping || {};

  function displayRole(roleId) {
    return roleMap[roleId] ? `${roleMap[roleId]}（映射）` : roleId;
  }

  const approvals = Array.from(approvalGates).map(displayRole);
  if (approvals.length > 0) {
    tasks.push({
      title: "影响分析评审与签发",
      owner: approvals.join(" / "),
      rationale: "草稿必须由授权角色确认签发后生效。"
    });
  }

  if (missingItems.length > 0) {
    tasks.push({
      title: "补齐缺失的受控证据",
      owner: displayRole("qa_manager"),
      rationale: "存在“信息不足”的条目，需要补充有效受控文件/元数据后再出结论。"
    });
  }

  tasks.push({
    title: "写回变更单并进入下一节点",
    owner: displayRole("qa_manager"),
    rationale: `将影响清单与任务写回变更单：${change.change_id || "（demo）"}`
  });

  return tasks;
}

function buildImpactDraft(change) {
  const role = state.currentRole;
  const mapping = state.mapping;
  const mode = $("riskMode").value;
  const adj = riskModeAdjustments(mode);

  const templates = (mapping.impact_templates || []).filter((t) => t.enabled);
  const base = templates.find((t) => t.template_id === "v1.base") || templates[0];
  const matchedRules = (base?.rules || []).filter((r) => {
    return r.when?.change_type ? r.when.change_type === change.change_type : true;
  });

  const impactDocTypes = new Set();
  const approvalGates = new Set();
  for (const r of matchedRules) {
    (r.then?.impact_doc_types || []).forEach((x) => impactDocTypes.add(x));
    (r.then?.approval_gates || []).forEach((x) => approvalGates.add(x));
  }
  adj.extraDocTypes.forEach((x) => impactDocTypes.add(x));

  const products = change.scope?.products || [];
  const processes = change.scope?.processes || [];
  const keywords = [change.title, change.description, change.reason].filter(Boolean);

  const impactItems = [];
  const missingItems = [];

  for (const dt of Array.from(impactDocTypes)) {
    const evidenceDocs = findEvidence({
      role,
      docTypes: [dt],
      processes,
      products,
      keywords,
      max: 2
    });

    if (evidenceDocs.length === 0) {
      missingItems.push({
        category: categoryForDocType(dt),
        doc_type: dt,
        title: `信息不足：需要 ${dt} 类有效受控文件`,
        rationale: "无可引用的有效受控文件版本，需补充/上收/标注元数据后再生成结论。",
        confidence: null,
        evidence: []
      });
      continue;
    }

    impactItems.push({
      category: categoryForDocType(dt),
      title: `受影响文件（${dt}）`,
      rationale: "该变更与受控过程/文件存在依赖关系，需评审并可能更新/再发布。",
      confidence: mode === "precise" ? "中" : "高",
      owner_suggestion: suggestOwner(dt),
      approval_gate: Array.from(approvalGates),
      evidence: evidenceDocs.map((d) => ({
        doc_id: d.doc_id,
        title: d.title,
        version: d.version,
        status: d.status,
        location: d.location
      }))
    });
  }

  const tasks = buildTasks(change, impactItems, missingItems, approvalGates);
  const cappedImpact = impactItems.slice(0, adj.cap);
  const cappedMissing = missingItems.slice(0, Math.max(0, adj.cap - cappedImpact.length));

  return {
    draft_id: `draft_${Math.random().toString(16).slice(2)}`,
    status: "draft",
    created_at: nowIso(),
    tenant: mapping.tenant,
    role,
    change,
    impact_items: cappedImpact.concat(cappedMissing),
    tasks,
    model_meta: {
      mode,
      rule_template: base?.template_id || "unknown",
      evidence_policy: "no-evidence-no-conclusion"
    }
  };
}

function chip(text) {
  const el = document.createElement("div");
  el.className = "chip";
  el.textContent = text;
  return el;
}

function openEvidence(docId, version) {
  const doc = getDoc(docId, version);
  const dialog = $("evidenceDialog");
  if (!doc) return;

  const allowed = userHasAccess(doc, state.currentRole);
  const metaEl = $("evidenceMeta");
  metaEl.innerHTML = "";

  metaEl.appendChild(chip(`doc_id: ${doc.doc_id}`));
  metaEl.appendChild(chip(`title: ${doc.title}`));
  metaEl.appendChild(chip(`doc_type: ${doc.doc_type}`));
  metaEl.appendChild(chip(`version: ${doc.version}`));
  metaEl.appendChild(chip(`status: ${doc.status}`));
  metaEl.appendChild(chip(`location: ${doc.location}`));
  if (doc.anchor_hint) metaEl.appendChild(chip(`anchor: ${doc.anchor_hint}`));
  if (doc.sha256) metaEl.appendChild(chip(`sha256: ${doc.sha256.slice(0, 18)}…`));
  metaEl.appendChild(chip(`access: ${allowed ? "allowed" : "blocked"}`));

  $("evidenceText").textContent = allowed
    ? (doc.excerpt || "（无内容片段）")
    : "权限不足：当前角色无权查看该受控文件内容。";

  addAudit("evidence_opened", { doc_id: docId, version, allowed });
  dialog.showModal();
}

function renderImpactCard(item) {
  const card = document.createElement("div");
  card.className = "card";

  const top = document.createElement("div");
  top.className = "cardTop";

  const title = document.createElement("div");
  title.className = "cardTitle";
  title.textContent = item.title;

  const pill = document.createElement("div");
  pill.className = "pill";
  pill.textContent = item.confidence ? `置信度：${item.confidence}` : "信息不足";

  top.appendChild(title);
  top.appendChild(pill);
  card.appendChild(top);

  const body = document.createElement("div");
  body.className = "cardBody";
  body.textContent = item.rationale || "";
  card.appendChild(body);

  const evRow = document.createElement("div");
  evRow.className = "evidenceRow";

  if (item.evidence && item.evidence.length > 0) {
    for (const ev of item.evidence) {
      const btn = document.createElement("button");
      const doc = getDoc(ev.doc_id, ev.version);
      const allowed = doc ? userHasAccess(doc, state.currentRole) : false;
      const stale = doc ? doc.status !== "effective" : true;
      btn.className = allowed && !stale ? "evBtn" : "evBtn blocked";
      btn.textContent = `${ev.doc_id} · v${ev.version}`;
      btn.addEventListener("click", () => openEvidence(ev.doc_id, ev.version));
      evRow.appendChild(btn);
    }
  } else {
    const btn = document.createElement("button");
    btn.className = "evBtn blocked";
    btn.textContent = "无可引用证据";
    btn.disabled = true;
    evRow.appendChild(btn);
  }

  card.appendChild(evRow);
  return card;
}

function renderImpactGroups(items) {
  const groups = new Map();
  for (const it of items) {
    const k = it.category || "Documents";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }

  const order = ["Documents", "Verification/Validation", "Training", "RA/Submission", "Suppliers"];
  const entries = Array.from(groups.entries()).sort((a, b) => {
    const ia = order.indexOf(a[0]);
    const ib = order.indexOf(b[0]);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });

  const container = $("impactGroups");
  container.innerHTML = "";
  for (const [name, arr] of entries) {
    const header = document.createElement("div");
    header.className = "groupHeader";

    const left = document.createElement("div");
    left.className = "groupName";
    left.textContent = name;

    const right = document.createElement("div");
    right.className = "groupHint";
    right.textContent = `${arr.length} 项`;

    header.appendChild(left);
    header.appendChild(right);
    container.appendChild(header);

    const cards = document.createElement("div");
    cards.className = "cards";
    for (const it of arr) cards.appendChild(renderImpactCard(it));
    container.appendChild(cards);
  }
}

function renderTaskCard(task) {
  const card = document.createElement("div");
  card.className = "card";

  const top = document.createElement("div");
  top.className = "cardTop";

  const title = document.createElement("div");
  title.className = "cardTitle";
  title.textContent = task.title;

  const pill = document.createElement("div");
  pill.className = "pill";
  pill.textContent = `责任：${task.owner}`;

  top.appendChild(title);
  top.appendChild(pill);
  card.appendChild(top);

  const body = document.createElement("div");
  body.className = "cardBody";
  body.textContent = task.rationale || "";
  card.appendChild(body);

  return card;
}

function canSign() {
  if (!state.draft) return false;
  if (state.draft.status !== "draft") return false;
  if (state.draft.stale_evidence_count && state.draft.stale_evidence_count > 0) return false;
  return state.currentRole === "qa_manager" || state.currentRole === "ra_manager";
}

function computeStaleEvidenceCount(draft) {
  let stale = 0;
  for (const it of draft.impact_items || []) {
    for (const ev of it.evidence || []) {
      const doc = getDoc(ev.doc_id, ev.version);
      if (!doc || doc.status !== "effective") stale += 1;
    }
  }
  return stale;
}

function renderDraft() {
  const d = state.draft;
  if (!d) return;

  $("draftEmpty").classList.add("hidden");
  $("draft").classList.remove("hidden");

  d.stale_evidence_count = computeStaleEvidenceCount(d);
  $("draftStatus").textContent = `状态：${d.status === "signed" ? "已签发" : "草稿"}`;
  $("draftTenant").textContent = `租户：${d.tenant.name}`;
  $("draftRole").textContent = `角色：${state.currentRole}`;
  $("draftTime").textContent = `生成时间：${new Date(d.created_at).toLocaleString()}`;

  const stale = d.stale_evidence_count || 0;
  const bannerId = "staleBanner";
  let banner = $(bannerId);
  if (!banner) {
    banner = document.createElement("div");
    banner.id = bannerId;
    banner.className = "banner";
    const draftEl = $("draft");
    const meta = draftEl.querySelector(".draftMeta");
    draftEl.insertBefore(banner, meta?.nextSibling || draftEl.firstChild);
  }
  if (stale > 0) {
    banner.innerHTML =
      `<strong>引用失效提示：</strong>发现 ${stale} 条引用不再是“当前有效版本”。` +
      ` 请重新生成草稿并重新签发后再写回。`;
    banner.style.display = "";
  } else {
    banner.style.display = "none";
  }

  renderImpactGroups(d.impact_items);

  const taskEl = $("taskList");
  taskEl.innerHTML = "";
  for (const t of d.tasks) taskEl.appendChild(renderTaskCard(t));

  $("exportBtn").disabled = false;
  $("signBtn").disabled = !canSign();
  $("writebackBtn").disabled = d.status !== "signed";

  if (state.writeback) setJsonPreview("writebackPreview", state.writeback);
}

function exportAuditPack() {
  if (!state.draft) return;

  const policy = $("exportPolicy")?.value || $("dlpMode")?.value || state.admin.export_policy || "qa_ra_only";
  if (
    (policy === "qa_ra_only" &&
      !(state.currentRole === "qa_manager" || state.currentRole === "ra_manager")) ||
    (policy === "admin_only" && state.currentRole !== "qa_manager")
  ) {
    addAudit("export_blocked_by_dlp", { role: state.currentRole });
    alert("DLP：当前角色无权导出审计包。请由 QA/RA 导出。");
    return;
  }

  const watermark = $("watermarkMode")?.value || "on";
  const pack = {
    exported_at: nowIso(),
    tenant: state.mapping.tenant,
    current_role: state.currentRole,
    input_change: state.draft.change,
    output_draft: state.draft,
    audit_log: state.audit,
    audit_chain_last_hash: state.audit_chain_last,
    watermark:
      watermark === "on"
        ? `DEMO ONLY · ${state.mapping.tenant.name} · ${nowIso()}`
        : null,
    build_meta: {
      demo: true,
      model_version: "demo-local-rag-v1",
      mapping_version: state.mapping.version || "v1"
    }
  };

  Promise.resolve()
    .then(() => JSON.stringify(pack, null, 2))
    .then(async (jsonText) => {
      let integrity = null;
      if (globalThis.crypto?.subtle) integrity = await sha256Hex(jsonText);
      const finalText = JSON.stringify({ integrity_sha256: integrity, pack }, null, 2);

      const blob = new Blob([finalText], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `audit-pack_${state.mapping.tenant.company_id}_${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      addAudit("audit_pack_exported", {
        bytes: blob.size,
        integrity: integrity ? shortHash(integrity) : null
      });
    });
}

function readChangeFromForm() {
  const tenantPayload = buildTenantPayloadFromForm();
  const common = applyMappingToCommonChange(tenantPayload);
  setJsonPreview("tenantPayload", tenantPayload);
  setJsonPreview("commonChange", common);
  return common;
}

function validateChange(change) {
  const missing = [];
  if (!change.title) missing.push("变更标题");
  if (!change.description) missing.push("变更描述");
  if (!change.scope.products || change.scope.products.length === 0) missing.push("适用产品线");
  if (!change.scope.processes || change.scope.processes.length === 0) missing.push("适用过程");
  return missing;
}

function resetUi() {
  state.draft = null;
  state.audit = [];
  state.writeback = null;
  state.audit_chain_last = "GENESIS";
  state.replay_report = null;
  state.poc_pack = null;
  state.isolation_report = null;
  state.deploy_pack = null;
  state.quote = null;
  state.support_bundle = null;
  $("draft").classList.add("hidden");
  $("draftEmpty").classList.remove("hidden");
  $("exportBtn").disabled = true;
  $("signBtn").disabled = true;
  $("writebackBtn").disabled = true;
  setJsonPreview("writebackPreview", {});
  setJsonPreview("tenantPayload", {});
  setJsonPreview("commonChange", {});
  renderIngestQueue();
  setJsonPreview("replayReport", {});
  renderHealthPanel();
  safeText("connectorPanel", "");
  safeText("dqReport", "");
  safeText("driftPanel", "");
  safeText("mappingLint", "");
  safeText("rulePreview", "");
  safeText("pocPanel", "");
  safeText("isolationReport", "");
  safeText("deployPanel", "");
  safeText("quotePanel", "");
  safeText("adminPanel", "");
  safeText("supportPanel", "");
  addAudit("reset", {});
}

async function loadTenantMapping(tenant) {
  const mapping = await loadJson(tenant.mapping_path);
  state.mapping = mapping;
  state.mapping_text_from_file = JSON.stringify(mapping, null, 2);
  if ($("mappingEditor")) $("mappingEditor").value = state.mapping_text_from_file;

  const labels = Object.keys(mapping.term_mapping?.change_type || {});
  setSelectOptions($("changeType"), labels, (x) => x, (x) => x);
  if (labels.length > 0) $("changeType").value = labels[0];

  const fm = mapping.field_mapping || {};
  $("lblTitle").textContent = fm["change.title"] || "title";
  $("lblDescription").textContent = fm["change.description"] || "description";
  $("lblChangeType").textContent = fm["change.change_type"] || "changeType";
  $("lblSeverity").textContent = fm["change.severity"] || "severity";
  $("lblProducts").textContent = fm["change.scope.products"] || "products";
  $("lblProcesses").textContent = fm["change.scope.processes"] || "processes";

  addAudit("mapping_loaded", {
    tenant: mapping.tenant.company_id,
    fields: Object.keys(fm).length,
    rule_templates: (mapping.impact_templates || []).length
  });

  renderRulePreview();
  validateMapping();
  renderHealthPanel();
}

function loadSample() {
  const tenantId = currentTenantId();
  const pool = tenantId ? state.samples.filter((s) => s.tenant_id === tenantId) : state.samples;
  const sample = pool[Math.floor(Math.random() * pool.length)];
  $("changeTitle").value = sample.title;
  $("description").value = sample.description;
  $("products").value = sample.products.join(", ");
  $("processes").value = sample.processes.join(", ");
  $("changeType").value = labelForChangeType(sample.change_type);
  $("severity").value = sample.severity;
  addAudit("sample_loaded", { sample_id: sample.sample_id });
}

function loadSampleExplicit(sampleId) {
  const sample = sampleById(sampleId);
  if (!sample) return false;
  $("changeTitle").value = sample.title;
  $("description").value = sample.description;
  $("products").value = sample.products.join(", ");
  $("processes").value = sample.processes.join(", ");
  $("changeType").value = labelForChangeType(sample.change_type);
  $("severity").value = sample.severity;
  addAudit("sample_loaded", { sample_id: sample.sample_id });
  return true;
}

function tryGenerate() {
  const change = readChangeFromForm();
  const missing = validateChange(change);
  if (missing.length > 0) {
    addAudit("generate_failed", { missing });
    alert(`信息不足：请补齐 ${missing.join("、")}`);
    return;
  }

  state.draft = buildImpactDraft(change);
  addAudit("draft_generated", {
    change_id: change.change_id,
    impact_items: state.draft.impact_items.length,
    tasks: state.draft.tasks.length,
    rule_template: state.draft.model_meta.rule_template
  });
  renderDraft();
}

function signDraft() {
  if (!canSign()) return;
  if (!confirm("确认签发？签发后将锁定草稿（demo里不可再编辑）。")) return;
  state.draft.status = "signed";
  state.draft.signed_at = nowIso();
  state.draft.signed_by = state.currentRole;
  addAudit("draft_signed", { signed_by: state.currentRole, draft_id: state.draft.draft_id });
  renderDraft();
}

function writeBackMock() {
  if (!state.draft || state.draft.status !== "signed") return;

  state.writeback = {
    written_at: nowIso(),
    change_id: state.draft.change.change_id,
    next_state: "impact_signed",
    payload: {
      impact_draft_id: state.draft.draft_id,
      signed_by: state.draft.signed_by,
      signed_at: state.draft.signed_at,
      impact_items: state.draft.impact_items.map((x) => ({
        category: x.category,
        title: x.title,
        evidence: (x.evidence || []).map((e) => `${e.doc_id}@v${e.version}`)
      })),
      tasks: state.draft.tasks
    }
  };

  setJsonPreview("writebackPreview", state.writeback);
  addAudit("writeback_mocked", { change_id: state.draft.change.change_id });
}

const demoRunner = {
  running: false,
  stopRequested: false
};

async function setTenant(companyId) {
  const sel = $("tenantSelect");
  if (!sel) return;
  sel.value = companyId;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  highlight("tenantSelect");
  await sleep(demoDelayMs());
}

async function setRole(roleId) {
  const sel = $("roleSelect");
  if (!sel) return;
  sel.value = roleId;
  sel.dispatchEvent(new Event("change", { bubbles: true }));
  highlight("roleSelect");
  await sleep(demoDelayMs());
}

async function runFlow(flow) {
  const delay = demoDelayMs();
  runnerLog(`开始：${flow.name}`);
  addAudit("flow_started", { flow_id: flow.id, name: flow.name });

  resetUi();
  await sleep(delay);

  if (flow.tenant) await setTenant(flow.tenant);
  if (flow.role) await setRole(flow.role);

  setDetailsOpen("mappingDetails", true);
  highlight("mappingDetails");
  await sleep(delay);

  setDetailsOpen("ingestDetails", true);
  highlight("ingestDetails");
  await sleep(delay);

  const ok = loadSampleExplicit(flow.sample_id);
  if (!ok) {
    runnerLog(`失败：未找到样例 ${flow.sample_id}`);
    addAudit("flow_failed", { flow_id: flow.id, reason: "sample_not_found" });
    return;
  }
  highlight("loadSample");
  await sleep(delay);

  tryGenerate();
  highlight("generateBtn");
  await sleep(delay);

  if (flow.auto_remediate && state.draft) {
    const missing = state.draft.impact_items.filter((x) => !x.evidence || x.evidence.length === 0);
    const missingTypes = Array.from(
      new Set(missing.map((x) => x.doc_type).filter(Boolean))
    );
    if (missingTypes.length > 0) {
      runnerLog(`检测到信息不足：${missingTypes.join(", ")}；演示“审批后入索引”补齐证据。`);
      addAudit("auto_remediate_started", { missing_doc_types: missingTypes });
      for (const dt of missingTypes) {
        const candidate = state.documents.find((d) => d.status === "draft" && d.doc_type === dt);
        if (candidate) {
          approveDocument(candidate.doc_id);
          await sleep(Math.max(300, delay));
        } else {
          runnerLog(`未找到可批准的待入库文档（doc_type=${dt}）`);
        }
      }
      tryGenerate();
      highlight("generateBtn");
      await sleep(delay);
    }
  }

  const ev = evidenceDocIdForFlow(flow.id);
  if (ev) {
    openEvidence(ev[0], ev[1]);
    highlight("impactGroups");
    await sleep(Math.max(600, delay));
    $("evidenceDialog")?.close();
  }

  // Optional: show role restriction by attempting to sign with a non-authorized role.
  if (flow.show_sign_gate) {
    await setRole("process_engineer");
    runnerLog("演示门禁：非 QA/RA 不能签发（按钮禁用）");
    highlight("signBtn");
    await sleep(delay);
    await setRole(flow.role || "qa_manager");
  }

  signDraft();
  highlight("signBtn");
  await sleep(delay);

  writeBackMock();
  highlight("writebackBtn");
  await sleep(delay);

  if ($("autoDownload")?.value === "on") {
    exportAuditPack();
    highlight("exportBtn");
    await sleep(delay);
  }

  addAudit("flow_completed", { flow_id: flow.id });
  runnerLog(`完成：${flow.name}`);
}

function buildFlows() {
  return [
    {
      id: "flow_01_process",
      name: "1) 工艺参数变更（装配固化窗口）",
      desc: "生产/工艺发起 → 自动列出 WI/SOP/记录/再验证/培训 → QA 签发 → 写回任务。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_process_1",
      show_sign_gate: false
    },
    {
      id: "flow_02_material",
      name: "2) 关键物料/供应商替代",
      desc: "供应链发起 → 影响检验方案/记录/验证提示 → QA 签发。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_material_1",
      show_sign_gate: true,
      auto_remediate: true
    },
    {
      id: "flow_03_software",
      name: "3) 生产测试软件升级（含 RA 提示）",
      desc: "软件变更 → 验证/记录/培训 + RA/技术文件评审清单（结论需 RA）。",
      tenant: "int-medical-demo",
      role: "ra_manager",
      sample_id: "sample_software_1",
      show_sign_gate: false
    },
    {
      id: "flow_04_design",
      name: "4) 设计变更（DHF/验证/技术文件）",
      desc: "研发发起 → DHF/DMR/验证清单 + 技术文件更新提示 → QA/研发负责人评审。",
      tenant: "other-med-demo",
      role: "qa_manager",
      sample_id: "sample_design_1",
      show_sign_gate: false
    },
    {
      id: "flow_05_ster",
      name: "5) 灭菌装载方式变更（再验证触发）",
      desc: "关键过程变更 → 自动提示灭菌再验证方案/记录/放行依据。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_ster_1",
      show_sign_gate: false
    },
    {
      id: "flow_06_pack",
      name: "6) 包装封口参数调整（确认记录）",
      desc: "包装过程变更 → WI + 封口确认记录 + 必要培训。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_pack_1",
      show_sign_gate: false
    },
    {
      id: "flow_07_label",
      name: "7) 标签版式更新（QA+RA）",
      desc: "标签/说明书变更 → 法规/客户要求提示 + 发布与培训记录。",
      tenant: "int-medical-demo",
      role: "ra_manager",
      sample_id: "sample_label_1",
      show_sign_gate: false,
      auto_remediate: true
    },
    {
      id: "flow_08_insp",
      name: "8) 检验方法调整（方法确认+培训）",
      desc: "检验方法/抽样变更 → 方法确认提示 + 检验WI/记录更新 + 培训。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_insp_1",
      show_sign_gate: false
    },
    {
      id: "flow_09_eqp",
      name: "9) 设备补丁升级（设备确认/校准）",
      desc: "设备软件补丁 → 设备确认、校准复核与记录要求。",
      tenant: "other-med-demo",
      role: "qa_manager",
      sample_id: "sample_eqp_1",
      show_sign_gate: true
    },
    {
      id: "flow_10_form",
      name: "10) 记录表单模板更新（引用范围评估）",
      desc: "表单字段调整 → 自动提示引用范围评审与是否追溯历史记录。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_form_1",
      show_sign_gate: false
    },
    {
      id: "flow_11_pack_material",
      name: "11) 包装材料替代（供应商/批次差异）",
      desc: "材料变更 → 影响封口/包装完整性/灭菌适配性 → 验证与记录清单。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_pack_material_2",
      show_sign_gate: false,
      auto_remediate: true
    },
    {
      id: "flow_12_gauge",
      name: "12) 关键量具替换（方法确认/校准）",
      desc: "量具/方法变更 → 方法确认提示 + 校准复核与记录 + 培训要求。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_gauge_1",
      show_sign_gate: true
    },
    {
      id: "flow_13_ifu",
      name: "13) 说明书(IFU)内容更新（发布与追溯一致性）",
      desc: "IFU变更 → 法规/发布控制提示 + 生产放行追溯一致性 + 培训记录。",
      tenant: "int-medical-demo",
      role: "ra_manager",
      sample_id: "sample_ifu_1",
      show_sign_gate: false,
      auto_remediate: true
    },
    {
      id: "flow_14_outsource_ster",
      name: "14) 外协灭菌服务商切换（再验证触发）",
      desc: "外协服务切换 → 灭菌控制点评审 + 再验证/批次记录与放行依据。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_outsource_ster_1",
      show_sign_gate: false,
      auto_remediate: true
    },
    {
      id: "flow_15_fixture",
      name: "15) 关键工装更换（首件/再确认）",
      desc: "工装升级 → 首件确认/再确认/再验证提示 + WI/记录更新清单。",
      tenant: "other-med-demo",
      role: "qa_manager",
      sample_id: "sample_fixture_1",
      show_sign_gate: false
    },
    {
      id: "flow_16_cleaning",
      name: "16) 清洗工艺参数调整（残留风险/清洗验证）",
      desc: "清洗关键参数变更 → 清洗验证方案/记录/培训清单。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_cleaning_1",
      show_sign_gate: false
    },
    {
      id: "flow_17_env",
      name: "17) 环境监测计划变更（点位/频次/限度）",
      desc: "监测计划调整 → 程序文件/记录/趋势分析评审 + 培训提示。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_env_1",
      show_sign_gate: false
    },
    {
      id: "flow_18_report",
      name: "18) 质量报表模板更新（软件验证/审计取证）",
      desc: "报表逻辑变更 → 软件验证提示 + 记录留存与审计取证要求。",
      tenant: "other-med-demo",
      role: "qa_manager",
      sample_id: "sample_report_1",
      show_sign_gate: false
    },
    {
      id: "flow_19_dhf_tpl",
      name: "19) DHF 模板更新（在研项目适用性）",
      desc: "研发模板变更 → DHF结构要求引用 + 在研项目影响与培训提示。",
      tenant: "other-med-demo",
      role: "qa_manager",
      sample_id: "sample_dhf_tpl_1",
      show_sign_gate: false
    },
    {
      id: "flow_20_dmr_route",
      name: "20) DMR/工艺路线调整（关键控制点）",
      desc: "工艺路线调整 → DMR结构引用 + 验证/确认与培训清单。",
      tenant: "int-medical-demo",
      role: "qa_manager",
      sample_id: "sample_dmr_route_1",
      show_sign_gate: false
    }
  ];
}

function renderFlowList() {
  const flows = buildFlows();
  const list = $("flowList");
  if (!list) return;
  list.innerHTML = "";

  for (const f of flows) {
    const row = document.createElement("div");
    row.className = "flowRow";

    const left = document.createElement("div");
    const name = document.createElement("div");
    name.className = "flowName";
    name.textContent = f.name;
    const desc = document.createElement("div");
    desc.className = "flowDesc";
    desc.textContent = f.desc;
    const meta = document.createElement("div");
    meta.className = "flowMeta";
    meta.textContent = `租户：${f.tenant} · 角色：${f.role} · 样例：${f.sample_id}`;

    left.appendChild(name);
    left.appendChild(desc);
    left.appendChild(meta);

    const btn = document.createElement("button");
    btn.className = "btn primary";
    btn.textContent = "执行";
    btn.addEventListener("click", async () => {
      if (demoRunner.running) return;
      clearRunnerLog();
      demoRunner.running = true;
      demoRunner.stopRequested = false;
      $("stopBtn").disabled = false;
      $("runAllBtn").disabled = true;
      try {
        await runFlow(f);
      } finally {
        demoRunner.running = false;
        $("stopBtn").disabled = true;
        $("runAllBtn").disabled = false;
      }
    });

    row.appendChild(left);
    row.appendChild(btn);
    list.appendChild(row);
  }
}

async function runAllFlows() {
  if (demoRunner.running) return;
  clearRunnerLog();
  demoRunner.running = true;
  demoRunner.stopRequested = false;
  $("stopBtn").disabled = false;
  $("runAllBtn").disabled = true;

  const flows = buildFlows();
  try {
    for (const f of flows) {
      if (demoRunner.stopRequested) {
        runnerLog("已停止。");
        addAudit("demo_stopped", {});
        break;
      }
      await runFlow(f);
      await sleep(Math.max(500, demoDelayMs()));
    }
  } finally {
    demoRunner.running = false;
    $("stopBtn").disabled = true;
    $("runAllBtn").disabled = false;
  }
}

function stopDemo() {
  if (!demoRunner.running) return;
  demoRunner.stopRequested = true;
  runnerLog("停止请求已发出（将在当前流程结束后停止）。");
}

function onTenantChange() {
  const tenantId = $("tenantSelect").value;
  state.selectedTenant = state.tenants.find((t) => t.company_id === tenantId);
  addAudit("tenant_changed", { company_id: tenantId });
  resetUi();
  loadTenantMapping(state.selectedTenant).catch((e) => alert(String(e)));
}

function onRoleChange() {
  state.currentRole = $("roleSelect").value;
  addAudit("role_changed", { role: state.currentRole });
  renderIngestQueue();
  renderHealthPanel();
  if (state.draft) {
    renderDraft();
    return;
  }
  resetUi();
}

function renderHealthPanel() {
  const el = $("healthPanel");
  if (!el) return;
  const tenantId = currentTenantId();
  const docsTenant = tenantId ? state.documents.filter((d) => docInTenant(d, tenantId)) : state.documents;
  const obj = {
    status: "healthy",
    time: nowIso(),
    tenant: tenantId,
    model: "demo-local-rag-v1",
    index: {
      docs_total: docsTenant.length,
      docs_effective: docsTenant.filter((d) => d.status === "effective").length,
      docs_draft: docsTenant.filter((d) => d.status === "draft").length
    },
    policy: {
      dlp: $("dlpMode")?.value || "qa_ra_only",
      watermark: $("watermarkMode")?.value || "on"
    },
    audit_chain_last: state.audit_chain_last
  };
  el.textContent = JSON.stringify(obj, null, 2);
}

function renderRulePreview() {
  const mapping = state.mapping;
  if (!mapping) return;
  const enabled = (mapping.impact_templates || []).filter((t) => t.enabled);
  const view = enabled.map((t) => ({
    template_id: t.template_id,
    name: t.name,
    rules: (t.rules || []).map((r) => ({ when: r.when, then: r.then }))
  }));
  setJsonPreview("rulePreview", { enabled_templates: view });
}

function lintMappingText(text) {
  const issues = [];
  let obj = null;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    return { ok: false, issues: [{ type: "invalid_json", message: String(e) }] };
  }

  const required = [
    "version",
    "tenant",
    "field_mapping",
    "term_mapping",
    "role_mapping",
    "impact_templates"
  ];
  for (const k of required) {
    if (!(k in obj)) issues.push({ type: "missing_key", key: k });
  }
  if (obj?.tenant && (!obj.tenant.company_id || !obj.tenant.name)) {
    issues.push({ type: "tenant_incomplete", message: "tenant.company_id 和 tenant.name 必填" });
  }
  if (obj?.term_mapping?.change_type && typeof obj.term_mapping.change_type !== "object") {
    issues.push({ type: "term_mapping_change_type_invalid" });
  }
  if (!Array.isArray(obj?.impact_templates)) issues.push({ type: "impact_templates_not_array" });

  return { ok: issues.length === 0, issues, parsed: obj };
}

function validateMapping() {
  const text = $("mappingEditor")?.value || "";
  const res = lintMappingText(text);
  setJsonPreview("mappingLint", { ok: res.ok, issues: res.issues });
  addAudit("mapping_validated", { ok: res.ok, issues: res.issues.length });
}

function applyMappingHot() {
  const text = $("mappingEditor")?.value || "";
  const res = lintMappingText(text);
  setJsonPreview("mappingLint", { ok: res.ok, issues: res.issues });
  if (!res.ok) {
    alert("配置校验未通过，无法应用。请先修复问题。");
    return;
  }

  state.mapping = res.parsed;
  addAudit("mapping_hot_applied", { tenant: state.mapping.tenant?.company_id || "unknown" });

  const labels = Object.keys(state.mapping.term_mapping?.change_type || {});
  setSelectOptions($("changeType"), labels, (x) => x, (x) => x);
  if (labels.length > 0) $("changeType").value = labels[0];

  const fm = state.mapping.field_mapping || {};
  $("lblTitle").textContent = fm["change.title"] || "title";
  $("lblDescription").textContent = fm["change.description"] || "description";
  $("lblChangeType").textContent = fm["change.change_type"] || "changeType";
  $("lblSeverity").textContent = fm["change.severity"] || "severity";
  $("lblProducts").textContent = fm["change.scope.products"] || "products";
  $("lblProcesses").textContent = fm["change.scope.processes"] || "processes";

  renderRulePreview();
  renderHealthPanel();
  resetUi();
}

function resetMappingEditor() {
  if (!$("mappingEditor")) return;
  $("mappingEditor").value = state.mapping_text_from_file || "";
  validateMapping();
  addAudit("mapping_editor_reset", {});
}

function generatePocPack() {
  const tenant = state.mapping?.tenant || { company_id: "unknown", name: "unknown" };
  const pack = {
    generated_at: nowIso(),
    tenant,
    scope: {
      in: [
        "变更影响分析（Change Impact）",
        "证据引用与审计包",
        "受控入库/审批后入索引",
        "多租户配置映射（字段/术语/角色/规则）"
      ],
      out: ["诊断/治疗建议", "临床决策支持", "患者个体化推荐"]
    },
    data_prep: [
      "提供 50-100 条历史变更单（脱敏）作为黄金回放集",
      "提供受控文件清单（SOP/WI/记录/验证/法规指引）及其元数据（版本/状态/适用范围）",
      "提供权限规则（角色/项目/产品线）与账号体系对接方式"
    ],
    success_metrics: [
      "越权率=0（检索前置过滤）",
      "错引率（引用到错误版本/作废版本）≤ 目标阈值（由 QA 定）",
      "关键影响项漏项率下降到目标阈值（由 QA 定）",
      "单据处理效率：草稿生成从小时级降至分钟级"
    ],
    acceptance: {
      deliverables: [
        "可嵌入变更系统的按钮/接口：生成草稿、签发、写回（Mock→真实）",
        "审计包导出（含 hash chain + integrity hash）",
        "回放报告（20例/客户黄金集）"
      ],
      security: [
        "DLP：仅 QA/RA 可导出（可配置）",
        "导出水印与审计留痕",
        "权限隔离：证据内容按角色可见"
      ]
    },
    plan_4_weeks: [
      "第1周：对接文档源+元数据；受控入库规则；权限前置过滤",
      "第2周：变更单字段映射+规则模板；证据锚点与引用校验",
      "第3周：写回接口+签发门禁+审计包；回放集与指标看板",
      "第4周：试点运行+问题闭环（缺证据/元数据/权限/规则）+验收"
    ]
  };

  state.poc_pack = pack;
  setJsonPreview("pocPanel", pack);
  addAudit("poc_pack_generated", { tenant: tenant.company_id });
}

function exportPocPack() {
  if (!state.poc_pack) {
    alert("请先生成 POC/验收包。");
    return;
  }
  downloadJson(
    `poc-pack_${state.mapping?.tenant?.company_id || "unknown"}_${Date.now()}.json`,
    state.poc_pack
  );
  addAudit("poc_pack_exported", {});
}

function runIsolationCheck() {
  const tenantId = currentTenantId();
  const role = state.currentRole;
  const pool = tenantId ? state.samples.filter((s) => s.tenant_id === tenantId) : state.samples;
  const otherDocs = tenantId ? state.documents.filter((d) => !docInTenant(d, tenantId)) : [];

  const findings = [];

  if (otherDocs.length > 0) {
    const pick = otherDocs[0];
    const res = getDoc(pick.doc_id, pick.version);
    if (res) {
      findings.push({
        severity: "high",
        type: "cross_tenant_getDoc",
        message: "getDoc() returned a doc from another tenant",
        doc_id: pick.doc_id,
        version: pick.version
      });
    }
  }

  let drafts = 0;
  let evidenceRefs = 0;
  let crossTenantEvidenceRefs = 0;
  let missingEvidenceItems = 0;

  for (const s of pool) {
    const tenantPayload = buildTenantPayloadFromSample(s);
    const common = applyMappingToCommonChange(tenantPayload);
    const draft = buildImpactDraft(common);
    drafts += 1;

    for (const it of draft.impact_items || []) {
      if (!it.evidence || it.evidence.length === 0) missingEvidenceItems += 1;
      for (const ev of it.evidence || []) {
        evidenceRefs += 1;
        const doc = state.documents.find((d) => d.doc_id === ev.doc_id && d.version === ev.version);
        if (!doc) {
          findings.push({
            severity: "medium",
            type: "evidence_doc_missing",
            message: "Evidence reference not found in document list",
            ev
          });
          continue;
        }
        if (tenantId && !docInTenant(doc, tenantId)) {
          crossTenantEvidenceRefs += 1;
          findings.push({
            severity: "high",
            type: "cross_tenant_evidence",
            message: "Draft contains evidence from another tenant",
            sample_id: s.sample_id,
            ev,
            doc_tenant_id: doc.tenant_id
          });
        }
      }
    }
  }

  const report = {
    time: nowIso(),
    tenant: tenantId,
    role,
    totals: {
      samples: pool.length,
      drafts,
      evidence_refs: evidenceRefs,
      cross_tenant_evidence_refs: crossTenantEvidenceRefs,
      missing_evidence_items: missingEvidenceItems,
      findings: findings.length
    },
    pass: findings.length === 0 && crossTenantEvidenceRefs === 0,
    notes: [
      "该自检只验证 Demo 逻辑：doc_id 访问过滤 + 证据引用不跨租户。",
      "真实产品需结合物理隔离/密钥隔离/WORM 审计库等手段，并提供第三方安全评估报告。"
    ],
    findings: findings.slice(0, 50)
  };

  state.isolation_report = report;
  setJsonPreview("isolationReport", report);
  addAudit("isolation_check_ran", {
    tenant: tenantId,
    pass: report.pass,
    findings: findings.length
  });
}

function exportIsolationReport() {
  if (!state.isolation_report) {
    alert("请先运行自检。");
    return;
  }
  downloadJson(
    `isolation-report_${state.mapping?.tenant?.company_id || "unknown"}_${Date.now()}.json`,
    state.isolation_report
  );
  addAudit("isolation_report_exported", {});
}

function generateDeployPack() {
  const tenantId = currentTenantId();
  const pack = {
    generated_at: nowIso(),
    tenant: tenantId,
    assumptions: [
      "内网部署（无公网访问）",
      "对接客户 AD/LDAP 或自研鉴权（SSO 可选）",
      "向量库/索引按租户隔离（至少逻辑隔离）"
    ],
    deliverables: [
      "离线镜像/安装介质（容器/二进制）",
      "环境检查（CPU/RAM/磁盘/端口）",
      "升级与回滚（含变更记录）",
      "备份恢复（索引/元数据/审计库）",
      "监控告警（时延/吞吐/错误率/索引延迟）"
    ],
    docker_compose_example: {
      version: "3.9",
      services: {
        web: {
          image: "md-copilot/web:demo",
          ports: ["8080:8080"],
          environment: {
            TENANT_MODE: "multi",
            AUTH_MODE: "sso_or_custom",
            DLP_EXPORT: $("dlpMode")?.value || "qa_ra_only"
          },
          depends_on: ["api"]
        },
        api: {
          image: "md-copilot/api:demo",
          environment: {
            MODEL_ENDPOINT: "http://llm:8000",
            VECTOR_DB: "http://vectordb:6333",
            AUDIT_STORE: "http://audit:9000"
          },
          depends_on: ["llm", "vectordb", "audit"]
        },
        llm: { image: "md-copilot/llm-local:demo", ports: ["8000:8000"] },
        vectordb: { image: "qdrant/qdrant:latest", ports: ["6333:6333"] },
        audit: { image: "minio/minio:latest", ports: ["9000:9000"], command: "server /data" }
      }
    },
    k8s_example: {
      note: "演示用，真实交付建议 Helm chart + 离线镜像仓库方案",
      components: ["web", "api", "llm", "vectordb", "audit-store", "ingest-worker"]
    },
    ops_checklist: [
      "索引更新窗口与回放回归频次",
      "日志留存周期与导出权限策略",
      "密钥/证书轮换与备份加密",
      "容量规划：doc/chunk 数量、并发、磁盘增长"
    ]
  };

  state.deploy_pack = pack;
  setJsonPreview("deployPanel", pack);
  addAudit("deploy_pack_generated", { tenant: tenantId });
}

function exportDeployPack() {
  if (!state.deploy_pack) {
    alert("请先生成部署包。");
    return;
  }
  downloadJson(
    `deploy-pack_${state.mapping?.tenant?.company_id || "unknown"}_${Date.now()}.json`,
    state.deploy_pack
  );
  addAudit("deploy_pack_exported", {});
}

function generateQuote() {
  const packId = $("packSelect")?.value || "starter";
  const users = Math.max(1, parseInt($("userCount")?.value || "60", 10) || 60);
  const conc = Math.max(1, parseInt($("concurrency")?.value || "10", 10) || 10);
  const mode = $("deployMode")?.value || "single";

  const moduleSets = {
    starter: ["变更影响分析", "证据引用", "签发门禁", "审计包导出"],
    pro: ["Starter 全部", "回放/沙盒", "配置中心", "连接器 SDK", "数据质量校验"],
    enterprise: ["Pro 全部", "多租户隔离", "隔离自检", "运维安全（DLP/水印）", "审计链与完整性摘要"]
  };

  const base = packId === "starter" ? 30 : packId === "pro" ? 60 : 120; // demo: 万元/年
  const userFactor = 1 + Math.log10(users) * 0.35;
  const concFactor = 1 + Math.log10(conc) * 0.25;
  const modeFactor = mode === "cluster" ? 1.25 : 1.0;
  const estimate = Math.round(base * userFactor * concFactor * modeFactor);

  const quote = {
    generated_at: nowIso(),
    tenant: state.mapping?.tenant,
    package: packId,
    scope_included: moduleSets[packId] || [],
    deployment: mode,
    sizing: { users, concurrency_peak: conc },
    commercial_terms_demo: {
      price_estimate_wanyuan_per_year: estimate,
      note: "演示报价：用于讨论范围与计价维度，不作为正式报价"
    },
    exclusions: ["任何临床诊疗建议", "替代 QA/RA 的最终签发责任"],
    acceptance_highlights: ["越权率=0", "错引率阈值由 QA 定", "回放回归通过后上线"]
  };

  state.quote = quote;
  setJsonPreview("quotePanel", quote);
  addAudit("quote_generated", { package: packId, users, conc, mode });
}

function exportQuote() {
  if (!state.quote) {
    alert("请先生成报价。");
    return;
  }
  downloadJson(
    `quote_${state.mapping?.tenant?.company_id || "unknown"}_${Date.now()}.json`,
    state.quote
  );
  addAudit("quote_exported", {});
}

function renderAdminPanel() {
  const out = {
    time: nowIso(),
    tenant: currentTenantId(),
    auth_mode: state.admin.auth_mode,
    session_timeout_min: state.admin.session_timeout_min,
    export_policy: state.admin.export_policy,
    version: state.admin.version,
    history: state.admin.history.slice(-12)
  };
  setJsonPreview("adminPanel", out);
}

function applyAdminSettings() {
  state.admin.auth_mode = $("authMode")?.value || "custom";
  state.admin.session_timeout_min = Math.max(
    5,
    parseInt($("sessionTimeout")?.value || "60", 10) || 60
  );
  state.admin.export_policy = $("exportPolicy")?.value || "qa_ra_only";
  addAudit("admin_settings_applied", {
    auth_mode: state.admin.auth_mode,
    session_timeout_min: state.admin.session_timeout_min,
    export_policy: state.admin.export_policy
  });
  renderHealthPanel();
  renderAdminPanel();
}

function bump(v) {
  const s = String(v || "");
  const m = s.match(/^(.*?)(\\d+)$/);
  if (!m) return `${s || "v"}2`;
  return `${m[1]}${parseInt(m[2], 10) + 1}`;
}

function simulateUpgrade() {
  const prev = { ...state.admin.version };
  state.admin.version = {
    model: bump(state.admin.version.model),
    prompt: bump(state.admin.version.prompt),
    rules: bump(state.admin.version.rules),
    index: bump(state.admin.version.index)
  };
  state.admin.history.push({ ts: nowIso(), action: "upgrade", from: prev, to: state.admin.version });
  addAudit("version_upgraded", { from: prev, to: state.admin.version });
  renderAdminPanel();
}

function simulateRollback() {
  const last = [...state.admin.history].reverse().find((h) => h.action === "upgrade");
  if (!last) {
    alert("没有可回滚的升级记录（demo）。");
    return;
  }
  const prev = { ...state.admin.version };
  state.admin.version = last.from;
  state.admin.history.push({ ts: nowIso(), action: "rollback", from: prev, to: state.admin.version });
  addAudit("version_rolled_back", { from: prev, to: state.admin.version });
  renderAdminPanel();
}

function generateSupportBundle() {
  const bundle = {
    generated_at: nowIso(),
    tenant: currentTenantId(),
    role: state.currentRole,
    admin: state.admin,
    health: JSON.parse($("healthPanel")?.textContent || "{}"),
    mapping: state.mapping,
    replay_report: state.replay_report,
    dq_report: JSON.parse($("dqReport")?.textContent || "{}"),
    isolation_report: state.isolation_report,
    deploy_pack: state.deploy_pack,
    quote: state.quote,
    last_writeback: state.writeback,
    audit_chain_last: state.audit_chain_last,
    audit_tail: state.audit.slice(0, 120)
  };
  state.support_bundle = bundle;
  setJsonPreview("supportPanel", bundle);
  addAudit("support_bundle_generated", {});
}

function exportSupportBundle() {
  if (!state.support_bundle) {
    alert("请先生成支持包。");
    return;
  }
  downloadJson(
    `support-bundle_${state.mapping?.tenant?.company_id || "unknown"}_${Date.now()}.json`,
    state.support_bundle
  );
  addAudit("support_bundle_exported", {});
}

function clearReplay() {
  state.replay_report = null;
  setJsonPreview("replayReport", {});
  addAudit("replay_cleared", {});
}

function buildTenantPayloadFromSample(sample) {
  const m = state.mapping;
  const map = m.field_mapping || {};
  const payload = {};

  const titleKey = map["change.title"] || "title";
  const descKey = map["change.description"] || "description";
  const typeKey = map["change.change_type"] || "changeType";
  const sevKey = map["change.severity"] || "severity";
  const prodKey = map["change.scope.products"] || "products";
  const procKey = map["change.scope.processes"] || "processes";

  payload[titleKey] = sample.title;
  payload[descKey] = sample.description;
  payload[typeKey] = labelForChangeType(sample.change_type);
  payload[sevKey] = sample.severity;
  payload[prodKey] = sample.products.join(", ");
  payload[procKey] = sample.processes.join(", ");
  return payload;
}

function runReplay() {
  const started = nowIso();
  const role = state.currentRole;
  const tenantId = currentTenantId();
  const pool = tenantId ? state.samples.filter((s) => s.tenant_id === tenantId) : state.samples;
  const results = [];
  let missingEvidenceSamples = 0;
  let blockedEvidenceSamples = 0;

  for (const s of pool) {
    const tenantPayload = buildTenantPayloadFromSample(s);
    const common = applyMappingToCommonChange(tenantPayload);
    const draft = buildImpactDraft(common);

    const missingItems = draft.impact_items.filter((x) => !x.evidence || x.evidence.length === 0).length;
    const blockedRefs = draft.impact_items.reduce((acc, it) => {
      if (!it.evidence) return acc;
      for (const ev of it.evidence) {
        const doc = state.documents.find((d) => d.doc_id === ev.doc_id && d.version === ev.version);
        if (doc && !userHasAccess(doc, role)) acc += 1;
      }
      return acc;
    }, 0);

    if (missingItems > 0) missingEvidenceSamples += 1;
    if (blockedRefs > 0) blockedEvidenceSamples += 1;

    results.push({
      sample_id: s.sample_id,
      change_type: s.change_type,
      impact_items: draft.impact_items.length,
      missing_items: missingItems,
      blocked_evidence_refs: blockedRefs
    });
  }

  const report = {
    started_at: started,
    finished_at: nowIso(),
    tenant: state.mapping.tenant,
    role,
    totals: {
      samples: pool.length,
      samples_with_missing_evidence: missingEvidenceSamples,
      samples_with_blocked_evidence: blockedEvidenceSamples
    },
    notes: [
      "缺失证据：通常意味着受控入库/元数据/审批未完成（需补齐后再生成结论）。",
      "blocked evidence：表示权限策略生效（能看见引用存在，但无权查看内容）。"
    ],
    results
  };

  state.replay_report = report;
  setJsonPreview("replayReport", report);
  addAudit("replay_ran", {
    samples: pool.length,
    missing_samples: missingEvidenceSamples,
    blocked_samples: blockedEvidenceSamples
  });
}

function generateConnectorExamples() {
  const tenant = state.mapping?.tenant?.company_id || "unknown";
  const role = state.currentRole || "unknown";

  const examples = {
    overview: "最小连接器接口（演示用，真实产品建议 OpenAPI + SDK）",
    tenant,
    current_user: { role },
    endpoints: [
      {
        name: "ListDocuments",
        request: {
          user: { role, tenant },
          query: "变更控制 受控文件",
          filters: { status: "effective", process: ["质量"], doc_type: ["sop", "work_instruction"] }
        },
        response: {
          doc_ids: ["SOP-CHG-001@6.0", "WI-PRD-012@3.2"],
          note: "权限前置过滤：只返回当前用户可见的 doc_id 列表"
        }
      },
      {
        name: "GetDocument",
        request: { doc_id: "SOP-CHG-001", version: "6.0" },
        response: { excerpt_id: "chunk_001", anchor: "1) 目的/范围", text: "（省略）" }
      },
      {
        name: "GetChange",
        request: { change_id: "CHG-2026-000123" },
        response: {
          change: { title: "工艺参数优化", change_type: "工艺变更", severity: "medium", attachments: ["spec.pdf"] }
        }
      },
      {
        name: "WriteImpactDraft",
        request: { change_id: "CHG-2026-000123", impact_draft_id: "draft_xxx", status: "draft" },
        response: { ok: true, next_state: "impact_review" }
      },
      {
        name: "AuditLog",
        request: { event: "draft_generated", ts: nowIso(), chain_hash: state.audit_chain_last },
        response: { ok: true }
      }
    ]
  };

  setJsonPreview("connectorPanel", examples);
  addAudit("connector_examples_generated", { tenant, role });
}

function runDataQuality() {
  const issues = [];
  const seen = new Set();
  const allowedStatus = new Set(["draft", "effective", "obsolete"]);
  const tenantId = currentTenantId();
  const docs = tenantId ? state.documents.filter((d) => docInTenant(d, tenantId)) : state.documents;

  for (const d of docs) {
    const key = `${d.doc_id}@@${d.version}`;
    if (seen.has(key)) issues.push({ type: "duplicate_version", doc: key });
    seen.add(key);

    if (!d.doc_id) issues.push({ type: "missing_doc_id", doc: key });
    if (!d.doc_type) issues.push({ type: "missing_doc_type", doc: key });
    if (!d.version) issues.push({ type: "missing_version", doc: key });
    if (!d.status || !allowedStatus.has(d.status)) issues.push({ type: "invalid_status", doc: key, status: d.status });
    if (!d.location) issues.push({ type: "missing_location", doc: key });
  }

  const report = {
    time: nowIso(),
    tenant: tenantId,
    totals: { docs: docs.length, issues: issues.length },
    issues: issues.slice(0, 50),
    hint: issues.length === 0 ? "未发现问题（demo数据）" : "建议：补齐元数据/纠正状态/解决版本冲突后再入索引"
  };

  state.dq_issues = issues;
  setJsonPreview("dqReport", report);
  addAudit("dq_ran", { issues: issues.length });
}

function fixOneDemoDq() {
  // Demo-only: create a simple issue and then fix it to show "quality loop".
  const tenantId = currentTenantId();
  const target = state.documents.find(
    (d) =>
      d.status === "effective" &&
      (!tenantId || docInTenant(d, tenantId)) &&
      d.location
  ) || state.documents.find((d) => !tenantId || docInTenant(d, tenantId));
  if (!target) return;

  if (target.location) {
    target.location = "";
    addAudit("dq_demo_broken", { doc_id: target.doc_id, version: target.version, field: "location" });
  } else {
    target.location = `Restored/${target.doc_id}_v${target.version}.pdf`;
    addAudit("dq_demo_fixed", { doc_id: target.doc_id, version: target.version, field: "location" });
  }
  runDataQuality();
}

function simulateDocPublishNewVersion() {
  // Demo: publish a new version and obsolete the old one.
  const tenantId = currentTenantId();
  const old = state.documents.find(
    (d) =>
      d.doc_type === "work_instruction" &&
      d.status === "effective" &&
      (!tenantId || docInTenant(d, tenantId))
  );
  if (!old) return;
  old.status = "obsolete";

  const nextVersion = String(parseFloat(old.version) + 0.1).replace(/\.0$/, ".0");
  const existsNew = state.documents.some((d) => d.doc_id === old.doc_id && d.version === nextVersion);
  if (!existsNew) {
    state.documents.unshift({
      ...old,
      version: nextVersion,
      status: "effective",
      location: `${old.location}`.replace(old.version, nextVersion),
      excerpt: (old.excerpt || "") + "\n（demo）新增：对固化参数调整的再确认要求与记录字段说明。"
    });
  }

  addAudit("doc_published_new_version", { doc_id: old.doc_id, from: old.version, to: nextVersion, tenant: tenantId });
  renderHealthPanel();

  const panel = {
    action: "publish_new_version",
    affected_doc: old.doc_id,
    note: "旧版已作废，新版生效；已签发分析若引用旧版，应触发复核与重签。",
    time: nowIso()
  };
  setJsonPreview("driftPanel", panel);

  if (state.draft) renderDraft();
}

function simulateEvidenceObsolete() {
  const tenantId = currentTenantId();
  const doc = state.documents.find(
    (d) =>
      d.doc_type === "ra_submission" &&
      (!tenantId || docInTenant(d, tenantId))
  );
  if (!doc) return;
  doc.status = doc.status === "obsolete" ? "effective" : "obsolete";
  addAudit("doc_status_toggled", { doc_id: doc.doc_id, version: doc.version, status: doc.status });
  renderHealthPanel();
  setJsonPreview("driftPanel", { action: "toggle_obsolete", doc_id: doc.doc_id, version: doc.version, status: doc.status, time: nowIso() });
  if (state.draft) renderDraft();
}

async function init() {
  state.tenants = await loadJson("./data/tenants.json");
  state.documents = await loadJson("./data/documents.json");
  state.samples = await loadJson("./data/change_samples.json");

  setSelectOptions($("tenantSelect"), state.tenants, (t) => t.company_id, (t) => t.name);
  $("tenantSelect").value = state.tenants[0].company_id;

  const roles = [
    { id: "qa_manager", name: "qa_manager（质量）" },
    { id: "ra_manager", name: "ra_manager（法规）" },
    { id: "process_engineer", name: "process_engineer（工艺）" },
    { id: "r_and_d_owner", name: "r_and_d_owner（研发）" }
  ];
  setSelectOptions($("roleSelect"), roles, (r) => r.id, (r) => r.name);
  $("roleSelect").value = roles[0].id;

  state.selectedTenant = state.tenants[0];
  state.currentRole = roles[0].id;

  $("tenantSelect").addEventListener("change", onTenantChange);
  $("roleSelect").addEventListener("change", onRoleChange);
  $("loadSample").addEventListener("click", loadSample);
  $("generateBtn").addEventListener("click", tryGenerate);
  $("exportBtn").addEventListener("click", exportAuditPack);
  $("resetBtn").addEventListener("click", resetUi);
  $("signBtn").addEventListener("click", signDraft);
  $("writebackBtn").addEventListener("click", writeBackMock);
  $("runAllBtn").addEventListener("click", runAllFlows);
  $("stopBtn").addEventListener("click", stopDemo);
  $("runReplayBtn").addEventListener("click", runReplay);
  $("clearReplayBtn").addEventListener("click", clearReplay);
  $("dlpMode").addEventListener("change", renderHealthPanel);
  $("watermarkMode").addEventListener("change", renderHealthPanel);
  $("genConnectorBtn").addEventListener("click", generateConnectorExamples);
  $("runDqBtn").addEventListener("click", runDataQuality);
  $("fixDemoDqBtn").addEventListener("click", fixOneDemoDq);
  $("simulateUpdateBtn").addEventListener("click", simulateDocPublishNewVersion);
  $("simulateObsoleteBtn").addEventListener("click", simulateEvidenceObsolete);
  $("validateMappingBtn").addEventListener("click", validateMapping);
  $("applyMappingBtn").addEventListener("click", applyMappingHot);
  $("resetMappingBtn").addEventListener("click", resetMappingEditor);
  $("genPocBtn").addEventListener("click", generatePocPack);
  $("exportPocBtn").addEventListener("click", exportPocPack);
  $("runIsolationBtn").addEventListener("click", runIsolationCheck);
  $("exportIsolationBtn").addEventListener("click", exportIsolationReport);
  $("genDeployBtn").addEventListener("click", generateDeployPack);
  $("exportDeployBtn").addEventListener("click", exportDeployPack);
  $("genQuoteBtn").addEventListener("click", generateQuote);
  $("exportQuoteBtn").addEventListener("click", exportQuote);
  $("applyAdminBtn").addEventListener("click", applyAdminSettings);
  $("simulateUpgradeBtn").addEventListener("click", simulateUpgrade);
  $("simulateRollbackBtn").addEventListener("click", simulateRollback);
  $("genSupportBtn").addEventListener("click", generateSupportBundle);
  $("exportSupportBtn").addEventListener("click", exportSupportBundle);

  $("closeDialog").addEventListener("click", () => $("evidenceDialog").close());
  $("evidenceDialog").addEventListener("click", (e) => {
    const rect = $("evidenceDialog").getBoundingClientRect();
    const inDialog =
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom;
    if (!inDialog) $("evidenceDialog").close();
  });

  await loadTenantMapping(state.selectedTenant);
  resetUi();
  renderFlowList();
  renderIngestQueue();
  renderHealthPanel();
  renderRulePreview();
  validateMapping();
  renderAdminPanel();
  addAudit("demo_initialized", { tenant: state.selectedTenant.company_id, role: state.currentRole });
}

init().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  alert(`初始化失败：${String(e)}`);
});
