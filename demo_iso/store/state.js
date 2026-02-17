export function nowIso() {
  return new Date().toISOString();
}

export function defaultFieldDictionaryMeta() {
  const ts = nowIso();
  return {
    version: "1.0",
    status: "draft",
    owner: "",
    approvals: [],
    change_log: [],
    created_at: ts,
    updated_at: ts,
    approved_at: null,
    approved_by: ""
  };
}

export function defaultDocgenState() {
  return {
    doc_types: [],
    product_meta: {
      product_name: "",
      model: "",
      classification: "",
      intended_use: "",
      manufacturer: "",
      device_family: "",
      risk_class: "",
      regulatory_path: ""
    },
    product_sources: {},
    field_values: {},
    section_values: {},
    doc_instances: [],
    doc_bundles: [],
    docx_templates: [],
    reference_text: "",
    reference_source: null,
    generate_prefs: {
      overwrite: false
    },
    field_dictionary: {
      standard_fields: [],
      aliases: {},
      meta: defaultFieldDictionaryMeta()
    },
    prefs: {
      selected_doc_type_id: null,
      selected_doc_instance_id: null,
      selected_docx_template_id: null,
      selected_bundle_id: null,
      bundle_candidate_ids: [],
      delivery_mode: "off",
      batch_mode: "draft",
      delivery_threshold: 85,
      approval_roles: ["qa_manager", "ra_manager"],
      conflict_filters: {
        kind: "all",
        query: "",
        sort: "count_desc"
      },
      conflict_history_filters: {
        mode: "all",
        query: "",
        limit: 40
      },
      conflict_signer: {
        name: "",
        type: "primary",
        role: "",
        note: ""
      },
      evidence_strategy: {
        max_docs_per_target: 2,
        max_docs_per_type: 1,
        prefer_admissible: true,
        allow_non_admissible_fallback: true,
        weights: {
          status_effective: 18,
          status_approved: 12,
          status_controlled: 10,
          status_draft: 4,
          admissible: 10,
          effective_ok: 6,
          effective_unknown: 0,
          effective_not_yet: -6,
          effective_expired: -12,
          applicable_ok: 6,
          applicable_unknown: 0,
          applicable_not: -8,
          doc_type_match: 10,
          keyword_hit: 2,
          anchor_hint: 2,
          version_recency: 4,
          content_present: 2
        }
      },
      delivery_rules: {
        require_template_approved: true,
        require_template_policy_ok: true,
        require_dict_approved: false,
        require_evidence: true,
        require_product_evidence: true,
        require_quality_score: true,
        require_docx_core_tags: true
      }
    }
  };
}

export function defaultEvaluationState() {
  return {
    golden_sets: [],
    prefs: {
      selected_set_id: null,
      selected_case_id: null
    },
    last_report: null
  };
}

export function defaultEvidencePolicy() {
  return {
    require_effective_status: true,
    require_anchor: true,
    require_version: true,
    require_effective_date: true,
    require_applicable: false,
    require_content: false,
    min_docs_per_type: 1,
    strict_enforce: true
  };
}

export function createInitialState() {
  return {
    tenants: [],
    tenant_store: {},
    selectedTenant: null,
    tenant_mappings: {},
    frameworks: [],
    reqbank: null,
    reqbank_source: "static",
    reqbank_integrity: null,
    packages: [],
    packages_seed: [],
    flows: [],
    action_items: [],
    matrix_filters: { query: "", status: "all", severity: "all", onlyGaps: "no" },
    review_history: [],
    run_diff: null,
    req_gov: {},
    req_mode: "approved",
    scan_findings: [],
    selectedFramework: null,
    selectedReqVer: null,
    selectedPackage: null,
    role: "ra_manager",
    evidence_overrides: {},
    evidence_policy: null,
    templates: [],
    template_prefs: {},
    ui_prefs: {},
    audit: [],
    audit_chain_last: "GENESIS",
    review: null,
    req_diff: null,
    audit_sample: null,
    usecase_results: {},
    use_cases: [],
    flow_running: false,
    flow_cancel: false,
    playlist_running: false,
    playlist_cancel: false,
    flow_delay_ms: 420,
    playlist_errors: 0,
    playlist_last_summary: null,
    _editing_doc_id: null,
    docgen: null,
    audit_filters: { query: "", limit: 120 },
    evaluation: null
  };
}
