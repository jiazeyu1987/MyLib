export function createDocgenComplianceRenderer(deps = {}) {
  const {
    $,
    state,
    docgenComplianceReport,
    currentTemplate,
    docgenTemplateTargets,
    docgenFrameworkVersions,
    docgenBestTargetForCheckpoint
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderDocgenCompliance() {
    const pre = safeCall($, "docgenComplianceText");
    if (!pre) return;
    const reportPack = safeCall(docgenComplianceReport);
    if (!reportPack) {
      pre.textContent = "暂无合规检查结果。请先选择模板。";
      return;
    }
    const reports = reportPack.reports || [];
    const tpl = safeCall(currentTemplate);
    const targets = tpl ? safeCall(docgenTemplateTargets, tpl) : [];
    const lines = [];
    const versions = reportPack.frameworks ? safeCall(docgenFrameworkVersions, reportPack.frameworks) : {};
    lines.push("合规检查（基于检查点库与模板/内容关键词匹配，仅供内部自查）：");
    if (versions && Object.keys(versions).length > 0) lines.push(`法规库版本：${JSON.stringify(versions)}`);
    for (const r of reports) {
      const fw = state.frameworks.find((f) => f.id === r.framework_id);
      const name = fw?.name || r.framework_id;
      const ratio = r.total > 0 ? ((r.hits.length / r.total) * 100).toFixed(1) : "0.0";
      lines.push(`- ${name}: total=${r.total}, matched=${r.hits.length}, gaps=${r.gaps.length}, ratio=${ratio}%`);
      for (const h of r.hits.slice(0, 3)) {
        const sources = Array.isArray(h.match_sources) && h.match_sources.length > 0 ? h.match_sources.join("、") : "未标注";
        lines.push(`  · HIT ${h.checkpoint_id}: ${h.title} | 命中：${sources}`);
      }
      for (const g of r.gaps.slice(0, 8)) {
        const best = targets.length > 0 ? safeCall(docgenBestTargetForCheckpoint, g, targets) : null;
        const suggestion = best ? `${best.kind === "section" ? "章节" : "字段"}：${best.title}` : "未映射";
        const evTypes = Array.isArray(g.evidence_types) && g.evidence_types.length > 0 ? ` | 证据类型：${g.evidence_types.join("、")}` : "";
        lines.push(`  · GAP ${g.checkpoint_id}: ${g.title} -> ${suggestion}${evTypes}`);
      }
    }
    pre.textContent = lines.join("\n");
  }

  return { renderDocgenCompliance };
}
