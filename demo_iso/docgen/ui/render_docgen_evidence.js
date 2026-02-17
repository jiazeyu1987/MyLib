export function createDocgenEvidenceRenderer(deps = {}) {
  const {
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
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderDocgenEvidenceMatrix() {
    const pre = safeCall($, "docgenEvidenceMatrixText");
    if (!pre) return;
    const payload = safeCall(buildDocgenPayload);
    if (!payload) {
      pre.textContent = "证据矩阵：暂无数据。";
      return;
    }
    const rows = safeCall(docgenEvidenceMatrixRows, payload) || [];
    const lines = [];
    lines.push("证据矩阵（章节/字段 ↔ 证据文档）：");
    for (const row of rows.slice(0, 24)) {
      const req = row.required ? "必填" : "可选";
      const src = row.source_hints || row.sources || "未关联";
      const st = row.statuses ? ` [${row.statuses}]` : "";
      const eff = row.effective ? ` | 有效期=${row.effective}` : "";
      const app = row.applicable ? ` | 适用=${row.applicable}` : "";
      const kindLabel = row.kind === "section" ? "章节" : row.kind === "product" ? "产品字段" : "字段";
      lines.push(`- ${kindLabel}：${row.title} (${req}) -> ${src}${st}${eff}${app}`);
    }
    if (rows.length > 24) lines.push(`- … 另有 ${rows.length - 24} 行`);
    pre.textContent = lines.join("\n");
  }

  function renderDocgenEvidenceSummary() {
    const pre = safeCall($, "docgenEvidenceText");
    if (!pre) return;
    const payload = safeCall(buildDocgenPayload);
    if (!payload) {
      pre.textContent = "暂无证据覆盖信息。";
      return;
    }
    const tpl = safeCall(currentTemplate);
    const issues = safeCall(docgenEvidenceIssues, payload, tpl);
    const stats = safeCall(docgenEvidenceCoverageStats, payload);
    const conflictReport = safeCall(docgenEvidenceConflictReport, payload, tpl);
    const conflictCount = Array.isArray(conflictReport?.conflicts) ? conflictReport.conflicts.length : 0;
    const lines = [];
    lines.push("证据覆盖检查：");
    if (
      issues.missing_sections.length === 0 &&
      issues.unapproved_sections.length === 0 &&
      issues.conflict_sections.length === 0 &&
      issues.policy_block_sections.length === 0 &&
      issues.missing_fields.length === 0 &&
      issues.unapproved_fields.length === 0 &&
      issues.policy_block_fields.length === 0 &&
      issues.expired_sections.length === 0 &&
      issues.not_applicable_sections.length === 0 &&
      issues.expired_fields.length === 0 &&
      issues.not_applicable_fields.length === 0 &&
      issues.missing_product_values.length === 0 &&
      issues.missing_product_evidence.length === 0 &&
      issues.unapproved_product.length === 0 &&
      issues.policy_block_product.length === 0 &&
      issues.expired_product.length === 0 &&
      issues.not_applicable_product.length === 0
    ) {
      lines.push("- 覆盖良好（未发现缺失/未批准/冲突）");
    } else {
      if (issues.missing_sections.length > 0) lines.push(`- 缺失证据章节：${issues.missing_sections.join("、")}`);
      if (issues.unapproved_sections.length > 0) lines.push(`- 证据未批准章节：${issues.unapproved_sections.join("、")}`);
      if (issues.conflict_sections.length > 0) lines.push(`- 存在冲突提示章节：${issues.conflict_sections.join("、")}`);
      if (issues.policy_block_sections.length > 0) lines.push(`- 证据准入阻断章节：${issues.policy_block_sections.join("、")}`);
      if (issues.missing_fields.length > 0) lines.push(`- 缺失证据字段：${issues.missing_fields.join("、")}`);
      if (issues.unapproved_fields.length > 0) lines.push(`- 证据未批准字段：${issues.unapproved_fields.join("、")}`);
      if (issues.policy_block_fields.length > 0) lines.push(`- 证据准入阻断字段：${issues.policy_block_fields.join("、")}`);
      if (issues.expired_sections.length > 0) lines.push(`- 证据过期章节：${issues.expired_sections.join("、")}`);
      if (issues.not_applicable_sections.length > 0) lines.push(`- 证据不适用章节：${issues.not_applicable_sections.join("、")}`);
      if (issues.expired_fields.length > 0) lines.push(`- 证据过期字段：${issues.expired_fields.join("、")}`);
      if (issues.not_applicable_fields.length > 0) lines.push(`- 证据不适用字段：${issues.not_applicable_fields.join("、")}`);
      if (issues.missing_product_values.length > 0) lines.push(`- 产品字段缺失值：${issues.missing_product_values.join("、")}`);
      if (issues.missing_product_evidence.length > 0) lines.push(`- 产品字段缺失证据：${issues.missing_product_evidence.join("、")}`);
      if (issues.unapproved_product.length > 0) lines.push(`- 产品字段证据未批准：${issues.unapproved_product.join("、")}`);
      if (issues.policy_block_product.length > 0) lines.push(`- 产品字段证据准入阻断：${issues.policy_block_product.join("、")}`);
      if (issues.expired_product.length > 0) lines.push(`- 产品字段证据过期：${issues.expired_product.join("、")}`);
      if (issues.not_applicable_product.length > 0) lines.push(`- 产品字段证据不适用：${issues.not_applicable_product.join("、")}`);
    }
    lines.push(
      `- 必填章节证据覆盖：${stats.covered_sections}/${stats.required_sections}（已批准 ${stats.approved_sections}，适用 ${stats.applicable_sections}，有效 ${stats.valid_sections}）`
    );
    lines.push(
      `- 必填字段证据覆盖：${stats.covered_fields}/${stats.required_fields}（已批准 ${stats.approved_fields}，适用 ${stats.applicable_fields}，有效 ${stats.valid_fields}）`
    );
    lines.push(
      `- 产品字段证据覆盖：${stats.covered_products}/${stats.required_products}（已批准 ${stats.approved_products}，适用 ${stats.applicable_products}，有效 ${stats.valid_products}）`
    );
    lines.push(`- 证据冲突待处理：${conflictCount}（请在“冲突清单”中处理）`);
    pre.textContent = lines.join("\n");
  }

  function renderDocgenQuality() {
    const pre = safeCall($, "docgenQualityText");
    if (!pre) return;
    const payload = safeCall(buildDocgenPayload);
    if (!payload) {
      pre.textContent = "质量评分：暂无数据。";
      return;
    }
    const tpl = safeCall(currentTemplate);
    const quality = safeCall(docgenQualityScore, payload, tpl);
    const sum = quality.summary || {};
    const breakdown = quality.breakdown || {};
    const lines = [];
    lines.push(`质量评分：${quality.score} (${quality.grade})`);
    const dictMeta = safeCall(docgenFieldDictionaryMeta);
    lines.push(`字段字典：${dictMeta.version || "n/a"} · ${dictMeta.status || "draft"}`);
    lines.push(
      `必填缺失：字段 ${sum.missing_fields?.length || 0}，章节 ${sum.missing_sections?.length || 0}，产品字段值 ${sum.missing_product_values?.length || 0}`
    );
    if ((sum.missing_product_evidence?.length || 0) > 0) {
      lines.push(`产品字段证据缺失：${sum.missing_product_evidence.length}`);
    }
    lines.push(
      `证据问题：缺失 ${sum.evidence_missing?.length || 0}，未批准 ${sum.evidence_unapproved?.length || 0}，冲突 ${
        sum.evidence_conflict?.length || 0
      }，准入阻断 ${sum.evidence_policy_block?.length || 0}，过期 ${sum.evidence_expired?.length || 0}，不适用 ${
        sum.evidence_not_applicable?.length || 0
      }`
    );
    const threshold = state.docgen?.prefs?.delivery_threshold ?? 85;
    const deliveryHint =
      quality.score >= threshold && (sum.missing_fields?.length || 0) === 0 && (sum.missing_sections?.length || 0) === 0
        ? "可交付"
        : "需完善";
    lines.push(`交付建议：${deliveryHint}（阈值=${threshold}）`);
    const rules = safeCall(docgenDeliveryRules) || {};
    lines.push(
      `交付门禁：模板批准=${rules.require_template_approved ? "是" : "否"}，治理错误=${rules.require_template_policy_ok ? "是" : "否"}，字典批准=${rules.require_dict_approved ? "是" : "否"}，证据=${rules.require_evidence ? "是" : "否"}，产品证据=${rules.require_product_evidence ? "是" : "否"}，评分=${rules.require_quality_score ? "是" : "否"}，docx变量=${rules.require_docx_core_tags ? "是" : "否"}`
    );
    lines.push(`交付包门禁：文档包已批准=${rules.require_bundle_approved ? "是" : "否"}`);
    if (Array.isArray(sum.consistency) && sum.consistency.length > 0) {
      lines.push(`一致性：${sum.consistency.length} 项`);
      lines.push(...sum.consistency.slice(0, 4).map((x) => `- ${x}`));
    }
    if (Array.isArray(sum.compliance)) {
      for (const r of sum.compliance) {
        lines.push(`合规缺口：${r.framework_id} gaps=${(r.gaps || []).length}/${r.total}`);
        if (Array.isArray(r.gaps) && r.gaps.length > 0) lines.push(`缺口示例：${r.gaps.join("、")}`);
      }
    }
    const breakdownLines = [];
    const bEntries = [
      ["必填字段扣分", breakdown.missing_fields],
      ["必填章节扣分", breakdown.missing_sections],
      ["产品字段缺失值", breakdown.missing_product_values],
      ["产品字段缺失证据", breakdown.missing_product_evidence],
      ["证据缺失(章节)", breakdown.evidence_missing_sections],
      ["证据未批准(章节)", breakdown.evidence_unapproved_sections],
      ["证据缺失(字段)", breakdown.evidence_missing_fields],
      ["证据未批准(字段)", breakdown.evidence_unapproved_fields],
      ["证据未批准(产品)", breakdown.evidence_unapproved_product],
      ["证据冲突", breakdown.evidence_conflicts],
      ["证据过期", breakdown.evidence_expired],
      ["证据不适用", breakdown.evidence_not_applicable],
      ["合规缺口", breakdown.compliance_gaps],
      ["一致性问题", breakdown.consistency]
    ];
    for (const [label, val] of bEntries) {
      if (val && val > 0) breakdownLines.push(`- ${label}：-${val}`);
    }
    if (breakdownLines.length > 0) {
      lines.push("扣分明细：");
      lines.push(...breakdownLines);
    }
    const rec = [];
    if ((sum.missing_fields || []).length > 0 || (sum.missing_sections || []).length > 0) rec.push("补齐必填字段/章节。");
    if ((sum.evidence_missing || []).length > 0 || (sum.evidence_unapproved || []).length > 0) rec.push("补充并关联已批准的证据文档。");
    if (Array.isArray(sum.consistency) && sum.consistency.length > 0) rec.push("对齐产品信息一致性（标题/字段）。");
    if (Array.isArray(sum.compliance) && sum.compliance.some((r) => (r.gaps || []).length > 0)) rec.push("针对法规缺口补充章节或证据。");
    if (rec.length > 0) {
      lines.push("改进建议：");
      lines.push(...rec.map((r) => `- ${r}`));
    }
    pre.textContent = lines.join("\n");
  }

  function renderDocgenMapping() {
    const pre = safeCall($, "docgenMappingText");
    if (!pre) return;
    const mapping = safeCall(docgenRuleMapping);
    if (!mapping) {
      pre.textContent = "法规映射：暂无映射结果（请先选择模板/加载法规库）。";
      return;
    }
    const lines = [];
    lines.push("法规映射（模板章节/字段 ↔ 法规检查点，自动匹配）：");
    for (const r of mapping) {
      const fw = state.frameworks.find((f) => f.id === r.framework_id);
      const name = fw?.name || r.framework_id;
      const avgScore =
        r.mappings.length > 0 ? (r.mappings.reduce((sum, m) => sum + (m.score || 0), 0) / r.mappings.length).toFixed(1) : "0";
      lines.push(`${name}: total=${r.total}, mapped=${r.mappings.length}, unmapped=${r.unmapped.length}, avg_score=${avgScore}`);
      for (const m of r.mappings.slice(0, 6)) {
        lines.push(`- ${m.checkpoint_id}: ${m.title} -> ${m.target_kind === "section" ? "章节" : "字段"}：${m.target_title} (score=${m.score})`);
      }
      const low = r.mappings.filter((m) => (m.score || 0) <= 1).slice(0, 4);
      if (low.length > 0) {
        lines.push(`低置信度：${low.map((m) => m.checkpoint_id).join("、")}`);
      }
      if (r.unmapped.length > 0) {
        const ids = r.unmapped.slice(0, 6).map((u) => u.checkpoint_id);
        lines.push(`未映射：${ids.join("、")}${r.unmapped.length > 6 ? "…" : ""}`);
      }
      lines.push("");
    }
    pre.textContent = lines.join("\n").trim();
  }

  return {
    renderDocgenEvidenceSummary,
    renderDocgenEvidenceMatrix,
    renderDocgenQuality,
    renderDocgenMapping
  };
}
