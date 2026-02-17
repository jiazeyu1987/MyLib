export function createDocgenDictionaryRenderer(deps = {}) {
  const {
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
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderDocgenFieldDictionarySummary() {
    const pre = safeCall($, "docgenDictSummary");
    if (!pre) return;
    const dict = safeCall(docgenFieldDictionary);
    const meta = safeCall(docgenFieldDictionaryMeta);
    const fields = Array.isArray(dict?.standard_fields) ? dict.standard_fields : [];
    const aliasCount = dict?.aliases ? Object.keys(dict.aliases).length : 0;
    const lines = [];
    lines.push(`字段字典：标准字段 ${fields.length}，别名 ${aliasCount}`);
    lines.push(
      `版本/状态：${meta?.version || "n/a"} · ${meta?.status || "draft"}${meta?.owner ? ` · owner=${meta.owner}` : ""} · approvals=${(meta?.approvals || []).length}`
    );
    const preview = fields.slice(0, 8).map((f) => `${f.key || "key"}=${f.label || "字段"}`);
    if (preview.length > 0) lines.push(`示例：${preview.join("，")}${fields.length > 8 ? "…" : ""}`);
    const conflicts = safeCall(detectFieldDictionaryConflicts, dict) || {
      duplicate_keys: [],
      duplicate_aliases: [],
      unmapped_fields: []
    };
    if (conflicts.duplicate_keys.length > 0 || conflicts.duplicate_aliases.length > 0 || conflicts.unmapped_fields.length > 0) {
      if (conflicts.duplicate_keys.length > 0) lines.push(`冲突：重复 key ${conflicts.duplicate_keys.length}`);
      if (conflicts.duplicate_aliases.length > 0) lines.push(`冲突：重复别名 ${conflicts.duplicate_aliases.length}`);
      if (conflicts.unmapped_fields.length > 0) lines.push(`提示：未映射字段 ${conflicts.unmapped_fields.length}`);
    }
    if (meta?.status !== "approved") lines.push("提示：字典未批准（建议完成治理审批）。");
    pre.textContent = lines.join("\n");
  }

  function renderDocgenFieldDict() {
    const table = safeCall($, "docgenFieldTable");
    if (!table) return;
    const tpl = safeCall(currentTemplate);
    if (!tpl) {
      table.innerHTML = "<tr><td>暂无模板</td></tr>";
      return;
    }
    safeCall(ensureTemplateFieldKeys, tpl);
    table.innerHTML = "";
    const head = document.createElement("tr");
    head.innerHTML = "<th>字段</th><th>Key</th><th>类型</th><th>必填</th><th>说明</th>";
    table.appendChild(head);
    for (const f of tpl.fields || []) {
      if (!f) continue;
      const row = document.createElement("tr");
      row.innerHTML = `
      <td>${f.label || ""}</td>
      <td><input class="input" data-field-key="${f.field_id}" value="${f.key || ""}" /></td>
      <td>
        <select class="select" data-field-type="${f.field_id}">
          <option value="text">text</option>
          <option value="number">number</option>
          <option value="date">date</option>
          <option value="list">list</option>
        </select>
      </td>
      <td>${f.required ? "必填" : "可选"}</td>
      <td>${f.hint || ""}</td>
    `;
      table.appendChild(row);
      const typeSel = row.querySelector(`[data-field-type="${f.field_id}"]`);
      if (typeSel) typeSel.value = f.data_type || "text";
    }

    table.querySelectorAll("[data-field-key]").forEach((el) => {
      el.addEventListener("input", (e) => {
        const fid = e.target.getAttribute("data-field-key");
        const field = (tpl.fields || []).find((x) => x.field_id === fid);
        if (field) {
          field.key = e.target.value.trim();
          field.updated_at = safeCall(nowIso) || field.updated_at;
          tpl.updated_at = safeCall(nowIso) || tpl.updated_at;
          safeCall(saveTenantState);
          safeCall(renderDocgenTemplateValidation);
        }
      });
    });
    table.querySelectorAll("[data-field-type]").forEach((el) => {
      el.addEventListener("change", (e) => {
        const fid = e.target.getAttribute("data-field-type");
        const field = (tpl.fields || []).find((x) => x.field_id === fid);
        if (field) {
          field.data_type = e.target.value || "text";
          field.updated_at = safeCall(nowIso) || field.updated_at;
          tpl.updated_at = safeCall(nowIso) || tpl.updated_at;
          safeCall(saveTenantState);
          safeCall(renderDocgenTemplateValidation);
        }
      });
    });
    safeCall(renderDocgenTemplateValidation);
  }

  return {
    renderDocgenFieldDictionarySummary,
    renderDocgenFieldDict
  };
}
