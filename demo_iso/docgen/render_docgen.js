export function createDocgenRenderer(deps = {}) {
  const {
    $,
    state,
    ensureDocgenDefaults,
    renderDocgenTypeOptions,
    renderDocgenTypeForm,
    renderDocgenTemplatePreview,
    renderDocgenTemplateValidation,
    renderDocgenDocxTemplates,
    renderDocgenFieldDict,
    renderDocgenReference,
    renderDocgenProductMeta,
    renderDocgenProductSourcesTable,
    renderDocgenFieldValues,
    renderDocgenSectionValues,
    renderDocgenInstances,
    renderDocgenDiffSelectors,
    renderDocgenValidation,
    renderDocgenEvidenceSummary,
    renderDocgenEvidenceMatrix,
    renderDocgenQuality,
    renderDocgenMapping,
    currentDocType,
    docgenDeliveryRules,
    renderDocgenFieldDictionarySummary
  } = deps;

  const safeCall = (fn, ...args) => {
    if (typeof fn === "function") return fn(...args);
    return undefined;
  };

  function renderDocgen() {
    safeCall(ensureDocgenDefaults);
    safeCall(renderDocgenTypeOptions);
    safeCall(renderDocgenTypeForm);
    safeCall(renderDocgenTemplatePreview);
    safeCall(renderDocgenTemplateValidation);
    safeCall(renderDocgenDocxTemplates);
    safeCall(renderDocgenFieldDict);
    safeCall(renderDocgenReference);
    safeCall(renderDocgenProductMeta);
    safeCall(renderDocgenProductSourcesTable);
    safeCall(renderDocgenFieldValues);
    safeCall(renderDocgenSectionValues);
    safeCall(renderDocgenInstances);
    safeCall(renderDocgenDiffSelectors);
    safeCall(renderDocgenValidation, null);
    safeCall(renderDocgenEvidenceSummary);
    safeCall(renderDocgenEvidenceMatrix);
    safeCall(renderDocgenQuality);
    safeCall(renderDocgenMapping);

    const dt = safeCall(currentDocType);
    const titleEl = safeCall($, "docgenDocTitle");
    const versionEl = safeCall($, "docgenDocVersion");
    if (titleEl && !titleEl.value) titleEl.value = `${dt?.name || "质量文档"}（${state.docgen.product_meta?.product_name || "产品"}）`;
    if (versionEl && !versionEl.value) versionEl.value = "DRAFT.1";

    const overwriteSel = safeCall($, "docgenGenerateOverwrite");
    if (overwriteSel) overwriteSel.value = state.docgen.generate_prefs?.overwrite ? "yes" : "no";
    const deliverySel = safeCall($, "docgenDeliveryMode");
    if (deliverySel) deliverySel.value = state.docgen.prefs?.delivery_mode || "off";
    const batchSel = safeCall($, "docgenBatchMode");
    if (batchSel) batchSel.value = state.docgen.prefs?.batch_mode || "draft";
    const thresholdInput = safeCall($, "docgenDeliveryThreshold");
    if (thresholdInput) thresholdInput.value = state.docgen.prefs?.delivery_threshold ?? 85;
    const roles = new Set(state.docgen.prefs?.approval_roles || []);
    if (safeCall($, "docgenApprovalRoleQa")) safeCall($, "docgenApprovalRoleQa").checked = roles.has("qa_manager");
    if (safeCall($, "docgenApprovalRoleRa")) safeCall($, "docgenApprovalRoleRa").checked = roles.has("ra_manager");
    if (safeCall($, "docgenApprovalRoleEng")) safeCall($, "docgenApprovalRoleEng").checked = roles.has("engineer");

    const rules = safeCall(docgenDeliveryRules) || {};
    if (safeCall($, "docgenGateTemplateApproved")) safeCall($, "docgenGateTemplateApproved").checked = !!rules.require_template_approved;
    if (safeCall($, "docgenGateTemplatePolicy")) safeCall($, "docgenGateTemplatePolicy").checked = !!rules.require_template_policy_ok;
    if (safeCall($, "docgenGateDictApproved")) safeCall($, "docgenGateDictApproved").checked = !!rules.require_dict_approved;
    if (safeCall($, "docgenGateEvidence")) safeCall($, "docgenGateEvidence").checked = !!rules.require_evidence;
    if (safeCall($, "docgenGateProductEvidence")) safeCall($, "docgenGateProductEvidence").checked = !!rules.require_product_evidence;
    if (safeCall($, "docgenGateQuality")) safeCall($, "docgenGateQuality").checked = !!rules.require_quality_score;
    if (safeCall($, "docgenGateDocxTags")) safeCall($, "docgenGateDocxTags").checked = !!rules.require_docx_core_tags;
    if (safeCall($, "docgenGateBundleApproved")) safeCall($, "docgenGateBundleApproved").checked = !!rules.require_bundle_approved;
    safeCall(renderDocgenFieldDictionarySummary);
  }

  return { renderDocgen };
}
