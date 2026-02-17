# Demo: Change Impact Copilot (V1)

This is a static demo (no backend) that shows the intended final UX:

- A button inside a change form: "Generate impact analysis draft"
- Evidence-first outputs (each item must cite controlled docs)
- Tenant mapping (multi-company) via per-tenant configuration
- Simple auth simulation (role-based doc access + audit trail)
- Mapping preview (tenant payload -> common Change) + mock write-back packet
- 20 one-click demo flows for QA walkthrough
- Includes "controlled ingest" mock (approve -> indexed -> can be cited)
- Includes "replay/sandbox" mock (run 20 samples to validate mapping/rules)
- Includes "ops & security" mock (DLP export gate + watermark + health panel)
- Includes "connector SDK" mock (API examples for doc/QMS/change integration)
- Includes "data quality check" mock (metadata/version/status scan)
- Includes "evidence drift" mock (doc publish new version -> requires re-generate/re-sign)
- Includes "config center" mock (edit mapping JSON + validate + hot reload)
- Includes "POC pack" mock (generate/export acceptance checklist)
- Multi-tenant isolation demo: docs/samples scoped by `tenant_id`
- Includes "tenant isolation self-check" mock (prove no cross-tenant evidence)
- Includes "deployment pack" mock (delivery checklist + compose/k8s examples)
- Includes "pricing/packaging" mock (quote + scope statement)
- Includes "admin console" mock (auth mode + export policy + version upgrade/rollback)
- Includes "support bundle" mock (one-click export for acceptance/troubleshooting)

## Run

Recommended (avoids browser `file://` fetch restrictions):

```powershell
cd demo
python -m http.server 8080
```

Then open `http://localhost:8080`.
