export function createFlowRenderer(deps = {}) {
  const { $, getFlows, getRunFlow, isReadOnlyRole, getPlaylistSummary, isPlaylistRunning } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderFlowStatus(text) {
    const el = safeCall($, "flowStatus");
    if (!el) return;
    const summary = safeCall(getPlaylistSummary);
    const running = safeCall(isPlaylistRunning);
    const tail =
      summary && !running ? `  | last_playlist=${summary.kind} canceled=${summary.canceled} errors=${summary.errors}` : "";
    el.textContent = `${text || "未执行流程"}${tail}`;
  }

  function renderFlows() {
    const el = safeCall($, "flowList");
    if (!el) return;
    el.innerHTML = "";
    const readOnly = safeCall(isReadOnlyRole);
    const flows = safeCall(getFlows) || [];
    const runFlow = safeCall(getRunFlow);

    for (const flow of flows) {
      const card = document.createElement("div");
      card.className = "flowCard";

      const top = document.createElement("div");
      top.className = "flowTop";
      const name = document.createElement("div");
      name.className = "flowName";
      name.textContent = flow.name;
      const kind = document.createElement("div");
      kind.className = "flowKind";
      kind.textContent = flow.kind === "demo" ? "预设" : "常用";
      top.appendChild(name);
      top.appendChild(kind);
      card.appendChild(top);

      const exp = document.createElement("div");
      exp.className = "flowExpected";
      exp.textContent = flow.expected || "";
      card.appendChild(exp);

      const actions = document.createElement("div");
      actions.className = "flowActions";
      const btn = document.createElement("button");
      btn.className = "btn flowRunBtn";
      btn.textContent = "执行";
      btn.disabled = !!readOnly;
      btn.addEventListener("click", () => runFlow && runFlow(flow.flow_id));
      actions.appendChild(btn);
      card.appendChild(actions);

      el.appendChild(card);
    }
  }

  return { renderFlowStatus, renderFlows };
}
