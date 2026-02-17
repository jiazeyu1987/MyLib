export function createReviewRenderer(deps = {}) {
  const {
    $,
    getReview,
    getActionItems,
    isReadOnlyRole,
    openRequirement,
    openDoc,
    openCheckpointEvidenceTrace,
    addAudit,
    nowIso,
    getFilteredCoverageRows
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderSummary() {
    const r = safeCall(getReview);
    if (!r) return;

    const rows = r.coverage_rows || [];
    const c = (s) => rows.filter((x) => x.status === s).length;
    const items = safeCall(getActionItems) || [];

    if (safeCall($, "sumCovered")) safeCall($, "sumCovered").textContent = `覆盖：${c("covered")}`;
    if (safeCall($, "sumMissing")) safeCall($, "sumMissing").textContent = `缺失：${c("missing")}`;
    if (safeCall($, "sumUncertain")) safeCall($, "sumUncertain").textContent = `不确定：${c("uncertain")}`;
    if (safeCall($, "sumInconsistent")) safeCall($, "sumInconsistent").textContent = `需整改：${c("inconsistent")}`;
    if (safeCall($, "sumActionsOpen"))
      safeCall($, "sumActionsOpen").textContent = `行动项(open)：${items.filter((a) => a.status === "open").length}`;
  }

  function renderMatrix(rows) {
    const finalRows = rows || (typeof getFilteredCoverageRows === "function" ? getFilteredCoverageRows() : []) || [];
    const table = safeCall($, "matrixTable");
    if (!table) return;
    table.innerHTML = "";

    const header = document.createElement("tr");
    ["检查点", "严重度", "覆盖状态", "证据引用（最多3条）"].forEach((h) => {
      const th = document.createElement("th");
      th.textContent = h;
      header.appendChild(th);
    });
    table.appendChild(header);

    for (const r of finalRows) {
      const tr = document.createElement("tr");
      tr.className = `row-${r.status}`;

      const td1 = document.createElement("td");
      const wrap = document.createElement("div");
      const btn = document.createElement("button");
      btn.className = "reqLink";
      btn.textContent = r.checkpoint_id;
      btn.addEventListener("click", () => safeCall(openRequirement, r.checkpoint_id));
      const title = document.createElement("span");
      title.textContent = ` ${r.title}`;
      wrap.appendChild(btn);
      wrap.appendChild(title);
      td1.appendChild(wrap);

      const td2 = document.createElement("td");
      td2.textContent = r.severity;

      const td3 = document.createElement("td");
      td3.textContent =
        r.status === "covered" ? "覆盖" : r.status === "missing" ? "缺失" : r.status === "uncertain" ? "不确定" : "需整改";

      if (r.reason) {
        const div = document.createElement("div");
        div.className = "tag";
        div.textContent = `reason: ${r.reason}`;
        td3.appendChild(div);
      }

      const td4 = document.createElement("td");
      if (r.evidence.length === 0) {
        td4.textContent = "无";
      } else {
        const rowWrap = document.createElement("div");
        rowWrap.className = "evRow";
        for (const ev of r.evidence) {
          const evBtn = document.createElement("button");
          evBtn.className = ev.status === "effective" ? "evBtn" : "evBtn blocked";
          const anchor = ev.anchor_hint ? ` · ${ev.anchor_hint}` : "";
          evBtn.textContent = `${ev.doc_id} · ${ev.version || "n/a"}${anchor}`;
          evBtn.addEventListener("click", () => safeCall(openDoc, ev.doc_id));
          rowWrap.appendChild(evBtn);
        }
        const traceBtn = document.createElement("button");
        traceBtn.className = "evBtn";
        traceBtn.textContent = "证据链";
        traceBtn.addEventListener("click", () => safeCall(openCheckpointEvidenceTrace, r.checkpoint_id));
        rowWrap.appendChild(traceBtn);
        td4.appendChild(rowWrap);
      }

      tr.appendChild(td1);
      tr.appendChild(td2);
      tr.appendChild(td3);
      tr.appendChild(td4);
      table.appendChild(tr);
    }
  }

  function renderGaps(gaps) {
    const el = safeCall($, "gapList");
    if (!el) return;
    el.innerHTML = "";
    if (gaps.length === 0) {
      const card = document.createElement("div");
      card.className = "card";
      card.textContent = "未发现差距（基于当前检查点）。";
      el.appendChild(card);
      return;
    }
    for (const g of gaps) {
      const card = document.createElement("div");
      card.className = "card";

      const top = document.createElement("div");
      top.className = "cardTop";

      const title = document.createElement("div");
      title.className = "cardTitle";
      title.textContent = `${g.checkpoint_id} · ${g.title}`;

      const pill = document.createElement("div");
      pill.className = `pill ${g.severity === "high" ? "bad" : "warn"}`;
      pill.textContent = `${g.severity.toUpperCase()} · ${g.status === "missing" ? "缺失" : "不确定"}`;

      top.appendChild(title);
      top.appendChild(pill);
      card.appendChild(top);

      const body = document.createElement("div");
      body.className = "cardBody";
      body.textContent = g.suggestion;
      card.appendChild(body);

      const act = document.createElement("div");
      act.className = "evRow";
      const btn = document.createElement("button");
      btn.className = "evBtn";
      btn.textContent = "查看检查点";
      btn.addEventListener("click", () => safeCall(openRequirement, g.checkpoint_id));
      act.appendChild(btn);
      card.appendChild(act);

      el.appendChild(card);
    }
  }

  function renderActions() {
    const el = safeCall($, "actionList");
    if (!el) return;
    el.innerHTML = "";

    const review = safeCall(getReview);
    const actionItems = safeCall(getActionItems) || [];
    if (!review) {
      const card = document.createElement("div");
      card.className = "card";
      card.textContent = "先生成一次审阅结果，再从 GAP 生成行动项。";
      el.appendChild(card);
      return;
    }

    if (actionItems.length === 0) {
      const card = document.createElement("div");
      card.className = "card";
      card.textContent = "暂无行动项。";
      el.appendChild(card);
      return;
    }

    const openFirst = (a) => (a.status === "open" ? 0 : a.status === "planned" ? 1 : 2);
    const items = actionItems.slice().sort((a, b) => openFirst(a) - openFirst(b));
    const readOnly = !!safeCall(isReadOnlyRole);

    for (const a of items) {
      const card = document.createElement("div");
      card.className = "card";
      card.id = `action_${a.action_id}`;
      card.dataset.checkpointId = a.checkpoint_id;

      const top = document.createElement("div");
      top.className = "cardTop";

      const title = document.createElement("div");
      title.className = "cardTitle";
      title.textContent = `${a.checkpoint_id} · ${a.title}`;

      const pill = document.createElement("div");
      pill.className = `pill ${a.severity === "high" ? "bad" : "warn"}`;
      pill.textContent = `${String(a.severity).toUpperCase()} · ACTION`;

      top.appendChild(title);
      top.appendChild(pill);
      card.appendChild(top);

      const meta = document.createElement("div");
      meta.className = "actionMeta";
      const stBadge = document.createElement("div");
      const stClass = a.status === "done" ? "good" : a.status === "planned" ? "warn" : "bad";
      stBadge.className = `badge ${stClass}`;
      stBadge.textContent = `status=${a.status}`;
      meta.appendChild(stBadge);

      const ownBadge = document.createElement("div");
      ownBadge.className = "badge";
      ownBadge.textContent = `owner=${a.owner_role}`;
      meta.appendChild(ownBadge);

      const evBadge = document.createElement("div");
      evBadge.className = "badge";
      evBadge.textContent = `evidence=${(a.suggested?.evidence_types || []).join(", ") || "n/a"}`;
      meta.appendChild(evBadge);

      card.appendChild(meta);

      const row = document.createElement("div");
      row.className = "actionRow";

      const ownerSel = document.createElement("select");
      ownerSel.className = "miniSelect";
      ["ra_manager", "qa_manager", "engineer"].forEach((r) => {
        const opt = document.createElement("option");
        opt.value = r;
        opt.textContent = r;
        ownerSel.appendChild(opt);
      });
      ownerSel.value = a.owner_role;
      ownerSel.disabled = readOnly;
      ownerSel.addEventListener("change", () => {
        if (readOnly) return;
        a.owner_role = ownerSel.value;
        a.updated_at = nowIso();
        safeCall(addAudit, "action_item_updated", { action_id: a.action_id, owner_role: a.owner_role });
        renderActions();
      });
      row.appendChild(ownerSel);

      const statusSel = document.createElement("select");
      statusSel.className = "miniSelect";
      [
        { v: "open", t: "open" },
        { v: "planned", t: "planned" },
        { v: "done", t: "done" }
      ].forEach((s) => {
        const opt = document.createElement("option");
        opt.value = s.v;
        opt.textContent = s.t;
        statusSel.appendChild(opt);
      });
      statusSel.value = a.status;
      statusSel.disabled = readOnly;
      statusSel.addEventListener("change", () => {
        if (readOnly) return;
        a.status = statusSel.value;
        a.updated_at = nowIso();
        safeCall(addAudit, "action_item_updated", { action_id: a.action_id, status: a.status });
        renderActions();
      });
      row.appendChild(statusSel);

      card.appendChild(row);

      const notes = document.createElement("textarea");
      notes.className = "miniTextarea";
      notes.placeholder = "备注：例如补充哪份报告/由谁输出/预计完成时间…";
      notes.value = a.notes || "";
      notes.disabled = readOnly;
      notes.addEventListener("change", () => {
        if (readOnly) return;
        a.notes = notes.value;
        a.updated_at = nowIso();
        safeCall(addAudit, "action_item_updated", { action_id: a.action_id, notes_len: a.notes.length });
      });
      card.appendChild(notes);

      el.appendChild(card);
    }
  }

  return { renderSummary, renderMatrix, renderGaps, renderActions };
}
