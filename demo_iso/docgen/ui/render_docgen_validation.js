export function createDocgenValidationRenderer(deps = {}) {
  const { $ } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderDocgenValidation(result) {
    const pre = safeCall($, "docgenValidationText");
    if (!pre) return;
    if (!result) {
      pre.textContent = "";
      return;
    }
    const lines = [];
    lines.push(`必填校验：${result.ok ? "通过" : "未通过"}`);
    if (result.missing_fields.length > 0) {
      lines.push(`- 缺失必填字段：${result.missing_fields.join("、")}`);
    }
    if (result.missing_sections.length > 0) {
      lines.push(`- 缺失必填章节：${result.missing_sections.join("、")}`);
    }
    if (result.missing_product_values.length > 0) {
      lines.push(`- 缺失产品字段：${result.missing_product_values.join("、")}`);
    }
    pre.textContent = lines.join("\n");
  }

  return { renderDocgenValidation };
}
