export function createFlowRunner(deps = {}) {
  const {
    getFlowById,
    getFlowIndex,
    isFlowRunning,
    setFlowRunning,
    setFlowCancel,
    getFlowCancel,
    clearFlowRunningUI,
    markFlowRunning,
    setFlowStatus,
    executeScenarioStep,
    sleep,
    getFlowDelayMs,
    addAudit
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") fn(...args);
  };

  return async function runFlow(flowId) {
    const flow = typeof getFlowById === "function" ? getFlowById(flowId) : null;
    if (!flow || (typeof isFlowRunning === "function" && isFlowRunning())) return;

    safeCall(setFlowCancel, false);
    safeCall(setFlowRunning, true);
    safeCall(clearFlowRunningUI);

    const idx = typeof getFlowIndex === "function" ? getFlowIndex(flowId) : -1;
    if (typeof idx === "number" && idx >= 0) safeCall(markFlowRunning, idx);

    safeCall(addAudit, "flow_started", { flow_id: flow.flow_id, name: flow.name });

    try {
      const steps = flow.steps || [];
      for (let i = 0; i < steps.length; i++) {
        if (typeof getFlowCancel === "function" && getFlowCancel()) break;
        const step = steps[i];
        safeCall(setFlowStatus, `正在执行：${flow.name}  step=${i + 1}/${steps.length}  action=${step.action}`);
        safeCall(executeScenarioStep, step);
        const delay = typeof getFlowDelayMs === "function" ? getFlowDelayMs() : 0;
        if (typeof sleep === "function") await sleep(delay);
      }
    } finally {
      safeCall(addAudit, "flow_finished", {
        flow_id: flow.flow_id,
        canceled: typeof getFlowCancel === "function" ? getFlowCancel() : false
      });
      safeCall(clearFlowRunningUI);
      safeCall(setFlowRunning, false);
    }
  };
}
