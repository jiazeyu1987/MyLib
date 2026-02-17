# demo_iso server (LAN 产品版)

This server turns `demo_iso/` from a pure in-browser demo into a deliverable LAN package:

- Session auth (optional but enabled by default)
- Tenant state persistence (audit/history/action items/governance; locally imported evidence excerpts are client-local by default)
- Tenant mapping persistence
- Static hosting for `demo_iso/` UI
- DocGen renderer (docx/pdf) for quality document generation

## Run

```powershell
cd demo_iso/server
npm install
npm start
```

Open `http://localhost:8081`.

## Tests

```powershell
cd demo_iso/server
npm test
```

## Setup (config.json generator)

```powershell
cd demo_iso/server
powershell -ExecutionPolicy Bypass -File .\bin\setup.ps1
```

This creates `config.json` with a strong random `sessionSecret` and default backup/audit settings.

## Run (Ops Scripts)

Start in background (writes `run.pid`):

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\run.ps1 -Port 8081
```

Stop background process:

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\stop.ps1
```

## Config

Create `demo_iso/server/config.json` (optional):

```json
{
  "host": "0.0.0.0",
  "port": 8081,
  "authEnabled": "1",
  "sessionSecret": "CHANGE_ME",
  "productName": "法规符合性审阅助手",
  "allowOrigins": [],
  "tenantsFile": "data/tenants.json",
  "storageDir": "storage",
  "sessionsDir": "sessions",
  "usersFile": "users.json",
  "serverAuditMaxBytes": 10485760,
  "serverAuditMaxFiles": 8,
  "autoBackupEnabled": "1",
  "autoBackupIntervalMinutes": 60,
  "autoBackupMaxFiles": 24,
  "llm": {
    "mode": "mock",
    "endpoint": "http://127.0.0.1:11434/v1/chat/completions",
    "model": "local-model",
    "apiKey": "",
    "timeoutMs": 30000
  }
}
```

Template: `demo_iso/server/config.example.json`.

Env overrides:

- `DEMO_ISO_HOST`
- `DEMO_ISO_PORT`
- `DEMO_ISO_AUTH` (`1`/`0`)
- `DEMO_ISO_AUTO_LOGIN` (`1`/`0`)
- `DEMO_ISO_AUTO_LOGIN_USER`
- `DEMO_ISO_AUTO_LOGIN_ROLES` (comma separated)
- `DEMO_ISO_AUTO_LOGIN_TENANTS` (comma separated, or `*`)
- `DEMO_ISO_SESSION_SECRET`
- `DEMO_ISO_PRODUCT_NAME`
- `DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD`
- `DEMO_ISO_AUDIT_MAX_BYTES`
- `DEMO_ISO_AUDIT_MAX_FILES`
- `DEMO_ISO_BACKUP_ENABLED` (`1`/`0`)
- `DEMO_ISO_BACKUP_INTERVAL_MIN`
- `DEMO_ISO_BACKUP_MAX_FILES`
- `DEMO_ISO_STORAGE_DIR`
- `DEMO_ISO_SESSIONS_DIR`
- `DEMO_ISO_USERS_FILE`
- `DEMO_ISO_LLM_MODE` (`mock`/`http`/`off`)
- `DEMO_ISO_LLM_ENDPOINT`
- `DEMO_ISO_LLM_MODEL`
- `DEMO_ISO_LLM_API_KEY`
- `DEMO_ISO_LLM_TIMEOUT_MS`

## Default User

On first run, the server creates `demo_iso/server/users.json` with:

- `admin` with a random password (stored as `password_scrypt`)

## Auto Login (Demo Convenience)

By default, auto-login is **enabled** and will create a session as `admin` (if present).  
This is for demo convenience. For production/LAN delivery, set `DEMO_ISO_AUTO_LOGIN=0`.

Tip: set a known bootstrap password (recommended for deployment automation):

```powershell
$env:DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD="YOUR_PASSWORD"
npm start
```

Update `users.json` for your LAN deployment.

Supports:

- plaintext: `password`
- hashed: `password_scrypt` (recommended for LAN deployments)

Generate `password_scrypt`:

```powershell
cd demo_iso/server
node .\\bin\\hash-password.js "YOUR_PASSWORD"
```

Then put it into `users.json` and remove `password`.

Or add/update a user directly:

```powershell
cd demo_iso/server
node .\\bin\\add-user.js alice "YOUR_PASSWORD" ra_manager,qa_manager "*"
```

List users:

```powershell
cd demo_iso/server
node .\\bin\\list-users.js
```

Disable a user (prevents login):

```powershell
cd demo_iso/server
node .\\bin\\disable-user.js alice
```

Set password (writes `password_scrypt` and removes plaintext `password`):

```powershell
cd demo_iso/server
node .\\bin\\set-password.js alice "NEW_PASSWORD"
```

## Doctor (Ops)

Quick environment / deployment checks:

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\doctor.ps1 -Port 8081
```

## Health / Backup (Ops)

- `GET /api/health/detail` returns server health + backup summary (auth required unless `authEnabled=0`).
- `GET /api/metrics` returns request/latency/error metrics snapshot (role-gated).
- Automatic backups are enabled by default (`autoBackupEnabled=1`).
- Manual backup: `POST /api/backup/run` (qa_manager / ra_manager).
- List backups: `GET /api/backup/list` (qa_manager / ra_manager).
- Download backup: `GET /api/backup/download/:filename` (qa_manager / ra_manager).

## DocGen (docx/pdf)

Render quality document drafts from templates:

- `POST /api/docgen/render` (qa_manager / ra_manager / engineer)
- `format`: `docx` or `pdf`
- Payload: `{ doc_title, version, product, fields, sections, docx_template_id?, tenant_id? }`
- If `docx_template_id` is provided (with `tenant_id`), the server renders using a stored docx template.

Generate section drafts using local LLM (or mock):

- `POST /api/docgen/generate` (qa_manager / ra_manager / engineer)
- Payload: `{ product, fields, sections, reference_text }`
- Default mode is `mock`; configure `llm` in `config.json` to use local model.

Parse reference docx/pdf (server-side, in-memory, no storage):

- `POST /api/docgen/parse-file` (qa_manager / ra_manager / engineer, multipart form `file`)

Manage docx templates (stored under `storage/docgen_templates/<tenantId>/`):

- `POST /api/docgen/docx-template/:tenantId` (multipart form `file`)
- `GET /api/docgen/docx-template/:tenantId/:templateId`
- `POST /api/docgen/docx-template/:tenantId/delete` (JSON `{ template_id }`)

Sample docx templates live in `demo_iso/assets/docx-templates` (upload via UI).

## Packaging (Zip)

Create a clean delivery zip (excludes `node_modules/`, `storage/`, `sessions/`, local `users.json`/`config.json`):

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\package.ps1
```

Output: `demo_iso\\dist\\demo_iso-lan-product-<version>.zip`

Offline packaging (includes `node_modules/` so it can start without `npm install`):

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\package.ps1 -IncludeNodeModules
```

Output: `demo_iso\\dist\\demo_iso-lan-product-<version>-offline.zip`

## Backup / Restore (Ops)

Backup server data (tenant state/mapping, users, config):

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\backup.ps1
```

Restore from a backup zip (overwrites server files; stop the server first):

```powershell
cd demo_iso\\server
powershell -ExecutionPolicy Bypass -File .\\bin\\restore.ps1 -ZipPath .\\backups\\demo_iso-server-backup_YYYYMMDD_HHMMSS.zip -Force
```

## API Notes (LAN 产品版)

- `GET /api/tenants` returns tenant list filtered by `allowed_tenants` (product mode convenience).
- `GET /api/state/:tenantId` loads per-tenant state; `PUT /api/state/:tenantId` saves it (role-gated; `auditor` cannot write; server strips locally imported evidence excerpts by default).
- `GET /api/mapping/:tenantId` loads tenant mapping; `PUT /api/mapping/:tenantId` saves it (role-gated; `auditor` cannot write).
- `GET /api/reqbank` reads the current requirement bank (default or custom), with integrity sha256.
- `PUT /api/reqbank` uploads a custom requirement bank (requires `qa_manager` / `ra_manager`).
- `POST /api/reqbank/reset` resets to the built-in default (requires `qa_manager` / `ra_manager`).
- `GET /api/health/detail` returns health checks + backup summary (requires login when auth is enabled).
- `GET /api/metrics` returns metrics snapshot (requires login when auth is enabled).
- `GET /api/backup/list` returns available server backups (requires `qa_manager` / `ra_manager`).
- `POST /api/backup/run` creates a new server backup (requires `qa_manager` / `ra_manager`).
- `GET /api/backup/download/:filename` downloads a backup file (requires `qa_manager` / `ra_manager`).
- `GET /api/users` returns user list (requires `qa_manager` / `ra_manager`).
- `PUT /api/users/:username` upserts a user (requires `qa_manager` / `ra_manager`).
- `GET /api/export/ops-handoff` exports an ops handoff bundle (requires `qa_manager` / `ra_manager`).
- `GET /api/server-audit/:tenantId?limit=200` returns server-side audit tail (jsonl based; role-gated, read-only).
- `GET /api/export/server-audit/:tenantId?limit=2000` downloads server-side audit tail with integrity sha256 (role-gated).
- Tip: use `tenantId=global` to view system-level events (login/backup/user/ops export).
- `GET /api/export/tenant/:tenantId` downloads a server snapshot (state + mapping + server audit tail) with `integrity_sha256` (role-gated).
- `POST /api/import/tenant/:tenantId` imports a server snapshot wrapper (requires `qa_manager` / `ra_manager`).

## Security Notes (LAN 产品版)

- State-changing endpoints use a same-origin check (Origin/Referer) when `authEnabled=1` to reduce CSRF risk in LAN deployments.
