export function createUseCaseRunner(deps = {}) {
  const {
    getUseCaseById,
    getUseCases,
    getUseCaseSteps,
    executeScenarioStep,
    isFlowRunning,
    isPlaylistRunning,
    setFlowRunning,
    setFlowCancel,
    getFlowCancel,
    setFlowStatus,
    sleep,
    getFlowDelayMs,
    addAudit,
    onUseCaseFinished,
    notify
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") fn(...args);
  };

  async function runUseCaseInternal(useCase, opts = {}) {
    const steps = typeof getUseCaseSteps === "function" ? getUseCaseSteps(useCase) : [];
    if (!steps || steps.length === 0) {
      safeCall(notify, "未找到场景步骤。");
      return;
    }

    safeCall(addAudit, "usecase_started", { case_id: useCase.case_id, name: useCase.name, batch: !!opts.batch });

    try {
      for (let i = 0; i < steps.length; i++) {
        if (typeof getFlowCancel === "function" && getFlowCancel()) break;
        const step = steps[i];
        safeCall(setFlowStatus, `正在执行场景：${useCase.name}  step=${i + 1}/${steps.length}  action=${step.action}`);
        safeCall(executeScenarioStep, step);
        const delay = typeof getFlowDelayMs === "function" ? getFlowDelayMs() : 0;
        if (typeof sleep === "function") await sleep(delay);
      }
    } finally {
      safeCall(onUseCaseFinished, useCase, typeof getFlowCancel === "function" ? getFlowCancel() : false, opts);
      safeCall(addAudit, "usecase_finished", { case_id: useCase.case_id, canceled: getFlowCancel?.(), batch: !!opts.batch });
    }
  }

  async function runUseCase(caseId) {
    if ((typeof isFlowRunning === "function" && isFlowRunning()) || (typeof isPlaylistRunning === "function" && isPlaylistRunning())) return;
    const useCase = typeof getUseCaseById === "function" ? getUseCaseById(caseId) : null;
    if (!useCase) return;
    safeCall(setFlowCancel, false);
    safeCall(setFlowRunning, true);
    try {
      await runUseCaseInternal(useCase, { batch: false });
    } finally {
      safeCall(setFlowRunning, false);
    }
  }

  async function runAllUseCases() {
    if ((typeof isFlowRunning === "function" && isFlowRunning()) || (typeof isPlaylistRunning === "function" && isPlaylistRunning())) return;
    const cases = typeof getUseCases === "function" ? getUseCases() : [];
    safeCall(setFlowCancel, false);
    safeCall(setFlowRunning, true);
    safeCall(addAudit, "usecase_batch_started", { count: cases.length });
    try {
      for (let i = 0; i < cases.length; i++) {
        if (typeof getFlowCancel === "function" && getFlowCancel()) break;
        await runUseCaseInternal(cases[i], { batch: true });
        const delay = typeof getFlowDelayMs === "function" ? getFlowDelayMs() : 0;
        if (typeof sleep === "function") await sleep(Math.max(120, Math.floor(delay / 2)));
      }
    } finally {
      safeCall(addAudit, "usecase_batch_finished", { canceled: typeof getFlowCancel === "function" ? getFlowCancel() : false });
      safeCall(setFlowRunning, false);
    }
  }

  return { runUseCase, runAllUseCases };
}
