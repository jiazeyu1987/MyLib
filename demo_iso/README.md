# Regulatory Compliance Review Copilot (LAN 产品版)

Reference UI + LAN 产品版 server mode for a “法规符合性审阅助手”:

- Requirement Bank (versioned checkpoints, not legal opinions)
- Evidence KB (submission docs with anchors + controlled status)
- Coverage matrix + GAP list (evidence-first)
- Evidence trace export (JSON with anchors)
- Checkpoint evidence-chain dialog + audit sampling (risk/gap/random) export
- Audit pack export (versions + traceability)
- 20 auto-run flows (10 demo + 10 common)
- 10 use-case buttons (auto-run real scenarios) + run all (configurable via `data/use_cases.json`)
- Use-case results list + export (per tenant)
- GAP -> Action Plan (owner/status/notes)
- Per-document controlled approval (toggle)
- Matrix summary + filters (status/severity/query)
- “Inconsistent” (needs fix) highlights when evidence exists but conflicts/doesn't align (demo heuristics)
- Review history + run-to-run diff (“本次审阅变化”)
- CSV export (matrix/actions) + print-to-PDF report
- Markdown report export (overview/gaps/actions/compat/scan)
- Delivery pack export (single JSON: report_md + CSVs + mapping + integrity sha256; requires signed review) + verification dialog
- Requirement bank governance (approved vs staged pull/approve)
- Requirement bank update center (version list + update frequency + freeze policy)
- Requirement bank update center adds source-evidence registry + manual check log + overdue warnings
- Requirement bank update history + review log
- Evidence quality scan (controlled status / missing evidence types / basic version sanity)
- Evidence admission policy (status/anchor/version/effective/applicability/content) + min per type + policy block alerts
- Golden set playback evaluation (recall/mismatch/evidence hit rate) + evaluation report export
- Multi-tenant demo (tenant selector + isolated governance/history/action items)
- Tenant mapping (evidence type mapping across different doc_type naming)
- Mapping inspector dialog (“查看映射”) + scan flags for unmapped doc_type
- Mapping recommendation export (“导出映射建议”) + scan flags for fallback usage
- Mapping JSON import (“导入映射 JSON”) + scan flags for mapping target missing doc_type
- Local file import (browser-only evidence ingest; content is stored on the importing PC's browser `localStorage`, not uploaded to the server by default)
- Local cache viewer/clear (helps controlled-doc confidentiality on shared PCs)
- Requirement bank server API (import/export/reset; supports offline “latest checkpoint library” updates)
- Evidence file hash metadata (sha256) saved as traceability without storing content on server
- Signature metadata (signer name/department/title/org) persisted in review pack and audit chain
- Sign template (required fields + sign method/token label per tenant)
- Evidence metadata editor (edit doc_type/status/version/anchor + delete LOCAL evidence)
- Template Studio: template creation + extraction + compare (template vs doc/file) + export/import + governance (status/owner/approvals) + clone version + skeleton Markdown + create draft evidence
- DocGen: quality document generation (doc type + template/field dictionary + product model + docx/pdf render + approval/version)
- DocGen product model mapping (product fields + evidence linkage) + product evidence coverage
- DocGen version diff + export pack (integrity sha256)
- DocGen pack import (integrity verification)
- DocGen AI draft generation (reference doc + local LLM or mock)
- DocGen delivery gate configuration (template approval / evidence / score / docx tags)
- DocGen product-level bundle (cross-document approvals + export pack)
- DocGen bundle pack import (integrity verification)
- Delivery pack gate can require approved doc bundle
- Bundle submit/approve enforces all included docs approved
- DocGen field dictionary standard (cross-tenant field alignment + import/export)
- DocGen field dictionary governance (version/status/approvals) + delivery gate
- DocGen compliance explainability (hit sources in report)
- DocGen reference text stored locally by default (not uploaded to server unless explicitly provided via API)
- DocGen can parse reference docx/pdf via server (in-memory only)
- DocGen template extraction/compare supports docx/pdf via server (in-memory only)
- DocGen docx 模板库（上传/下载/删除）+ 模板变量检查 + 模板渲染（占位符）
- DocGen reference auto-mapping to template sections/fields
- DocGen 示例模板包：`demo_iso/assets/docx-templates`
- Compatibility panel (mapped evidence-type coverage per tenant/framework)
- Compatibility CSV export + scan warns “draft-only blocks strict mode”
- Compatibility panel includes required-but-unmapped types + summary chips
- Review-pack import + integrity verification (sha256 + audit chain)
- Audit log export (per-tenant)
- Support bundle export (implementation/QA handoff)
- Ops handoff bundle export (server config + health + users + backups)
- Delivery checklist + runbook for LAN handoff
- Review/support exports redact action-item notes based on content mode
- Reset buttons (per-tenant / all) for clean demos
- Evidence bundle export/import (share demo evidence across PCs)
- Evidence bundle import verifier dialog (sha256 + summary)
- Evidence bundle content mode (redacted/metadata/full)
- Export content mode applies to QMS payload + Markdown report + support bundle
- Support bundle scan details are redacted/omitted based on content mode
- “Full” export mode is role-gated + confirm (ra/qa only)
- Export mode banner shows non-default export_content_mode
- Playlist runner (play demo/common/all flows with speed control)
- Playlist recommended route + reset-per-flow option
- One-click regulator compare dialog (CFDA/NMPA vs FDA vs CE)
- QMS writeback payload export (JSON for mapping/adaptation)
- Requirement dialog shows related evidence + linked action item
- LAN user manager (roles/tenants/disable) for qa_manager / ra_manager
- Deployment health check + config wizard
- Metrics snapshot export (requests/errors/latency) + ops handoff include
- Delivery manifest export (file list + sha256)
- Server backups (manual trigger + list + download; optional auto-backup)

## Run

```powershell
cd demo_iso
python -m http.server 8081
```

Open `http://localhost:8081`.

## LAN Product Mode (Recommended)

For a more product-like delivery (session auth + persisted tenant state/mapping), run:

```powershell
cd demo_iso/server
npm install
npm start
```

Open `http://localhost:8081`.

Notes:

- First run creates `demo_iso/server/users.json` with `admin` + random password (printed in server console once). You can set `DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD` to control it.
- Change passwords for LAN use; `demo_iso/server` supports `password_scrypt` (see `demo_iso/server/README.md`).
- In product mode, tenant state/mapping is persisted on the server and the UI shows a save indicator.
- `auditor` role is read-only: UI disables edits/imports/approvals and the server rejects write attempts (product guardrail).
- In product mode, tenant list can be served by the backend from `demo_iso/data/tenants.json` (see `tenantsFile` in `demo_iso/server/config.example.json`).
- Evidence approvals / local evidence metadata are isolated per tenant and persisted via server-side state; locally imported excerpts stay on the importing PC by default.
- Selected framework/package, strict mode and export content mode are also persisted per tenant.
- Use “导出服务器快照” to download a tenant snapshot JSON from the server.
- Use “导入服务器快照” to restore a tenant snapshot (requires `qa_manager` / `ra_manager`).
- Use “查看服务器审计” to view server-side audit tail (helpful for handoff/debug).
- Use “导出服务器审计包” to download server-side audit tail JSON with integrity sha256.
- Use “部署自检” to view server health details, and “配置向导” to generate `config.json`.
- Use “立即备份 / 查看备份” (qa_manager / ra_manager) to manage server backups.
- Use `powershell -ExecutionPolicy Bypass -File .\\bin\\setup.ps1` to generate `config.json` with a random `sessionSecret`.

## Packaging (Zip)

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\package.ps1
```

Output: `demo_iso\\dist\\demo_iso-lan-product-<version>.zip`

Offline packaging (includes `node_modules/`):

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\package.ps1 -IncludeNodeModules
```

Output: `demo_iso\\dist\\demo_iso-lan-product-<version>-offline.zip`

## What To Show QA/RA

- Click a flow under “预设流程” to auto-run and generate matrix + GAP.
- Use “待批准=最新版” to preview the latest requirement bank version and see the diff.
- After “确认并签发”, export a `review-pack_*.json` file (includes audit chain hash + integrity sha256).
- “行动项（Action Plan）” turns GAP into trackable remediation items; export includes `action_items`.

## Ops Docs

- `RUNBOOK.md` covers start/stop, backup/restore, upgrade, audit exports.
- `DELIVERY_CHECKLIST.md` is a handoff checklist for delivery.
- Tests: `cd demo_iso/server` then `npm test`
