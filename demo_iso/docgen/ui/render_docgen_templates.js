export function createDocgenTemplateRenderer(deps = {}) {
  const {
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
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderDocgenTypeOptions() {
    const sel = safeCall($, "docgenTypeSelect");
    if (!sel) return;
    safeCall(ensureDocgenDefaults);
    sel.innerHTML = "";
    for (const dt of state.docgen.doc_types) {
      const opt = document.createElement("option");
      opt.value = dt.doc_type_id;
      opt.textContent = `${dt.name} (${dt.doc_type_id})`;
      sel.appendChild(opt);
    }
    sel.value = safeCall(currentDocType)?.doc_type_id || "";
  }

  function renderDocgenTypeForm() {
    const dt = safeCall(currentDocType);
    if (!dt) return;
    if (safeCall($, "docgenTypeId")) safeCall($, "docgenTypeId").value = dt.doc_type_id || "";
    if (safeCall($, "docgenTypeName")) safeCall($, "docgenTypeName").value = dt.name || "";
    if (safeCall($, "docgenTypeDesc")) safeCall($, "docgenTypeDesc").value = dt.description || "";
    const fwSet = new Set(dt.frameworks || []);
    if (safeCall($, "docgenFwNmpa")) safeCall($, "docgenFwNmpa").checked = fwSet.has("nmpa_demo");
    if (safeCall($, "docgenFwFda")) safeCall($, "docgenFwFda").checked = fwSet.has("fda_demo");
    if (safeCall($, "docgenFwCe")) safeCall($, "docgenFwCe").checked = fwSet.has("eu_mdr_demo");
    if (safeCall($, "docgenFwIso")) safeCall($, "docgenFwIso").checked = fwSet.has("iso13485_demo");

    const tplSel = safeCall($, "docgenTypeTemplate");
    if (tplSel) {
      tplSel.innerHTML = "";
      for (const t of state.templates || []) {
        if (!t || !t.template_id) continue;
        const opt = document.createElement("option");
        opt.value = t.template_id;
        opt.textContent = `${t.name} · v${t.version}`;
        tplSel.appendChild(opt);
      }
      tplSel.value = dt.template_id || safeCall(currentTemplateId) || "";
    }
  }

  function renderDocgenTemplatePreview() {
    const pre = safeCall($, "docgenTemplatePreview");
    if (!pre) return;
    const tpl = safeCall(currentTemplate);
    if (!tpl) {
      pre.textContent = "暂无模板。请先创建/提取模板。";
      return;
    }
    pre.textContent = JSON.stringify(tpl, null, 2);
  }

  function renderDocgenTemplateValidation() {
    const pre = safeCall($, "docgenTemplateValidationText");
    if (!pre) return;
    const tpl = safeCall(currentTemplate);
    if (!tpl) {
      pre.textContent = "模板校验：未选择模板。";
      return;
    }
    const res = safeCall(docgenValidateTemplate, tpl);
    const dt = safeCall(currentDocType);
    const spec = dt ? safeCall(docgenTemplateSpec, dt.doc_type_id) : { sections: [], fields: [] };
    const secTotal = (spec.sections || []).length;
    const fieldTotal = (spec.fields || []).length;
    const secHave = (tpl.sections || []).filter((s) => s?.title && (spec.sections || []).includes(s.title)).length;
    const fieldHave = (tpl.fields || []).filter((f) => f?.label && (spec.fields || []).includes(f.label)).length;
    const ok = res?.ok && (res?.policy_errors || []).length === 0;
    const lines = [];
    lines.push(`模板校验：${ok ? "通过" : "未通过"}`);
    if (secTotal > 0 || fieldTotal > 0) {
      lines.push(`- 建议章节覆盖：${secHave}/${secTotal}；建议字段覆盖：${fieldHave}/${fieldTotal}`);
    }
    if (res?.errors?.length > 0) lines.push(`错误：${res.errors.join("；")}`);
    if (res?.policy_errors?.length > 0) lines.push(`治理错误：${res.policy_errors.join("；")}`);
    if (res?.warnings?.length > 0) lines.push(`提示：${res.warnings.join("；")}`);
    if (res?.policy_warnings?.length > 0) lines.push(`治理提示：${res.policy_warnings.join("；")}`);
    pre.textContent = lines.join("\n");
  }

  function renderDocgenDocxTemplates() {
    const sel = safeCall($, "docgenDocxTemplateSelect");
    if (!sel) return;
    const hint = safeCall($, "docgenDocxTemplateHint");
    const list = safeCall(docgenDocxTemplates) || [];
    const currentId = safeCall(docgenSelectedDocxTemplateId);

    sel.innerHTML = "";
    const optNone = document.createElement("option");
    optNone.value = "";
    optNone.textContent = "不使用模板（默认）";
    sel.appendChild(optNone);

    for (const t of list) {
      if (!t || !t.template_id) continue;
      const opt = document.createElement("option");
      opt.value = t.template_id;
      const label = t.name || t.file_name || t.template_id;
      const bytes = t.bytes ? ` · ${safeCall(formatBytes, t.bytes)}` : "";
      const ts = t.created_at ? ` · ${t.created_at.slice(0, 10)}` : "";
      const tags = t.tag_count ? ` · tags=${t.tag_count}` : "";
      opt.textContent = `${label}${bytes}${ts}${tags}`;
      sel.appendChild(opt);
    }

    const current = list.find((t) => t.template_id === currentId) || null;
    if (!current && currentId) state.docgen.prefs.selected_docx_template_id = null;
    sel.value = current ? current.template_id : "";

    if (hint) {
      const base = current
        ? `已选模板：${current.name || current.file_name || current.template_id}`
        : "未选择模板，将使用默认生成布局。";
      let tags = "";
      if (current && Array.isArray(current.tags_preview) && current.tags_preview.length > 0) {
        const preview = current.tags_preview.slice(0, 12).join("、");
        tags = ` 标签预览：${preview}${current.tags_preview.length > 12 ? "…" : ""}`;
        const found = DOCGEN_DOCX_CORE_TAGS.filter((t) => current.tags_preview.includes(t));
        const missing = DOCGEN_DOCX_CORE_TAGS.filter((t) => !current.tags_preview.includes(t));
        tags += ` | 核心变量覆盖：${found.length}/${DOCGEN_DOCX_CORE_TAGS.length}`;
        if (missing.length > 0) tags += `（缺少：${missing.join("、")}）`;
      }
      hint.textContent = `${base}${tags}`;
    }

    const delBtn = safeCall($, "docgenDocxDeleteBtn");
    const dlBtn = safeCall($, "docgenDocxDownloadBtn");
    const upBtn = safeCall($, "docgenDocxUploadBtn");
    if (upBtn) upBtn.disabled = safeCall(isReadOnlyRole) || !api.enabled;
    if (delBtn) delBtn.disabled = safeCall(isReadOnlyRole) || !api.enabled || !current;
    if (dlBtn) dlBtn.disabled = !api.enabled || !current;
  }

  return {
    renderDocgenTypeOptions,
    renderDocgenTypeForm,
    renderDocgenTemplatePreview,
    renderDocgenTemplateValidation,
    renderDocgenDocxTemplates
  };
}
