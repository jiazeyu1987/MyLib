export function createDocgenValueRenderer(deps = {}) {
  const {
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
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderDocgenFieldValues() {
    const table = safeCall($, "docgenValueTable");
    if (!table) return;
    const tpl = safeCall(currentTemplate);
    if (!tpl) {
      table.innerHTML = "<tr><td>暂无模板</td></tr>";
      return;
    }
    const ro = safeCall(isReadOnlyRole);
    const strategy = safeCall(docgenEvidenceStrategy);
    const maxDocs = Math.max(1, strategy?.max_docs_per_target || 1);
    const values = safeCall(docgenFieldValuesForTemplate, tpl.template_id);
    table.innerHTML = "";
    const head = document.createElement("tr");
    head.innerHTML = "<th>字段</th><th>值</th><th>来源</th><th>证据</th>";
    table.appendChild(head);
    for (const f of tpl.fields || []) {
      if (!f) continue;
      const val = values[f.field_id]?.value || "";
      const src = values[f.field_id]?.source || "";
      const sources = safeCall(docgenSourcesForValue, values, f.field_id);
      const summary = safeCall(docgenSourceSummary, sources);
      const showResolve = sources.length > maxDocs;
      const row = document.createElement("tr");
      row.innerHTML = `
        <td>${f.label || ""}${f.required ? " *" : ""}</td>
        <td><textarea class="textarea" data-field-value="${f.field_id}" rows="2" ${ro ? "readonly" : ""}>${val}</textarea></td>
        <td class="mono">${src || ""}</td>
        <td>
          <button class="btn ghost" type="button" data-field-evidence="${f.field_id}" ${ro ? "disabled" : ""}>关联证据</button>
          ${showResolve ? `<button class="btn ghost" type="button" data-field-resolve="${f.field_id}" ${ro ? "disabled" : ""}>冲突处理</button>` : ""}
          <div class="hint small">${summary}</div>
        </td>
      `;
      table.appendChild(row);
    }
    table.querySelectorAll("[data-field-value]").forEach((el) => {
      el.addEventListener("input", (e) => {
        const fid = e.target.getAttribute("data-field-value");
        values[fid] = values[fid] || {};
        values[fid].value = e.target.value;
        values[fid].updated_at = nowIso();
        safeCall(saveTenantState);
      });
    });
    table.querySelectorAll("[data-field-evidence]").forEach((el) => {
      el.addEventListener("click", (e) => {
        const fid = e.currentTarget.getAttribute("data-field-evidence");
        const field = (tpl.fields || []).find((x) => x.field_id === fid);
        const sources = safeCall(docgenSourcesForValue, values, fid);
        safeCall(openDocgenEvidenceDialog, { kind: "field", key: fid, title: field?.label || "字段", sources });
      });
    });
    table.querySelectorAll("[data-field-resolve]").forEach((el) => {
      el.addEventListener("click", (e) => {
        const fid = e.currentTarget.getAttribute("data-field-resolve");
        const field = (tpl.fields || []).find((x) => x.field_id === fid);
        const sources = safeCall(docgenSourcesForValue, values, fid);
        safeCall(openDocgenEvidenceResolveDialog, { kind: "field", key: fid, title: field?.label || "字段", sources });
      });
    });
  }

  function renderDocgenSectionValues() {
    const wrap = safeCall($, "docgenSectionList");
    if (!wrap) return;
    const tpl = safeCall(currentTemplate);
    if (!tpl) {
      wrap.innerHTML = "<div class=\"empty\">暂无模板</div>";
      return;
    }
    const ro = safeCall(isReadOnlyRole);
    const strategy = safeCall(docgenEvidenceStrategy);
    const maxDocs = Math.max(1, strategy?.max_docs_per_target || 1);
    const sections = tpl.sections || [];
    const values = safeCall(docgenSectionValuesForTemplate, tpl.template_id);
    wrap.innerHTML = "";
    for (const s of sections) {
      const content = values[s.section_id]?.content || "";
      const sources = safeCall(docgenSourcesForValue, values, s.section_id);
      const summary = safeCall(docgenSourceSummary, sources);
      const hint = safeCall(docgenSuggestedEvidenceTypes, s.title || "").join("、");
      const showResolve = sources.length > maxDocs;
      const card = document.createElement("div");
      card.className = "card";
      card.innerHTML = `
        <div class="cardTop">
          <div class="cardTitle">${s.title || ""}</div>
          <div class="pill ${s.required ? "ok" : ""}">${s.required ? "必填章节" : "可选章节"}</div>
        </div>
        <div class="cardBody">
          <textarea class="textarea" data-section-value="${s.section_id}" rows="4" placeholder="填写章节内容..." ${ro ? "readonly" : ""}>${content}</textarea>
          <div class="hint small" style="margin-top: 6px;">建议证据类型：${hint || "无"}</div>
          <div class="actions" style="padding-top: 6px;">
            <button class="btn ghost" type="button" data-section-evidence="${s.section_id}" ${ro ? "disabled" : ""}>关联证据</button>
            ${showResolve ? `<button class="btn ghost" type="button" data-section-resolve="${s.section_id}" ${ro ? "disabled" : ""}>冲突处理</button>` : ""}
            <span class="hint small">${summary}</span>
          </div>
        </div>
      `;
      wrap.appendChild(card);
    }
    wrap.querySelectorAll("[data-section-value]").forEach((el) => {
      el.addEventListener("input", (e) => {
        const sid = e.target.getAttribute("data-section-value");
        values[sid] = values[sid] || {};
        values[sid].content = e.target.value;
        values[sid].updated_at = nowIso();
        safeCall(saveTenantState);
      });
    });
    wrap.querySelectorAll("[data-section-evidence]").forEach((el) => {
      el.addEventListener("click", (e) => {
        const sid = e.currentTarget.getAttribute("data-section-evidence");
        const section = sections.find((x) => x.section_id === sid);
        const sources = safeCall(docgenSourcesForValue, values, sid);
        safeCall(openDocgenEvidenceDialog, { kind: "section", key: sid, title: section?.title || "章节", sources });
      });
    });
    wrap.querySelectorAll("[data-section-resolve]").forEach((el) => {
      el.addEventListener("click", (e) => {
        const sid = e.currentTarget.getAttribute("data-section-resolve");
        const section = sections.find((x) => x.section_id === sid);
        const sources = safeCall(docgenSourcesForValue, values, sid);
        safeCall(openDocgenEvidenceResolveDialog, { kind: "section", key: sid, title: section?.title || "章节", sources });
      });
    });
  }

  function renderDocgenProductMeta() {
    safeCall(ensureDocgenState);
    const m = state.docgen.product_meta || {};
    const set = (id, v) => {
      const el = safeCall($, id);
      if (el) el.value = v || "";
    };
    set("docgenProductName", m.product_name);
    set("docgenProductModel", m.model);
    set("docgenProductClass", m.classification);
    set("docgenProductUse", m.intended_use);
    set("docgenProductMfr", m.manufacturer);
    set("docgenProductFamily", m.device_family);
    set("docgenProductRisk", m.risk_class);
    set("docgenProductPath", m.regulatory_path);
  }

  function renderDocgenProductSourcesTable() {
    const table = safeCall($, "docgenProductSourceTable");
    if (!table) return;
    safeCall(ensureDocgenState);
    const ro = safeCall(isReadOnlyRole);
    const strategy = safeCall(docgenEvidenceStrategy);
    const maxDocs = Math.max(1, strategy?.max_docs_per_target || 1);
    const product = state.docgen.product_meta || {};
    table.innerHTML = "";
    const head = document.createElement("tr");
    head.innerHTML = "<th>字段</th><th>当前值</th><th>来源</th><th>证据</th>";
    table.appendChild(head);
    for (const f of DOCGEN_PRODUCT_FIELDS) {
      const val = product[f.key] || "";
      const entry = safeCall(docgenProductSourcesForKey, f.key);
      const src = entry?.source || (val ? "manual" : "");
      const summary = safeCall(docgenSourceSummary, entry?.sources || []);
      const showResolve = (entry?.sources || []).length > maxDocs;
      const row = document.createElement("tr");
      row.innerHTML = `
        <td>${f.label}${f.required ? " *" : ""}</td>
        <td class="mono">${val || "-"}</td>
        <td class="mono">${src || ""}</td>
        <td>
          <button class="btn ghost" type="button" data-product-evidence="${f.key}" ${ro ? "disabled" : ""}>关联证据</button>
          ${showResolve ? `<button class="btn ghost" type="button" data-product-resolve="${f.key}" ${ro ? "disabled" : ""}>冲突处理</button>` : ""}
          <div class="hint small">${summary}</div>
        </td>
      `;
      table.appendChild(row);
    }
    table.querySelectorAll("[data-product-evidence]").forEach((el) => {
      el.addEventListener("click", (e) => {
        const key = e.currentTarget.getAttribute("data-product-evidence");
        const spec = DOCGEN_PRODUCT_FIELDS.find((x) => x.key === key);
        const entry = safeCall(docgenProductSourcesForKey, key);
        safeCall(openDocgenEvidenceDialog, { kind: "product", key, title: spec?.label || key, sources: entry?.sources || [] });
      });
    });
    table.querySelectorAll("[data-product-resolve]").forEach((el) => {
      el.addEventListener("click", (e) => {
        const key = e.currentTarget.getAttribute("data-product-resolve");
        const spec = DOCGEN_PRODUCT_FIELDS.find((x) => x.key === key);
        const entry = safeCall(docgenProductSourcesForKey, key);
        safeCall(openDocgenEvidenceResolveDialog, { kind: "product", key, title: spec?.label || key, sources: entry?.sources || [] });
      });
    });

    const payload = safeCall(buildDocgenPayload);
    if (!payload) return;
    const stats = safeCall(docgenEvidenceCoverageStats, payload);
    if (safeCall($, "docgenProductCoverage")) safeCall($, "docgenProductCoverage").textContent = `产品证据覆盖：${stats.covered_products}/${stats.required_products}`;
    if (safeCall($, "docgenProductApproved")) safeCall($, "docgenProductApproved").textContent = `已批准：${stats.approved_products}`;
    if (safeCall($, "docgenProductApplicable")) safeCall($, "docgenProductApplicable").textContent = `适用：${stats.applicable_products}`;
    if (safeCall($, "docgenProductValid")) safeCall($, "docgenProductValid").textContent = `有效：${stats.valid_products}`;
  }

  return {
    renderDocgenFieldValues,
    renderDocgenSectionValues,
    renderDocgenProductMeta,
    renderDocgenProductSourcesTable
  };
}
