export function createUseCaseRenderer(deps = {}) {
  const { $, getUseCases, getUseCaseResults, getRunUseCase, isReadOnlyRole, scrollToOutput } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderUseCases() {
    const el = safeCall($, "useCaseList");
    if (!el) return;
    el.innerHTML = "";
    const readOnly = safeCall(isReadOnlyRole);
    const useCases = safeCall(getUseCases) || [];
    const runUseCase = safeCall(getRunUseCase);

    for (const useCase of useCases) {
      const card = document.createElement("div");
      card.className = "flowCard";

      const top = document.createElement("div");
      top.className = "flowTop";
      const name = document.createElement("div");
      name.className = "flowName";
      name.textContent = useCase.name;
      const kind = document.createElement("div");
      kind.className = "flowKind";
      kind.textContent = "场景";
      top.appendChild(name);
      top.appendChild(kind);
      card.appendChild(top);

      const exp = document.createElement("div");
      exp.className = "flowExpected";
      exp.textContent = useCase.expected || "";
      card.appendChild(exp);

      const actions = document.createElement("div");
      actions.className = "flowActions";
      const btn = document.createElement("button");
      btn.className = "btn flowRunBtn";
      btn.textContent = "执行";
      btn.disabled = !!readOnly;
      btn.addEventListener("click", () => runUseCase && runUseCase(useCase.case_id));
      actions.appendChild(btn);
      card.appendChild(actions);

      el.appendChild(card);
    }
  }

  function renderUseCaseResults() {
    const list = safeCall($, "useCaseResultList");
    const pre = safeCall($, "useCaseResultText");
    if (!list || !pre) return;
    list.innerHTML = "";

    const results = safeCall(getUseCaseResults) || {};
    const useCases = safeCall(getUseCases) || [];
    const completed = Object.keys(results).length;
    const total = useCases.length;
    const last = Object.values(results)
      .sort((a, b) => String(b.finished_at || "").localeCompare(String(a.finished_at || "")))
      .find(Boolean);
    const lines = [];
    lines.push(`已完成：${completed}/${total}`);
    if (last?.finished_at) lines.push(`最近完成：${last.name} @ ${last.finished_at}`);
    pre.textContent = lines.join("\n");

    for (const useCase of useCases) {
      const result = results[useCase.case_id] || null;
      const card = document.createElement("div");
      card.className = "card";

      const top = document.createElement("div");
      top.className = "cardTop";
      const title = document.createElement("div");
      title.className = "cardTitle";
      title.textContent = useCase.name;
      const pill = document.createElement("div");
      if (!result) {
        pill.className = "pill warn";
        pill.textContent = "未运行";
      } else if (result.canceled) {
        pill.className = "pill warn";
        pill.textContent = "已取消";
      } else if (result.review_status === "signed") {
        pill.className = "pill ok";
        pill.textContent = "已签发";
      } else if (result.review_status === "draft") {
        pill.className = "pill warn";
        pill.textContent = "草稿";
      } else {
        pill.className = "pill bad";
        pill.textContent = "无审阅";
      }
      top.appendChild(title);
      top.appendChild(pill);
      card.appendChild(top);

      const body = document.createElement("div");
      body.className = "cardBody";
      if (!result) {
        body.textContent = "尚未执行该场景。";
      } else {
        const parts = [];
        parts.push(`tenant=${result.tenant?.tenant_id || "n/a"} role=${result.role}`);
        parts.push(`framework=${result.framework || "n/a"} pkg=${result.package_id || "n/a"} req=${result.req_version || "n/a"}`);
        parts.push(`mode=${result.strict_mode} req_mode=${result.req_mode}`);
        if (result.summary) {
          parts.push(
            `covered=${result.summary.covered} missing=${result.summary.missing} uncertain=${result.summary.uncertain} inconsistent=${result.summary.inconsistent} gaps=${result.summary.gaps}`
          );
          parts.push(`actions=${result.summary.actions} signed=${result.summary.signed ? "yes" : "no"}`);
        }
        if (result.audit_sample) {
          parts.push(`audit_sample: mode=${result.audit_sample.mode} size=${result.audit_sample.size} selected=${result.audit_sample.selected}`);
        }
        body.textContent = parts.join("\n");
      }
      card.appendChild(body);

      const actions = document.createElement("div");
      actions.className = "evRow";
      const btn = document.createElement("button");
      btn.className = "evBtn";
      btn.textContent = "定位到输出";
      btn.addEventListener("click", () => safeCall(scrollToOutput));
      actions.appendChild(btn);
      card.appendChild(actions);

      list.appendChild(card);
    }
  }

  return { renderUseCases, renderUseCaseResults };
}
