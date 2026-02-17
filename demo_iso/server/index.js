const fs = require("fs");
const path = require("path");

const express = require("express");
const helmet = require("helmet");
const morgan = require("morgan");
const rateLimit = require("express-rate-limit");
const session = require("express-session");
const FileStoreFactory = require("session-file-store");
const cookieParser = require("cookie-parser");
const { z } = require("zod");
const crypto = require("crypto");
const { Document, Packer, Paragraph, HeadingLevel } = require("docx");
const PDFDocument = require("pdfkit");
const PizZip = require("pizzip");
const Docxtemplater = require("docxtemplater");
const multer = require("multer");
const mammoth = require("mammoth");
const pdfParse = require("pdf-parse");

const ROOT_DIR = path.resolve(__dirname, "..");
const DEFAULT_STORAGE_DIR = path.resolve(__dirname, "storage");
const DEFAULT_SESSIONS_DIR = path.resolve(__dirname, "sessions");

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function fileSha256(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function writeJsonAtomic(filePath, obj) {
  const tmp = `${filePath}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

function resolveMaybeRelative(raw, baseDir) {
  const v = String(raw || "").trim();
  if (!v) return null;
  return path.isAbsolute(v) ? v : path.resolve(baseDir, v);
}

function loadConfig() {
  const configPath = path.resolve(__dirname, "config.json");
  const cfg = readJson(configPath, {});
  const storageRaw = process.env.DEMO_ISO_STORAGE_DIR || cfg.storageDir || "";
  const storageDir = resolveMaybeRelative(storageRaw, __dirname) || DEFAULT_STORAGE_DIR;
  const sessionsRaw = process.env.DEMO_ISO_SESSIONS_DIR || cfg.sessionsDir || "";
  const sessionsResolved = resolveMaybeRelative(sessionsRaw, __dirname);
  const sessionsDir = sessionsResolved || (storageRaw ? path.resolve(storageDir, "sessions") : DEFAULT_SESSIONS_DIR);
  const usersRaw = process.env.DEMO_ISO_USERS_FILE || cfg.usersFile || "";
  const usersFile = resolveMaybeRelative(usersRaw, __dirname) || path.resolve(__dirname, "users.json");
  const tenantsFileRaw = typeof cfg.tenantsFile === "string" && cfg.tenantsFile.trim() ? cfg.tenantsFile.trim() : null;
  const tenantsFileResolved = tenantsFileRaw
    ? path.isAbsolute(tenantsFileRaw)
      ? tenantsFileRaw
      : path.resolve(ROOT_DIR, tenantsFileRaw)
    : path.resolve(ROOT_DIR, "data", "tenants.json");
  const llmCfg = cfg.llm && typeof cfg.llm === "object" ? cfg.llm : {};
  return {
    port: Number(process.env.DEMO_ISO_PORT || cfg.port || 8081),
    host: String(process.env.DEMO_ISO_HOST || cfg.host || "0.0.0.0"),
    authEnabled: String(process.env.DEMO_ISO_AUTH || cfg.authEnabled || "1") === "1",
    autoLoginEnabled: String(process.env.DEMO_ISO_AUTO_LOGIN || cfg.autoLoginEnabled || "1") === "1",
    autoLoginUser: String(process.env.DEMO_ISO_AUTO_LOGIN_USER || cfg.autoLoginUser || "admin"),
    autoLoginRoles: String(process.env.DEMO_ISO_AUTO_LOGIN_ROLES || cfg.autoLoginRoles || "ra_manager,qa_manager"),
    autoLoginTenants: String(process.env.DEMO_ISO_AUTO_LOGIN_TENANTS || cfg.autoLoginTenants || "*"),
    sessionSecret: String(process.env.DEMO_ISO_SESSION_SECRET || cfg.sessionSecret || "CHANGE_ME_DEMO_ISO"),
    productName: String(process.env.DEMO_ISO_PRODUCT_NAME || cfg.productName || "法规符合性审阅助手"),
    allowOrigins: Array.isArray(cfg.allowOrigins) ? cfg.allowOrigins : [],
    tenantsFile: tenantsFileResolved,
    storageDir,
    sessionsDir,
    usersFile,
    serverAuditMaxBytes: Number(process.env.DEMO_ISO_AUDIT_MAX_BYTES || cfg.serverAuditMaxBytes || 10 * 1024 * 1024),
    serverAuditMaxFiles: Number(process.env.DEMO_ISO_AUDIT_MAX_FILES || cfg.serverAuditMaxFiles || 8),
    autoBackupEnabled: String(process.env.DEMO_ISO_BACKUP_ENABLED || cfg.autoBackupEnabled || "1") === "1",
    autoBackupIntervalMinutes: Number(process.env.DEMO_ISO_BACKUP_INTERVAL_MIN || cfg.autoBackupIntervalMinutes || 60),
    autoBackupMaxFiles: Number(process.env.DEMO_ISO_BACKUP_MAX_FILES || cfg.autoBackupMaxFiles || 24),
    llm: {
      mode: String(process.env.DEMO_ISO_LLM_MODE || llmCfg.mode || "mock"),
      endpoint: String(process.env.DEMO_ISO_LLM_ENDPOINT || llmCfg.endpoint || ""),
      model: String(process.env.DEMO_ISO_LLM_MODEL || llmCfg.model || ""),
      apiKey: String(process.env.DEMO_ISO_LLM_API_KEY || llmCfg.apiKey || ""),
      timeoutMs: Number(process.env.DEMO_ISO_LLM_TIMEOUT_MS || llmCfg.timeoutMs || 30000)
    }
  };
}

function safeEndpoint(endpoint) {
  const raw = String(endpoint || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}`;
  } catch {
    return raw.length > 120 ? raw.slice(0, 120) + "…" : raw;
  }
}

const config = loadConfig();
const STORAGE_DIR = config.storageDir;
const SESSIONS_DIR = config.sessionsDir;
const BACKUP_DIR = path.resolve(STORAGE_DIR, "backups");

ensureDir(STORAGE_DIR);
ensureDir(SESSIONS_DIR);
ensureDir(BACKUP_DIR);

const serverPackage = readJson(path.resolve(__dirname, "package.json"), { version: "0.0.0" });

const MAX_STATE_BYTES = 1024 * 1024; // 1MB
const MAX_MAPPING_BYTES = 256 * 1024; // 256KB
const MAX_REQBANK_BYTES = 4 * 1024 * 1024; // 4MB (checkpoint library, no standard fulltext)
const MAX_DOCGEN_BYTES = 1024 * 1024; // 1MB (docgen payload)

const METRICS_SAMPLE_SIZE = 200;
const metrics = {
  started_at: new Date().toISOString(),
  requests_total: 0,
  requests_by_method: {},
  responses_by_status: {},
  errors_total: 0,
  latency_ms: { samples: [], avg: null, p50: null, p95: null },
  last_errors: []
};

function recordMetric(req, statusCode, durationMs) {
  metrics.requests_total += 1;
  const method = req.method || "UNKNOWN";
  metrics.requests_by_method[method] = (metrics.requests_by_method[method] || 0) + 1;
  metrics.responses_by_status[statusCode] = (metrics.responses_by_status[statusCode] || 0) + 1;
  if (statusCode >= 500) {
    metrics.errors_total += 1;
    metrics.last_errors.unshift({
      ts: new Date().toISOString(),
      status: statusCode,
      path: req.originalUrl || req.url || ""
    });
    metrics.last_errors = metrics.last_errors.slice(0, 20);
  }

  if (Number.isFinite(durationMs)) {
    const samples = metrics.latency_ms.samples;
    samples.push(durationMs);
    if (samples.length > METRICS_SAMPLE_SIZE) samples.shift();
    if (samples.length > 0) {
      const sorted = samples.slice().sort((a, b) => a - b);
      const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length;
      const idx = (p) => sorted[Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)))];
      metrics.latency_ms.avg = Math.round(avg);
      metrics.latency_ms.p50 = idx(0.5);
      metrics.latency_ms.p95 = idx(0.95);
    }
  }
}

function metricsSnapshot() {
  return {
    started_at: metrics.started_at,
    requests_total: metrics.requests_total,
    requests_by_method: metrics.requests_by_method,
    responses_by_status: metrics.responses_by_status,
    errors_total: metrics.errors_total,
    latency_ms: {
      count: metrics.latency_ms.samples.length,
      avg: metrics.latency_ms.avg,
      p50: metrics.latency_ms.p50,
      p95: metrics.latency_ms.p95
    },
    last_errors: metrics.last_errors.slice(0, 10)
  };
}

const REQBANK_DEFAULT_PATH = path.resolve(ROOT_DIR, "data", "requirement_bank.json");
const REQBANK_CUSTOM_PATH = path.resolve(STORAGE_DIR, "requirement_bank.json");

const LoginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1)
});

function hasAnyRole(user, roles) {
  const rs = Array.isArray(user?.roles) ? user.roles : [];
  for (const r of roles) if (rs.includes(r)) return true;
  return false;
}

function requireAnyRole(roles) {
  return (req, res, next) => {
    if (!config.authEnabled) return next();
    const user = req.session?.user || null;
    if (hasAnyRole(user, roles)) return next();
    return res.status(403).json({ ok: false, error: "role_denied" });
  };
}

function usersFilePath() {
  return config.usersFile || path.resolve(__dirname, "users.json");
}

function scryptHash(pass) {
  const salt = crypto.randomBytes(16);
  const N = 16384;
  const r = 8;
  const p = 1;
  const keyLen = 32;
  const hash = crypto.scryptSync(pass, salt, keyLen, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function loadUsers() {
  const users = readJson(usersFilePath(), null);
  if (users) return users;

  const bootstrapPassword = String(process.env.DEMO_ISO_BOOTSTRAP_ADMIN_PASSWORD || "").trim();
  const passwordPlain =
    bootstrapPassword ||
    crypto
      .randomBytes(18)
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");

  // Create a default user file for first run (LAN product).
  // Security default: random password unless explicitly set via env.
  const seed = [
    {
      username: "admin",
      password_scrypt: scryptHash(passwordPlain),
      display_name: "Admin",
      roles: ["ra_manager", "qa_manager"],
      allowed_tenants: ["*"],
      disabled: false
    }
  ];
  writeJsonAtomic(usersFilePath(), seed);

  if (!bootstrapPassword) {
    // eslint-disable-next-line no-console
    console.warn(`[demo_iso] BOOTSTRAP admin created: username=admin password=${passwordPlain}`);
    // eslint-disable-next-line no-console
    console.warn("[demo_iso] Set a new password ASAP using: node .\\bin\\set-password.js admin \"NEW_PASSWORD\"");
  }
  return seed;
}

function saveUsers(users) {
  writeJsonAtomic(usersFilePath(), Array.isArray(users) ? users : []);
}

function normalizeAllowedTenants(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return ["*"];
  const out = [];
  for (const t of raw) {
    const v = String(t || "").trim();
    if (!v) continue;
    if (v === "*") {
      out.length = 0;
      out.push("*");
      break;
    }
    if (isSafeTenantId(v)) out.push(v);
  }
  return out.length === 0 ? ["*"] : Array.from(new Set(out));
}

const AllowedRoles = ["ra_manager", "qa_manager", "engineer", "auditor"];

function normalizeRoles(raw, fallback) {
  const list = Array.isArray(raw) ? raw : null;
  if (!list || list.length === 0) return fallback && fallback.length > 0 ? fallback : ["ra_manager"];
  const out = [];
  for (const r of list) {
    const v = String(r || "").trim();
    if (AllowedRoles.includes(v)) out.push(v);
  }
  return out.length > 0 ? Array.from(new Set(out)) : fallback && fallback.length > 0 ? fallback : ["ra_manager"];
}

const UserUpsertSchema = z
  .object({
    display_name: z.string().optional(),
    roles: z.array(z.string()).optional(),
    allowed_tenants: z.array(z.string()).optional(),
    disabled: z.boolean().optional(),
    password: z.string().optional()
  })
  .passthrough();

function verifyPassword(user, password) {
  // Support plaintext (password) and scrypt-hash (password_scrypt).
  // password_scrypt format: scrypt$N$r$p$saltHex$hashHex
  if (typeof user?.password_scrypt === "string" && user.password_scrypt.startsWith("scrypt$")) {
    try {
      const parts = user.password_scrypt.split("$");
      const N = Number(parts[1]);
      const r = Number(parts[2]);
      const p = Number(parts[3]);
      const salt = Buffer.from(parts[4], "hex");
      const expected = Buffer.from(parts[5], "hex");
      const out = crypto.scryptSync(password, salt, expected.length, { N, r, p });
      return crypto.timingSafeEqual(out, expected);
    } catch {
      return false;
    }
  }
  return user?.password === password;
}

function isTenantAllowed(user, tenantId) {
  const allowed = user?.allowed_tenants || [];
  if (allowed.includes("*")) return true;
  return allowed.includes(tenantId);
}

function isSafeTenantId(id) {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

function loadTenants() {
  const raw = readJson(config.tenantsFile, null);
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const t of list) {
    const tenant_id = String(t?.tenant_id || "");
    const name = String(t?.name || "");
    if (!tenant_id || !isSafeTenantId(tenant_id) || !name) continue;
    out.push({ ...t, tenant_id, name });
  }
  return out;
}

function validateMappingShape(mapping) {
  if (!mapping || typeof mapping !== "object") return { ok: false, error: "mapping must be object" };
  const etm = mapping.evidence_type_map;
  if (!etm || typeof etm !== "object") return { ok: false, error: "missing evidence_type_map" };
  for (const [k, v] of Object.entries(etm)) {
    if (typeof k !== "string" || !k) return { ok: false, error: "evidence_type_map keys must be strings" };
    if (!Array.isArray(v)) return { ok: false, error: `evidence_type_map[${k}] must be array` };
    for (const dt of v) if (typeof dt !== "string") return { ok: false, error: `evidence_type_map[${k}] items must be strings` };
  }
  if (mapping.qms_action_map && typeof mapping.qms_action_map !== "object") return { ok: false, error: "qms_action_map must be object" };
  return { ok: true };
}

function requireAuth(req, res, next) {
  if (!config.authEnabled) return next();
  if (req.session?.user) return next();
  res.status(401).json({ ok: false, error: "unauthorized" });
}

function safeUser(user) {
  if (!user) return null;
  const { password, password_scrypt, ...rest } = user;
  return rest;
}

function tenantStatePath(tenantId) {
  return path.resolve(STORAGE_DIR, `tenant_state_${tenantId}.json`);
}

function tenantMappingPath(tenantId) {
  return path.resolve(STORAGE_DIR, `tenant_mapping_${tenantId}.json`);
}

function serverAuditPath(tenantId) {
  return path.resolve(STORAGE_DIR, `server_audit_${tenantId}.jsonl`);
}

const DOCGEN_TEMPLATE_DIR = path.resolve(STORAGE_DIR, "docgen_templates");
ensureDir(DOCGEN_TEMPLATE_DIR);

function isSafeDocxTemplateId(id) {
  return /^[a-zA-Z0-9_-]{1,80}$/.test(String(id || ""));
}

function docgenTemplateDir(tenantId) {
  return path.resolve(DOCGEN_TEMPLATE_DIR, tenantId);
}

function docgenTemplatePath(tenantId, templateId) {
  return path.resolve(docgenTemplateDir(tenantId), `${templateId}.docx`);
}

const serverAuditLast = new Map(); // tenantId -> last chain hash

function serverAuditMetaPath(tenantId) {
  return path.resolve(STORAGE_DIR, `server_audit_${tenantId}.meta.json`);
}

function readServerAuditMeta(tenantId) {
  const meta = readJson(serverAuditMetaPath(tenantId), null);
  if (!meta || typeof meta !== "object") return null;
  return meta;
}

function writeServerAuditMeta(tenantId, meta) {
  writeJsonAtomic(serverAuditMetaPath(tenantId), meta || {});
}

function readTailText(filePath, maxBytes) {
  const fd = fs.openSync(filePath, "r");
  try {
    const st = fs.fstatSync(fd);
    const size = st.size;
    if (size <= 0) return "";
    const bytesToRead = Math.max(0, Math.min(maxBytes, size));
    const buf = Buffer.alloc(bytesToRead);
    fs.readSync(fd, buf, 0, bytesToRead, size - bytesToRead);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function readLastJsonlObject(filePath) {
  // Read only the tail to find the last non-empty JSONL line.
  // This avoids O(file_size) reads as audit logs grow.
  try {
    if (!fs.existsSync(filePath)) return null;
    const text = readTailText(filePath, 256 * 1024);
    const lines = text.split("\n").map((x) => x.trim()).filter(Boolean);
    if (lines.length === 0) return null;
    return JSON.parse(lines[lines.length - 1]);
  } catch {
    return null;
  }
}

function getServerAuditLast(tenantId) {
  if (serverAuditLast.has(tenantId)) return serverAuditLast.get(tenantId);
  const p = serverAuditPath(tenantId);
  try {
    const meta = readServerAuditMeta(tenantId);
    if (meta?.last_hash) {
      serverAuditLast.set(tenantId, meta.last_hash);
      return meta.last_hash;
    }
    const last = readLastJsonlObject(p);
    const h = last?.chain_hash || "GENESIS";
    serverAuditLast.set(tenantId, h);
    return h;
  } catch {
    serverAuditLast.set(tenantId, "GENESIS");
    return "GENESIS";
  }
}

function sha256Hex(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function rotateServerAuditIfNeeded(tenantId) {
  const maxBytes = Number.isFinite(config.serverAuditMaxBytes) ? config.serverAuditMaxBytes : 0;
  const maxFiles = Number.isFinite(config.serverAuditMaxFiles) ? config.serverAuditMaxFiles : 0;
  if (!maxBytes || maxBytes < 1024 * 64) return; // do not rotate if disabled or too small
  if (!maxFiles || maxFiles < 1) return;

  const p = serverAuditPath(tenantId);
  try {
    if (!fs.existsSync(p)) return;
    const st = fs.statSync(p);
    if (!st.isFile()) return;
    if (st.size <= maxBytes) return;

    const ts = new Date().toISOString().replaceAll(":", "").replaceAll("-", "").replaceAll(".", "");
    const rotated = path.resolve(STORAGE_DIR, `server_audit_${tenantId}_${ts}.jsonl`);
    fs.renameSync(p, rotated);

    // Best-effort prune old rotated files.
    const prefix = `server_audit_${tenantId}_`;
    const rotatedFiles = fs
      .readdirSync(STORAGE_DIR)
      .filter((n) => n.startsWith(prefix) && n.endsWith(".jsonl") && n !== path.basename(p))
      .sort()
      .reverse();
    for (const n of rotatedFiles.slice(maxFiles)) {
      try {
        fs.unlinkSync(path.resolve(STORAGE_DIR, n));
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore rotation failures; do not break request handling
  }
}

function appendServerAudit(tenantId, event, req, payload = {}) {
  if (!tenantId) return;
  if (!isSafeTenantId(tenantId)) return;
  rotateServerAuditIfNeeded(tenantId);
  const actor = req.session?.user?.username || (config.authEnabled ? "unknown" : "anonymous");
  const prev = getServerAuditLast(tenantId);
  const entry = {
    ts: new Date().toISOString(),
    event,
    actor,
    tenant_id: tenantId,
    trace_id: req.headers["x-trace-id"] ? String(req.headers["x-trace-id"]) : null,
    path: req.path,
    payload: payload || {}
  };
  const chain_hash = sha256Hex(JSON.stringify({ prev, entry }));
  const line = JSON.stringify({ ...entry, chain_prev: prev, chain_hash });
  fs.appendFileSync(serverAuditPath(tenantId), `${line}\n`, "utf8");
  serverAuditLast.set(tenantId, chain_hash);
  writeServerAuditMeta(tenantId, { last_hash: chain_hash, updated_at: new Date().toISOString() });
}

function tailJsonl(filePath, limit) {
  try {
    if (!fs.existsSync(filePath)) return [];

    // Read from the end in chunks until we have enough lines (or reach a cap).
    const maxBytes = 2 * 1024 * 1024; // cap tail reads to avoid huge memory use
    const chunkSize = 64 * 1024;
    const fd = fs.openSync(filePath, "r");
    try {
      const st = fs.fstatSync(fd);
      const size = st.size;
      if (size <= 0) return [];

      let pos = size;
      let readTotal = 0;
      let text = "";

      while (pos > 0 && readTotal < maxBytes) {
        const toRead = Math.min(chunkSize, pos);
        pos -= toRead;
        const buf = Buffer.alloc(toRead);
        fs.readSync(fd, buf, 0, toRead, pos);
        text = buf.toString("utf8") + text;
        readTotal += toRead;

        const lines = text.split("\n").filter((l) => l.trim().length > 0);
        if (lines.length >= limit + 1) break;
      }

      const lines = text.split("\n").map((x) => x.trim()).filter(Boolean);
      const tail = lines.slice(Math.max(0, lines.length - limit));
      return tail.map((l) => JSON.parse(l));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

const ImportWrapperSchema = z.object({
  version: z.string().optional(),
  integrity_sha256: z.string().nullable().optional(),
  pack: z.any()
});

const ReqbankVersionSchema = z
  .object({
    id: z.string().min(1).max(64),
    published_at: z.string().optional(),
    source: z.string().optional()
  })
  .passthrough();

const ReqbankCheckpointSchema = z
  .object({
    checkpoint_id: z.string().min(1).max(64),
    frameworks: z.array(z.string().min(1).max(64)).min(1).max(64),
    title: z.string().min(1).max(240),
    severity: z.enum(["high", "medium", "low"]).default("medium"),
    evidence_types: z.array(z.string().min(1).max(64)).default([]),
    version_introduced: z.string().min(1).max(64),
    checks: z.array(z.string()).default([])
  })
  .passthrough();

const RequirementBankSchema = z
  .object({
    meta: z
      .object({
        bank_id: z.string().min(1).max(64),
        versions: z.array(ReqbankVersionSchema).default([])
      })
      .passthrough(),
    checkpoints: z.array(ReqbankCheckpointSchema).default([])
  })
  .passthrough();

const DocgenStateSchema = z
  .object({
    doc_types: z.array(z.any()).default([]),
    product_meta: z.record(z.any()).default({}),
    field_values: z.record(z.any()).default({}),
    section_values: z.record(z.any()).default({}),
    doc_instances: z.array(z.any()).default([]),
    prefs: z.record(z.any()).default({})
  })
  .passthrough();

const EvaluationStateSchema = z
  .object({
    golden_sets: z.array(z.any()).default([]),
    prefs: z
      .object({
        selected_set_id: z.string().optional(),
        selected_case_id: z.string().optional()
      })
      .default({}),
    last_report: z.any().nullable().default(null)
  })
  .passthrough();

const DocgenFieldSchema = z
  .object({
    label: z.string().optional(),
    key: z.string().optional(),
    value: z.string().optional(),
    required: z.boolean().optional(),
    source: z.string().optional(),
    sources: z.array(z.any()).optional(),
    sources_text: z.string().optional()
  })
  .passthrough();

const DocgenSectionSchema = z
  .object({
    title: z.string().optional(),
    content: z.string().optional(),
    required: z.boolean().optional(),
    sources: z.array(z.any()).optional(),
    sources_text: z.string().optional()
  })
  .passthrough();

const DocgenRenderSchema = z
  .object({
    format: z.enum(["docx", "pdf"]),
    doc_title: z.string().min(1).max(200),
    doc_type: z
      .object({
        id: z.string().optional(),
        name: z.string().optional()
      })
      .optional(),
    version: z.string().optional(),
    generated_at: z.string().optional(),
    product: z.record(z.any()).optional(),
    meta: z.record(z.any()).optional(),
    fields: z.array(DocgenFieldSchema).default([]),
    sections: z.array(DocgenSectionSchema).default([])
  })
  .passthrough();

const DocgenGenerateSchema = z
  .object({
    doc_title: z.string().optional(),
    doc_type: z
      .object({
        id: z.string().optional(),
        name: z.string().optional()
      })
      .optional(),
    product: z.record(z.any()).optional(),
    fields: z.array(DocgenFieldSchema).default([]),
    sections: z.array(DocgenSectionSchema).default([]),
    reference_text: z.string().optional(),
    overwrite: z.boolean().optional()
  })
  .passthrough();

const TenantStateSchema = z.object({
  req_gov: z.record(z.any()).default({}),
  req_mode: z.string().default("approved"),
  action_items: z.array(z.any()).default([]),
  review_history: z.array(z.any()).default([]),
  run_diff: z.any().nullable().default(null),
  req_diff: z.any().nullable().default(null),
  scan_findings: z.array(z.any()).default([]),
  audit: z.array(z.any()).default([]),
  audit_chain_last: z.string().default("GENESIS"),
  evidence_overrides: z.record(z.any()).default({}),
  templates: z.array(z.any()).default([]),
  template_prefs: z
    .object({
      selected_template_id: z.string().optional()
    })
    .default({}),
  ui_prefs: z
    .object({
      selected_framework_id: z.string().optional(),
      selected_package_id: z.string().optional(),
      strict_mode: z.enum(["strict", "assistive"]).optional(),
      export_content_mode: z.enum(["redacted", "metadata", "full"]).optional(),
      sign_profile: z
        .object({
          name: z.string().optional(),
          dept: z.string().optional(),
          title: z.string().optional(),
          org: z.string().optional(),
          signer_id: z.string().optional(),
          sign_method: z.string().optional()
        })
        .optional(),
      sign_template: z
        .object({
          name: z.string().optional(),
          default_sign_method: z.string().optional(),
          sign_token_label: z.string().optional(),
          require_signer_id: z.boolean().optional(),
          require_sign_method: z.boolean().optional(),
          require_sign_token: z.boolean().optional(),
          require_dept: z.boolean().optional(),
          require_title: z.boolean().optional(),
          require_org: z.boolean().optional()
        })
        .optional()
    })
    .default({}),
  docgen: DocgenStateSchema.default({}),
  evaluation: EvaluationStateSchema.default({})
});

function deepCloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function sanitizeTenantStateForStorage(stateObj) {
  // Product safety: never store locally-imported evidence excerpts on the server by default.
  const out = deepCloneJson(stateObj || {});
  let redacted_local_doc_excerpts = 0;

  const eo = out && typeof out === "object" ? out.evidence_overrides : null;
  if (eo && typeof eo === "object") {
    for (const ov of Object.values(eo)) {
      if (!ov || typeof ov !== "object") continue;
      if (!Array.isArray(ov.local_docs)) continue;
      ov.local_docs = ov.local_docs.map((d) => {
        if (!d || typeof d !== "object") return d;
        if (typeof d.excerpt === "string" && d.excerpt.length > 0) redacted_local_doc_excerpts++;
        const { excerpt, ...rest } = d;
        return { ...rest, excerpt: "", excerpt_redacted: true, content_location: "client" };
      });
    }
  }

  return { state: out, redacted_local_doc_excerpts };
}

function clampText(value, maxLen) {
  const s = String(value || "");
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen);
}

function normalizeDocgenPayload(raw) {
  const title = clampText(raw.doc_title || "Document", 200);
  const version = clampText(raw.version || "DRAFT", 60);
  const docType = raw.doc_type || {};
  const product = {};
  const productRaw = raw.product && typeof raw.product === "object" ? raw.product : {};
  for (const [k, v] of Object.entries(productRaw)) {
    if (!k) continue;
    product[clampText(k, 64)] = clampText(v, 500);
  }
  const normalizeSources = (list) => {
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const s of list) {
      const id = clampText(s?.doc_id || s || "", 64);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ doc_id: id });
      if (out.length >= 20) break;
    }
    return out;
  };
  const fields = (raw.fields || []).slice(0, 200).map((f) => {
    const sources = normalizeSources(f.sources);
    const sourcesText = clampText(f.sources_text || sources.map((x) => x.doc_id).join("、"), 200);
    return {
      label: clampText(f.label || f.key || "字段", 120),
      value: clampText(f.value || "", 2000),
      required: !!f.required,
      source: clampText(f.source || "", 120),
      sources,
      sources_text: sourcesText
    };
  });
  const sections = (raw.sections || []).slice(0, 80).map((s) => {
    const sources = normalizeSources(s.sources);
    const sourcesText = clampText(s.sources_text || sources.map((x) => x.doc_id).join("、"), 200);
    return {
      title: clampText(s.title || "章节", 120),
      content: clampText(s.content || "", 6000),
      required: !!s.required,
      sources,
      sources_text: sourcesText
    };
  });
  const metaRaw = raw.meta && typeof raw.meta === "object" ? raw.meta : {};
  const meta = {
    system_version: clampText(metaRaw.system_version || "", 60),
    llm_mode: clampText(metaRaw.llm_mode || "", 40),
    llm_model: clampText(metaRaw.llm_model || "", 120),
    generated_at: clampText(metaRaw.generated_at || raw.generated_at || new Date().toISOString(), 64),
    doc_type_id: clampText(metaRaw.doc_type_id || "", 64),
    template_id: clampText(metaRaw.template_id || "", 64),
    reqbank_versions: metaRaw.reqbank_versions || {},
    evidence_coverage: metaRaw.evidence_coverage || null
  };
  return {
    format: raw.format,
    doc_title: title,
    doc_type: { id: clampText(docType.id || "", 64), name: clampText(docType.name || "", 120) },
    version,
    generated_at: clampText(raw.generated_at || new Date().toISOString(), 64),
    product,
    fields,
    sections,
    meta
  };
}

function normalizeTagKey(label) {
  return String(label || "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[{}]/g, "")
    .replace(/[^\w\u4e00-\u9fa5]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function buildDocgenTemplateContext(payload) {
  const product = payload.product || {};
  const meta = payload.meta || {};
  const productEntries = Object.entries(product).map(([key, value]) => ({ key, value }));
  const fields = (payload.fields || []).map((f, idx) => ({
    index: idx + 1,
    label: f.label || f.key || "",
    key: f.key || "",
    value: f.value || "",
    required: !!f.required,
    sources: Array.isArray(f.sources) ? f.sources : [],
    sources_text: f.sources_text || ""
  }));
  const sections = (payload.sections || []).map((s, idx) => ({
    index: idx + 1,
    title: s.title || "",
    content: s.content || "",
    required: !!s.required,
    sources: Array.isArray(s.sources) ? s.sources : [],
    sources_text: s.sources_text || ""
  }));
  const fieldMap = {};
  for (const f of fields) {
    const k = normalizeTagKey(f.label || f.key);
    if (k && !(k in fieldMap)) fieldMap[k] = f.value || "";
  }
  const sectionMap = {};
  for (const s of sections) {
    const k = normalizeTagKey(s.title);
    if (k && !(k in sectionMap)) sectionMap[k] = s.content || "";
  }
  const productMap = {};
  for (const [k, v] of Object.entries(product)) {
    const nk = normalizeTagKey(k);
    if (nk && !(nk in productMap)) productMap[nk] = v;
  }
  return {
    doc_title: payload.doc_title,
    version: payload.version,
    generated_at: payload.generated_at,
    doc_type_id: payload.doc_type?.id || "",
    doc_type_name: payload.doc_type?.name || "",
    meta,
    product,
    product_entries: productEntries,
    product_map: productMap,
    fields,
    field_map: fieldMap,
    sections,
    section_map: sectionMap
  };
}

async function renderDocxBuffer(payload) {
  const children = [];
  children.push(new Paragraph({ text: payload.doc_title, heading: HeadingLevel.TITLE }));
  children.push(new Paragraph({ text: `版本：${payload.version || ""}` }));
  children.push(new Paragraph({ text: `生成时间：${payload.generated_at || ""}` }));
  if (payload.doc_type?.name || payload.doc_type?.id) {
    children.push(new Paragraph({ text: `文档类型：${payload.doc_type.name || payload.doc_type.id}` }));
  }
  const meta = payload.meta || {};
  children.push(new Paragraph({ text: "生成元数据", heading: HeadingLevel.HEADING_1 }));
  if (meta.system_version) children.push(new Paragraph({ text: `系统版本：${meta.system_version}` }));
  if (meta.llm_mode) children.push(new Paragraph({ text: `模型模式：${meta.llm_mode}` }));
  if (meta.llm_model) children.push(new Paragraph({ text: `模型名称：${meta.llm_model}` }));
  if (meta.reqbank_versions) children.push(new Paragraph({ text: `法规库版本：${JSON.stringify(meta.reqbank_versions)}` }));
  if (meta.evidence_coverage) children.push(new Paragraph({ text: `证据覆盖：${JSON.stringify(meta.evidence_coverage)}` }));

  children.push(new Paragraph({ text: "产品信息", heading: HeadingLevel.HEADING_1 }));
  for (const [k, v] of Object.entries(payload.product || {})) {
    if (!v) continue;
    children.push(new Paragraph({ text: `${k}：${v}` }));
  }

  children.push(new Paragraph({ text: "关键信息（字段字典）", heading: HeadingLevel.HEADING_1 }));
  for (const f of payload.fields || []) {
    children.push(new Paragraph({ text: `${f.label}：${f.value || ""}` }));
    const src =
      f.sources_text ||
      (Array.isArray(f.sources) && f.sources.length > 0 ? f.sources.map((s) => s.doc_id).join("、") : f.source || "");
    if (src) children.push(new Paragraph({ text: `证据：${src}` }));
  }

  children.push(new Paragraph({ text: "正文", heading: HeadingLevel.HEADING_1 }));
  let idx = 1;
  for (const s of payload.sections || []) {
    children.push(new Paragraph({ text: `${idx++}. ${s.title}`, heading: HeadingLevel.HEADING_2 }));
    children.push(new Paragraph({ text: s.content || "" }));
    const src = s.sources_text || (Array.isArray(s.sources) && s.sources.length > 0 ? s.sources.map((x) => x.doc_id).join("、") : "");
    if (src) children.push(new Paragraph({ text: `证据：${src}` }));
  }
  children.push(new Paragraph({ text: "免责声明", heading: HeadingLevel.HEADING_1 }));
  children.push(new Paragraph({ text: "本工具输出为草稿，不构成法规/审核结论；需由责任部门复核并按照受控流程签发。" }));

  const doc = new Document({
    sections: [
      {
        properties: {},
        children
      }
    ]
  });

  return await Packer.toBuffer(doc);
}

function validateDocxTemplateBuffer(templateBuffer) {
  const zip = new PizZip(templateBuffer);
  const doc = new Docxtemplater(zip, {
    paragraphLoop: true,
    linebreaks: true,
    nullGetter: () => "",
    delimiters: { start: "{{", end: "}}" }
  });
  const dummy = normalizeDocgenPayload({
    format: "docx",
    doc_title: "DocGen Template Validation",
    version: "DRAFT",
    generated_at: new Date().toISOString(),
    product: {},
    fields: [],
    sections: []
  });
  doc.render(buildDocgenTemplateContext(dummy));
  const tags = doc.getTags ? doc.getTags() : {};
  const tagList = Object.keys(tags || {});
  return { tag_count: tagList.length, tags: tagList.slice(0, 40) };
}

async function renderDocxTemplateBuffer(templateBuffer, payload) {
  const zip = new PizZip(templateBuffer);
  const doc = new Docxtemplater(zip, {
    paragraphLoop: true,
    linebreaks: true,
    nullGetter: () => "",
    delimiters: { start: "{{", end: "}}" }
  });
  doc.render(buildDocgenTemplateContext(payload));
  return doc.getZip().generate({ type: "nodebuffer" });
}

function renderPdfBuffer(payload) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 50 });
      const chunks = [];
      doc.on("data", (c) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));

      doc.fontSize(18).text(payload.doc_title, { align: "center" });
      doc.moveDown();
      doc.fontSize(11).text(`版本：${payload.version || ""}`);
      doc.text(`生成时间：${payload.generated_at || ""}`);
      if (payload.doc_type?.name || payload.doc_type?.id) doc.text(`文档类型：${payload.doc_type.name || payload.doc_type.id}`);
      doc.moveDown();
      const meta = payload.meta || {};
      doc.fontSize(13).text("生成元数据");
      doc.fontSize(11);
      if (meta.system_version) doc.text(`系统版本：${meta.system_version}`);
      if (meta.llm_mode) doc.text(`模型模式：${meta.llm_mode}`);
      if (meta.llm_model) doc.text(`模型名称：${meta.llm_model}`);
      if (meta.reqbank_versions) doc.text(`法规库版本：${JSON.stringify(meta.reqbank_versions)}`);
      if (meta.evidence_coverage) doc.text(`证据覆盖：${JSON.stringify(meta.evidence_coverage)}`);
      doc.moveDown();

      doc.fontSize(13).text("产品信息");
      doc.fontSize(11);
      for (const [k, v] of Object.entries(payload.product || {})) {
        if (!v) continue;
        doc.text(`${k}：${v}`);
      }
      doc.moveDown();

      doc.fontSize(13).text("关键信息（字段字典）");
      doc.fontSize(11);
      for (const f of payload.fields || []) {
        doc.text(`${f.label}：${f.value || ""}`);
        const src =
          f.sources_text ||
          (Array.isArray(f.sources) && f.sources.length > 0 ? f.sources.map((s) => s.doc_id).join("、") : f.source || "");
        if (src) doc.text(`证据：${src}`);
      }
      doc.moveDown();

      doc.fontSize(13).text("正文");
      doc.fontSize(11);
      let idx = 1;
      for (const s of payload.sections || []) {
        doc.moveDown(0.5);
        doc.fontSize(12).text(`${idx++}. ${s.title}`);
        doc.fontSize(11).text(s.content || "");
        const src = s.sources_text || (Array.isArray(s.sources) && s.sources.length > 0 ? s.sources.map((x) => x.doc_id).join("、") : "");
        if (src) doc.text(`证据：${src}`);
      }

      doc.moveDown();
      doc.fontSize(13).text("免责声明");
      doc.fontSize(11).text("本工具输出为草稿，不构成法规/审核结论；需由责任部门复核并按照受控流程签发。");

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function sanitizeFilenameBase(base, asciiOnly) {
  let name = String(base || "docgen").trim();
  name = name.replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, "_");
  if (asciiOnly) name = name.replace(/[^A-Za-z0-9._-]+/g, "_");
  else name = name.replace(/[^\w\u4e00-\u9fa5-]+/g, "_");
  name = name.replace(/^_+|_+$/g, "");
  if (!name) name = "docgen";
  return name.slice(0, 60);
}

function buildContentDisposition(base, ext) {
  const stamp = Date.now();
  const asciiName = `${sanitizeFilenameBase(base, true)}_${stamp}.${ext}`;
  const utf8Name = `${sanitizeFilenameBase(base, false)}_${stamp}.${ext}`;
  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(utf8Name)}`;
}

function normalizeLooseKey(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "")
    .replace(/[，。、“”"':：;；\(\)（）\[\]【】《》<>]/g, "");
}

function looseIncludes(haystack, needle) {
  const a = normalizeLooseKey(haystack);
  const b = normalizeLooseKey(needle);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function splitTextByHeadings(text) {
  const lines = String(text || "").split(/\r?\n/);
  const sections = [];
  let current = { title: null, content: [] };
  const pushCurrent = () => {
    if (current.title || current.content.length > 0) {
      sections.push({ title: current.title || "未命名", content: current.content.join("\n").trim() });
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    let m = line.match(/^#{1,6}\s+(.+)$/);
    if (m) {
      pushCurrent();
      current = { title: m[1].trim(), content: [] };
      continue;
    }
    m = line.match(/^\s*(\d+(?:\.\d+)*)[、\.\)]\s*(.+)$/);
    if (m) {
      pushCurrent();
      current = { title: m[2].trim(), content: [] };
      continue;
    }
    m = line.match(/^\s*([一二三四五六七八九十]+)、\s*(.+)$/);
    if (m) {
      pushCurrent();
      current = { title: m[2].trim(), content: [] };
      continue;
    }
    m = line.match(/^\s*（([一二三四五六七八九十]+)）\s*(.+)$/);
    if (m) {
      pushCurrent();
      current = { title: m[2].trim(), content: [] };
      continue;
    }
    current.content.push(raw);
  }
  pushCurrent();
  return sections.filter((s) => s.content && s.content.length > 0);
}

function extractFieldValueFromText(text, label) {
  const lines = String(text || "").split(/\r?\n/);
  const key = String(label || "").trim();
  if (!key) return "";
  const patterns = [
    new RegExp(`${key}\\s*[:：]\\s*(.+)$`),
    new RegExp(`${key}\\s*[=：:]\\s*(.+)$`)
  ];
  for (const line of lines) {
    for (const p of patterns) {
      const m = line.match(p);
      if (m) return m[1].trim();
    }
  }
  return "";
}

function findOldProductName(referenceText) {
  const candidates = ["产品名称", "品名"];
  for (const c of candidates) {
    const v = extractFieldValueFromText(referenceText, c);
    if (v) return v;
  }
  return "";
}

function substituteProduct(text, oldName, newName) {
  if (!text) return text;
  if (oldName && newName && oldName !== newName) {
    return text.split(oldName).join(newName);
  }
  return text;
}

function generateDocgenMock(input) {
  const referenceText = String(input.reference_text || "");
  const sectionsByHeading = splitTextByHeadings(referenceText);
  const sectionMap = new Map(sectionsByHeading.map((s) => [s.title, s.content]));
  const product = input.product || {};
  const productName = product.product_name || "";
  const oldName = findOldProductName(referenceText);

  const labelMap = [
    { key: "product_name", labels: ["产品名称", "品名"] },
    { key: "model", labels: ["型号", "规格", "型号/规格"] },
    { key: "classification", labels: ["分类", "管理类别"] },
    { key: "intended_use", labels: ["预期用途", "适用范围", "适应症"] },
    { key: "manufacturer", labels: ["生产商", "注册人", "企业名称"] },
    { key: "device_family", labels: ["产品族", "系列"] },
    { key: "risk_class", labels: ["风险等级", "风险类别"] },
    { key: "regulatory_path", labels: ["法规路径", "注册路径"] }
  ];
  const findProductKeyFromLabel = (label) => {
    const l = String(label || "");
    for (const item of labelMap) {
      if (item.labels.some((k) => l.includes(k))) return item.key;
    }
    return null;
  };

  const sections = (input.sections || []).map((s) => {
    let content = "";
    for (const [title, body] of sectionMap.entries()) {
      if (looseIncludes(title, s.title)) {
        content = body;
        break;
      }
    }
    if (!content) {
      content = `本章节围绕“${s.title}”展开，结合${productName || "产品"}的关键特性与质量控制要点，形成可执行的要求与记录。`;
    }
    content = substituteProduct(content, oldName, productName);
    return { title: s.title, content };
  });

  const fields = (input.fields || []).map((f) => {
    const existing = String(f.value || "").trim();
    if (existing) return f;
    let value = "";
    const mappedKey = findProductKeyFromLabel(f.label || "");
    if (mappedKey && product[mappedKey]) value = String(product[mappedKey]);
    if (!value && f.key && product[f.key]) value = String(product[f.key]);
    if (!value && f.label) value = extractFieldValueFromText(referenceText, f.label);
    return { ...f, value };
  });

  return { sections, fields, mode: "mock" };
}

async function parseDocFileToText(file) {
  if (!file) throw new Error("missing_file");
  const name = String(file.originalname || "");
  const ext = path.extname(name).toLowerCase();
  if (ext === ".txt" || ext === ".md" || ext === ".json") {
    return { text: file.buffer.toString("utf8"), ext };
  }
  if (ext === ".docx") {
    const res = await mammoth.extractRawText({ buffer: file.buffer });
    return { text: res?.value || "", ext };
  }
  if (ext === ".pdf") {
    const res = await pdfParse(file.buffer);
    return { text: res?.text || "", ext };
  }
  throw new Error("unsupported_format");
}

async function generateDocgenWithHttp(input, cfg) {
  if (!cfg?.endpoint) throw new Error("llm_endpoint_missing");
  const payload = {
    model: cfg.model || "local-model",
    messages: [
      {
        role: "system",
        content:
          "You are a regulatory QA assistant. Return ONLY valid JSON with keys: sections (array of {title, content}) and fields (array of {label, value})."
      },
      {
        role: "user",
        content: JSON.stringify(
          {
            doc_title: input.doc_title || "",
            doc_type: input.doc_type || {},
            product: input.product || {},
            fields: (input.fields || []).map((f) => ({ label: f.label, key: f.key, value: f.value || "" })),
            sections: (input.sections || []).map((s) => ({ title: s.title, content: s.content || "" })),
            reference_text: input.reference_text || ""
          },
          null,
          2
        )
      }
    ],
    temperature: 0.2,
    max_tokens: 1200
  };

  const headers = { "content-type": "application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), cfg.timeoutMs || 30000);
  try {
    const res = await fetch(cfg.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (!res.ok) throw new Error(`llm_http_${res.status}`);
    const json = await res.json();
    const text = json?.choices?.[0]?.message?.content || json?.choices?.[0]?.text || "";
    const parsed = JSON.parse(text);
    return { sections: parsed.sections || [], fields: parsed.fields || [], mode: "http" };
  } finally {
    clearTimeout(timeout);
  }
}

function sanitizeRequirementBank(bankObj) {
  const parsed = RequirementBankSchema.safeParse(bankObj || {});
  if (!parsed.success) return { ok: false, error: "bad_reqbank" };

  const raw = parsed.data;
  const meta = raw.meta || {};
  const bank_id = String(meta.bank_id || "").trim() || "reqbank";
  const versions = Array.isArray(meta.versions) ? meta.versions : [];

  const safeVersions = versions
    .map((v) => ({
      id: String(v?.id || "").trim().slice(0, 64),
      published_at: v?.published_at ? String(v.published_at).trim().slice(0, 32) : undefined,
      source: v?.source ? String(v.source).trim().slice(0, 64) : undefined
    }))
    .filter((v) => v.id.length > 0);

  const checkpoints = Array.isArray(raw.checkpoints) ? raw.checkpoints : [];
  const safeCheckpoints = checkpoints
    .map((c) => {
      const checkpoint_id = String(c?.checkpoint_id || "").trim().slice(0, 64);
      const title = String(c?.title || "").trim().slice(0, 240);
      const version_introduced = String(c?.version_introduced || "").trim().slice(0, 64);
      const severity = c?.severity === "high" || c?.severity === "medium" || c?.severity === "low" ? c.severity : "medium";
      const frameworks = Array.isArray(c?.frameworks)
        ? Array.from(new Set(c.frameworks.map((x) => String(x || "").trim().slice(0, 64)).filter(Boolean))).slice(0, 64)
        : [];
      const evidence_types = Array.isArray(c?.evidence_types)
        ? Array.from(new Set(c.evidence_types.map((x) => String(x || "").trim().slice(0, 64)).filter(Boolean))).slice(0, 64)
        : [];
      const checks = Array.isArray(c?.checks)
        ? c.checks
            .map((x) => String(x || "").trim().slice(0, 400))
            .filter((x) => x.length > 0)
            .slice(0, 32)
        : [];

      if (!checkpoint_id || !title || frameworks.length === 0 || !version_introduced) return null;
      return { checkpoint_id, frameworks, title, severity, evidence_types, version_introduced, checks };
    })
    .filter(Boolean);

  if (safeCheckpoints.length === 0) return { ok: false, error: "no_checkpoints" };
  if (safeCheckpoints.length > 5000) return { ok: false, error: "too_many_checkpoints" };

  const safe = { meta: { bank_id, versions: safeVersions }, checkpoints: safeCheckpoints };
  const bytes = Buffer.byteLength(JSON.stringify(safe), "utf8");
  if (bytes > MAX_REQBANK_BYTES) return { ok: false, error: "reqbank_too_large", bytes };
  return { ok: true, reqbank: safe, bytes };
}

function loadRequirementBank() {
  const custom = readJson(REQBANK_CUSTOM_PATH, null);
  if (custom) {
    const check = sanitizeRequirementBank(custom);
    if (check.ok) return { reqbank: check.reqbank, source: "custom" };
  }
  const def = readJson(REQBANK_DEFAULT_PATH, null);
  const check = sanitizeRequirementBank(def);
  if (check.ok) return { reqbank: check.reqbank, source: "default" };
  return { reqbank: { meta: { bank_id: "reqbank", versions: [] }, checkpoints: [] }, source: "missing" };
}

function checkWritable(dirPath) {
  try {
    ensureDir(dirPath);
    const probe = path.resolve(dirPath, `.__probe_${Date.now()}_${Math.random().toString(16).slice(2)}.tmp`);
    fs.writeFileSync(probe, "probe", "utf8");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function buildServerSnapshot(trigger = "manual") {
  const tenants = loadTenants();
  const tenantPacks = [];
  for (const t of tenants) {
    const tid = t.tenant_id;
    const raw = readJson(tenantStatePath(tid), null);
    const stateObj = TenantStateSchema.parse(raw || {});
    const safe = sanitizeTenantStateForStorage(stateObj);
    const mapping = readJson(tenantMappingPath(tid), null);
    tenantPacks.push({ tenant_id: tid, state: safe.state, mapping });
  }
  const reqbankInfo = loadRequirementBank();
  return {
    exported_at: new Date().toISOString(),
    trigger,
    server: { version: serverPackage.version || "0.0.0", product: config.productName },
    reqbank: {
      source: reqbankInfo.source,
      bank_id: reqbankInfo.reqbank?.meta?.bank_id || null,
      versions: reqbankInfo.reqbank?.meta?.versions || []
    },
    tenants: tenantPacks
  };
}

function listBackups() {
  try {
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((n) => n.startsWith("server_backup_") && n.endsWith(".json"))
      .sort()
      .reverse();
    return files;
  } catch {
    return [];
  }
}

function buildDeliveryManifest() {
  const root = ROOT_DIR;
  const demoRoot = path.resolve(root, "demo_iso");
  const serverRoot = path.resolve(demoRoot, "server");
  const assetsRoot = path.resolve(demoRoot, "assets");
  const docRoot = path.resolve(root, "doc");

  const candidates = [
    { id: "demo_readme", label: "demo_iso/README.md", path: path.resolve(demoRoot, "README.md") },
    { id: "demo_runbook", label: "demo_iso/RUNBOOK.md", path: path.resolve(demoRoot, "RUNBOOK.md") },
    { id: "demo_delivery_checklist", label: "demo_iso/DELIVERY_CHECKLIST.md", path: path.resolve(demoRoot, "DELIVERY_CHECKLIST.md") },
    { id: "server_readme", label: "demo_iso/server/README.md", path: path.resolve(serverRoot, "README.md") },
    { id: "server_config_example", label: "demo_iso/server/config.example.json", path: path.resolve(serverRoot, "config.example.json") },
    { id: "server_package", label: "demo_iso/server/package.json", path: path.resolve(serverRoot, "package.json") },
    { id: "docx_template_readme", label: "demo_iso/assets/docx-templates/README.md", path: path.resolve(assetsRoot, "docx-templates", "README.md") },
    { id: "requirement_bank", label: "demo_iso/data/requirement_bank.json", path: path.resolve(demoRoot, "data", "requirement_bank.json") },
    { id: "tenants_data", label: "demo_iso/data/tenants.json", path: path.resolve(demoRoot, "data", "tenants.json") },
    { id: "schemas_bundle", label: "doc/product/schemas", path: path.resolve(docRoot, "product", "schemas"), kind: "dir" }
  ];

  const files = [];
  const warnings = [];
  for (const item of candidates) {
    try {
      if (item.kind === "dir") {
        if (!fs.existsSync(item.path) || !fs.statSync(item.path).isDirectory()) {
          warnings.push(`${item.label} missing`);
          continue;
        }
        const entries = fs.readdirSync(item.path).filter((n) => n.endsWith(".json"));
        for (const name of entries) {
          const full = path.resolve(item.path, name);
          const stat = fs.statSync(full);
          if (!stat.isFile()) continue;
          files.push({
            id: `${item.id}_${name.replace(/\\W+/g, "_")}`,
            label: `${item.label}/${name}`,
            bytes: stat.size,
            sha256: fileSha256(full)
          });
        }
        continue;
      }

      if (!fs.existsSync(item.path)) {
        warnings.push(`${item.label} missing`);
        continue;
      }
      const stat = fs.statSync(item.path);
      if (!stat.isFile()) continue;
      files.push({
        id: item.id,
        label: item.label,
        bytes: stat.size,
        sha256: fileSha256(item.path)
      });
    } catch (err) {
      warnings.push(`${item.label} failed: ${String(err?.message || err)}`);
    }
  }

  return {
    exported_at: new Date().toISOString(),
    product: config.productName,
    server_version: serverPackage.version || "0.0.0",
    files,
    warnings
  };
}

function pruneBackups(maxFiles) {
  const cap = Number.isFinite(maxFiles) ? maxFiles : 0;
  if (!cap || cap < 1) return;
  const files = listBackups();
  for (const f of files.slice(cap)) {
    try {
      fs.unlinkSync(path.resolve(BACKUP_DIR, f));
    } catch {
      // ignore
    }
  }
}

function runBackupOnce(trigger = "manual") {
  const snap = buildServerSnapshot(trigger);
  const ts = new Date().toISOString().replaceAll(":", "").replaceAll("-", "").replaceAll(".", "");
  const file = path.resolve(BACKUP_DIR, `server_backup_${ts}.json`);
  writeJsonAtomic(file, snap);
  pruneBackups(config.autoBackupMaxFiles);
  return { file, snapshot: snap };
}

const app = express();

// Trust only the first proxy hop to avoid permissive trust-proxy validation errors.
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((req, res, next) => {
  const start = Date.now();
  res.on("finish", () => {
    if (!req.path || !req.path.startsWith("/api/")) return;
    recordMetric(req, res.statusCode || 0, Date.now() - start);
  });
  next();
});
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "same-origin" },
    // The UI uses a few inline `style=""` attributes; allow inline styles while keeping scripts locked to self.
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        "script-src": ["'self'"],
        "style-src": ["'self'", "'unsafe-inline'"],
        "img-src": ["'self'", "data:"],
        "connect-src": ["'self'"]
      }
    }
  })
);
app.use(morgan("combined"));
app.use(rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: true, legacyHeaders: false }));
const loginLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false });
app.use(express.json({ limit: "5mb" }));
app.use(cookieParser());
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }
});

app.use((req, res, next) => {
  const origin = req.headers.origin ? String(req.headers.origin) : "";
  if (origin && Array.isArray(config.allowOrigins) && config.allowOrigins.includes(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-credentials", "true");
    res.setHeader("access-control-allow-headers", "content-type, x-trace-id");
    res.setHeader("access-control-allow-methods", "GET, POST, PUT, OPTIONS");
    if (req.method === "OPTIONS") return res.status(204).end();
  }
  next();
});

function parseOriginOrReferer(req) {
  const o = req.headers.origin ? String(req.headers.origin) : "";
  if (o) return o;
  const r = req.headers.referer ? String(req.headers.referer) : "";
  if (!r) return "";
  try {
    return new URL(r).origin;
  } catch {
    return "";
  }
}

function requireSameOrigin(req, res, next) {
  if (!config.authEnabled) return next();
  if (req.method !== "POST" && req.method !== "PUT" && req.method !== "DELETE") return next();
  const origin = parseOriginOrReferer(req);
  if (!origin) return next(); // non-browser clients
  const proto = req.protocol || "http";
  const host = req.get("host") || "";
  const base = host ? `${proto}://${host}` : "";
  const allow = Array.isArray(config.allowOrigins) ? config.allowOrigins : [];
  if (origin === base || allow.includes(origin)) return next();
  return res.status(403).json({ ok: false, error: "csrf_blocked" });
}

const FileStore = FileStoreFactory(session);
app.use(
  session({
    store: new FileStore({ path: SESSIONS_DIR }),
    name: "demo_iso_sid",
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      maxAge: 1000 * 60 * 60 * 12
    }
  })
);

function parseCsvList(value, fallback = []) {
  const raw = String(value || "").trim();
  if (!raw) return fallback;
  return raw
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function autoLoginIfEnabled(req, res, next) {
  if (!config.authEnabled) return next();
  if (!config.autoLoginEnabled) return next();
  if (req.session?.user) return next();
  const users = loadUsers();
  let user = users.find((u) => u.username === config.autoLoginUser);
  if (user && user.disabled) return next();
  if (!user) {
    user = {
      username: config.autoLoginUser || "admin",
      display_name: config.autoLoginUser || "AutoLogin",
      roles: parseCsvList(config.autoLoginRoles, ["ra_manager"]),
      allowed_tenants: parseCsvList(config.autoLoginTenants, ["*"]),
      disabled: false
    };
  }
  const safe = safeUser(user);
  if (!Array.isArray(safe.roles) || safe.roles.length === 0) safe.roles = ["ra_manager"];
  if (!Array.isArray(safe.allowed_tenants) || safe.allowed_tenants.length === 0) safe.allowed_tenants = ["*"];
  req.session.user = safe;
  if (!req.session.auto_login_at) {
    req.session.auto_login_at = new Date().toISOString();
    appendServerAudit("global", "auto_login", req, { username: safe.username });
  }
  return next();
}

app.use(autoLoginIfEnabled);

// Do not expose server source from static hosting.
app.use("/server", (req, res) => res.status(404).end());

app.get("/api/health", (req, res) => res.json({ ok: true }));

app.get("/api/health/detail", requireAuth, (req, res) => {
  const users = loadUsers();
  const tenants = loadTenants();
  const reqbankInfo = loadRequirementBank();
  const backups = listBackups();
  const sessionSecretDefault = config.sessionSecret === "CHANGE_ME_DEMO_ISO";
  res.json({
    ok: true,
    server: {
      version: serverPackage.version || "0.0.0",
      product_name: config.productName,
      auth_enabled: config.authEnabled
    },
    storage: {
      storage_writable: checkWritable(STORAGE_DIR),
      sessions_writable: checkWritable(SESSIONS_DIR),
      storage_dir: STORAGE_DIR,
      sessions_dir: SESSIONS_DIR,
      backup_writable: checkWritable(BACKUP_DIR),
      backup_dir: BACKUP_DIR
    },
    security: {
      session_secret_default: sessionSecretDefault
    },
    audit: {
      max_bytes: config.serverAuditMaxBytes,
      max_files: config.serverAuditMaxFiles
    },
    llm: {
      mode: config.llm?.mode || "mock",
      model: config.llm?.model || "",
      endpoint: safeEndpoint(config.llm?.endpoint || "")
    },
    users: {
      count: users.length
    },
    tenants: {
      count: tenants.length
    },
    reqbank: {
      source: reqbankInfo.source,
      bank_id: reqbankInfo.reqbank?.meta?.bank_id || null,
      versions: Array.isArray(reqbankInfo.reqbank?.meta?.versions) ? reqbankInfo.reqbank.meta.versions.length : 0
    },
    backup: {
      enabled: config.autoBackupEnabled,
      interval_minutes: config.autoBackupIntervalMinutes,
      max_files: config.autoBackupMaxFiles,
      files: backups.slice(0, 5),
      total_files: backups.length
    },
    metrics: metricsSnapshot()
  });
});

app.get("/api/metrics", requireAuth, requireAnyRole(["qa_manager", "ra_manager", "engineer", "auditor"]), (req, res) => {
  res.json({ ok: true, metrics: metricsSnapshot() });
});

app.get("/api/config", (req, res) =>
  res.json({
    ok: true,
    auth_required: config.authEnabled,
    auto_login: config.autoLoginEnabled,
    auto_login_user: config.autoLoginUser || null,
    product_name: config.productName,
    server_version: serverPackage.version || "0.0.0",
    llm_mode: config.llm?.mode || "mock",
    llm_model: config.llm?.model || "",
    llm_endpoint: safeEndpoint(config.llm?.endpoint || "")
  })
);

app.get("/api/reqbank", requireAuth, (req, res) => {
  const { reqbank, source } = loadRequirementBank();
  const txt = JSON.stringify(reqbank, null, 2);
  const integrity_sha256 = sha256Hex(txt);
  res.json({ ok: true, source, integrity_sha256, reqbank });
});

app.put("/api/reqbank", requireAuth, requireSameOrigin, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  const check = sanitizeRequirementBank(req.body);
  if (!check.ok) return res.status(400).json({ ok: false, error: check.error, bytes: check.bytes || undefined });

  writeJsonAtomic(REQBANK_CUSTOM_PATH, check.reqbank);
  const integrity_sha256 = sha256Hex(JSON.stringify(check.reqbank, null, 2));
  appendServerAudit("global", "reqbank_updated", req, {
    bank_id: check.reqbank?.meta?.bank_id || null,
    checkpoints: Array.isArray(check.reqbank?.checkpoints) ? check.reqbank.checkpoints.length : 0,
    versions: Array.isArray(check.reqbank?.meta?.versions) ? check.reqbank.meta.versions.length : 0,
    bytes: check.bytes,
    integrity: integrity_sha256.slice(0, 12)
  });
  res.json({ ok: true, source: "custom", integrity_sha256, bytes: check.bytes });
});

app.post("/api/reqbank/reset", requireAuth, requireSameOrigin, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  try {
    if (fs.existsSync(REQBANK_CUSTOM_PATH)) fs.unlinkSync(REQBANK_CUSTOM_PATH);
  } catch {
    // ignore
  }
  appendServerAudit("global", "reqbank_reset", req, {});
  res.json({ ok: true, source: "default" });
});

app.get("/api/backup/list", requireAuth, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  const files = listBackups();
  res.json({ ok: true, files, total: files.length });
});

app.post("/api/backup/run", requireAuth, requireSameOrigin, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  const result = runBackupOnce("manual");
  appendServerAudit("global", "backup_created", req, { file: path.basename(result.file) });
  res.json({ ok: true, file: path.basename(result.file) });
});

app.get("/api/backup/download/:filename", requireAuth, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  const raw = String(req.params.filename || "");
  const name = path.basename(raw);
  const allow = /^server_backup_\d{8}T\d{6}\d*Z?\.json$/i;
  if (!allow.test(name)) return res.status(400).json({ ok: false, error: "invalid_backup_name" });
  const files = listBackups();
  if (!files.includes(name)) return res.status(404).json({ ok: false, error: "backup_not_found" });
  const filePath = path.resolve(BACKUP_DIR, name);
  appendServerAudit("global", "backup_downloaded", req, { file: name });
  return res.download(filePath, name);
});

app.get("/api/export/delivery-manifest", requireAuth, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  const manifest = buildDeliveryManifest();
  const txt = JSON.stringify(manifest, null, 2);
  const integrity_sha256 = sha256Hex(txt);
  appendServerAudit("global", "delivery_manifest_exported", req, {
    integrity: integrity_sha256.slice(0, 12),
    files: manifest.files.length,
    warnings: manifest.warnings.length
  });
  res.setHeader("content-type", "application/json");
  res.setHeader("content-disposition", `attachment; filename="delivery-manifest_${Date.now()}.json"`);
  res.send(JSON.stringify({ version: "v1", integrity_sha256, manifest }, null, 2));
});

app.get("/api/tenants", requireAuth, (req, res) => {
  const user = req.session?.user || null;
  const all = loadTenants();
  const hasWildcard = Array.isArray(user?.allowed_tenants) && user.allowed_tenants.includes("*");
  const allowed = !config.authEnabled || hasWildcard ? all : all.filter((t) => isTenantAllowed(user, t.tenant_id));
  res.json({ ok: true, tenants: allowed });
});

app.get("/api/me", (req, res) => {
  if (!config.authEnabled) return res.json({ ok: true, user: { username: "anonymous", roles: ["ra_manager"], allowed_tenants: ["*"] } });
  if (!req.session?.user) return res.status(401).json({ ok: false, error: "unauthorized" });
  return res.json({ ok: true, user: safeUser(req.session.user) });
});

app.post("/api/login", loginLimiter, requireSameOrigin, (req, res) => {
  if (!config.authEnabled) return res.json({ ok: true, user: { username: "anonymous", roles: ["ra_manager"], allowed_tenants: ["*"] } });
  const parsed = LoginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: "bad_request" });
  const { username, password } = parsed.data;
  const users = loadUsers();
  const found = users.find((u) => u.username === username);
  if (!found || !verifyPassword(found, password)) return res.status(401).json({ ok: false, error: "invalid_credentials" });
  if (found?.disabled) return res.status(403).json({ ok: false, error: "user_disabled" });
  req.session.user = safeUser(found);
  appendServerAudit("global", "login", req, { username });
  res.json({ ok: true, user: safeUser(found) });
});

app.post("/api/logout", requireSameOrigin, (req, res) => {
  if (!config.authEnabled) return res.json({ ok: true });
  appendServerAudit("global", "logout", req, { username: req.session?.user?.username || null });
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/users", requireAuth, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  const users = loadUsers();
  const safe = users.map((u) => safeUser(u));
  res.json({ ok: true, users: safe });
});

app.put("/api/users/:username", requireAuth, requireSameOrigin, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  const username = String(req.params.username || "").trim();
  if (!username || !/^[a-zA-Z0-9._-]{1,64}$/.test(username)) return res.status(400).json({ ok: false, error: "bad_username" });
  const parsed = UserUpsertSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: "bad_request" });

  const users = loadUsers();
  const idx = users.findIndex((u) => u.username === username);
  const existing = idx >= 0 ? users[idx] : null;
  const payload = parsed.data;

  const next = {
    username,
    display_name: typeof payload.display_name === "string" ? payload.display_name.trim().slice(0, 64) : existing?.display_name || "",
    roles: normalizeRoles(payload.roles, existing?.roles),
    allowed_tenants: normalizeAllowedTenants(payload.allowed_tenants || existing?.allowed_tenants || ["*"]),
    disabled: typeof payload.disabled === "boolean" ? payload.disabled : existing?.disabled || false
  };

  if (typeof payload.password === "string" && payload.password.trim().length > 0) {
    next.password_scrypt = scryptHash(payload.password.trim());
  } else if (existing?.password_scrypt) {
    next.password_scrypt = existing.password_scrypt;
  } else if (existing?.password) {
    next.password = existing.password;
  }

  if (idx >= 0) users[idx] = { ...existing, ...next };
  else users.push(next);
  saveUsers(users);

  appendServerAudit("global", "user_upserted", req, { username, roles: next.roles, disabled: next.disabled });
  res.json({ ok: true, user: safeUser(next) });
});

app.get("/api/state/:tenantId", requireAuth, (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  const user = req.session?.user || null;
  if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
  const raw = readJson(tenantStatePath(tenantId), null);
  const state = TenantStateSchema.parse(raw || {});
  res.json({ ok: true, tenant_id: tenantId, state });
});

app.put("/api/state/:tenantId", requireAuth, requireSameOrigin, requireAnyRole(["qa_manager", "ra_manager", "engineer"]), (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  const user = req.session?.user || null;
  if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
  const parsed = TenantStateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: "bad_state" });

  const safe = sanitizeTenantStateForStorage(parsed.data);
  const bytes = Buffer.byteLength(JSON.stringify(safe.state), "utf8");
  if (bytes > MAX_STATE_BYTES) return res.status(413).json({ ok: false, error: "state_too_large", bytes });
  writeJsonAtomic(tenantStatePath(tenantId), safe.state);
  appendServerAudit(tenantId, "tenant_state_saved", req, { bytes, redacted_local_doc_excerpts: safe.redacted_local_doc_excerpts });
  res.json({ ok: true, redacted_local_doc_excerpts: safe.redacted_local_doc_excerpts });
});

app.get("/api/mapping/:tenantId", requireAuth, (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  const user = req.session?.user || null;
  if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
  const mapping = readJson(tenantMappingPath(tenantId), null);
  res.json({ ok: true, tenant_id: tenantId, mapping });
});

app.put("/api/mapping/:tenantId", requireAuth, requireSameOrigin, requireAnyRole(["qa_manager", "ra_manager", "engineer"]), (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  const user = req.session?.user || null;
  if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
  if (!req.body || typeof req.body !== "object") return res.status(400).json({ ok: false, error: "bad_mapping" });
  const check = validateMappingShape(req.body);
  if (!check.ok) return res.status(400).json({ ok: false, error: "bad_mapping", detail: check.error });
  const bytes = Buffer.byteLength(JSON.stringify(req.body), "utf8");
  if (bytes > MAX_MAPPING_BYTES) return res.status(413).json({ ok: false, error: "mapping_too_large", bytes });
  writeJsonAtomic(tenantMappingPath(tenantId), req.body);
  appendServerAudit(tenantId, "tenant_mapping_saved", req, { keys: Object.keys(req.body || {}).length });
  res.json({ ok: true });
});

app.get("/api/server-audit/:tenantId", requireAuth, requireAnyRole(["qa_manager", "ra_manager", "engineer", "auditor"]), (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  const user = req.session?.user || null;
  const isGlobal = tenantId === "global";
  if (config.authEnabled && !isGlobal && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
  const limit = Math.max(1, Math.min(1000, Number(req.query.limit || 200)));
  const tail = tailJsonl(serverAuditPath(tenantId), limit);
  res.json({ ok: true, tenant_id: tenantId, entries: tail });
});

function verifyAuditChain(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return { ok: true, checked: 0 };
  let checked = 0;
  let prev = "GENESIS";
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const storedPrev = e.chain_prev || null;
    const stripped = { ...e };
    delete stripped.chain_prev;
    delete stripped.chain_hash;
    const expected = sha256Hex(JSON.stringify({ prev, entry: stripped }));
    checked++;
    if (storedPrev !== prev || String(e.chain_hash || "") !== expected) return { ok: false, checked, at: e.ts || null };
    prev = expected;
  }
  return { ok: true, checked };
}

app.get(
  "/api/export/server-audit/:tenantId",
  requireAuth,
  requireAnyRole(["qa_manager", "ra_manager", "auditor"]),
  (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  const user = req.session?.user || null;
  const isGlobal = tenantId === "global";
  if (config.authEnabled && !isGlobal && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });

  const limit = Math.max(1, Math.min(5000, Number(req.query.limit || 2000)));
  const entries = tailJsonl(serverAuditPath(tenantId), limit);
  const chain = verifyAuditChain(entries);
  const pack = {
    exported_at: new Date().toISOString(),
    tenant_id: tenantId,
    limit,
    chain,
    audit_chain_last_hash: entries.length > 0 ? entries[entries.length - 1].chain_hash : null,
    entries
  };
  const txt = JSON.stringify(pack, null, 2);
  const integrity_sha256 = sha256Hex(txt);
  appendServerAudit(tenantId, "server_audit_exported", req, { integrity: integrity_sha256.slice(0, 10), limit });
  res.setHeader("content-type", "application/json");
  res.setHeader("content-disposition", `attachment; filename=\"server-audit_${tenantId}_${Date.now()}.json\"`);
  res.send(JSON.stringify({ version: "v1", integrity_sha256, pack }, null, 2));
});

app.get("/api/export/tenant/:tenantId", requireAuth, requireAnyRole(["qa_manager", "ra_manager", "auditor"]), (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  const user = req.session?.user || null;
  if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });

  const raw = readJson(tenantStatePath(tenantId), null);
  const stateObj = TenantStateSchema.parse(raw || {});
  const mapping = readJson(tenantMappingPath(tenantId), null);
  const auditTail = tailJsonl(serverAuditPath(tenantId), 400);

  const pack = {
    exported_at: new Date().toISOString(),
    tenant_id: tenantId,
    export_policy: { note: "LAN 产品版 export (server snapshot)" },
    state: stateObj,
    mapping,
    server_audit_tail: auditTail
  };
  const txt = JSON.stringify(pack, null, 2);
  const integrity_sha256 = sha256Hex(txt);
  appendServerAudit(tenantId, "tenant_exported", req, { integrity: integrity_sha256.slice(0, 10) });
  res.setHeader("content-type", "application/json");
  res.setHeader("content-disposition", `attachment; filename=\"tenant-export_${tenantId}_${Date.now()}.json\"`);
  res.send(JSON.stringify({ version: "v1", integrity_sha256, pack }, null, 2));
});

app.get("/api/export/ops-handoff", requireAuth, requireAnyRole(["qa_manager", "ra_manager"]), (req, res) => {
  const users = loadUsers().map((u) => safeUser(u));
  const tenants = loadTenants().map((t) => ({ tenant_id: t.tenant_id, name: t.name }));
  const reqbankInfo = loadRequirementBank();
  const backups = listBackups();
  const warnings = [];
  if (config.sessionSecret === "CHANGE_ME_DEMO_ISO") warnings.push("session_secret_default");
  if (!config.authEnabled) warnings.push("auth_disabled");
  if (!checkWritable(STORAGE_DIR)) warnings.push("storage_not_writable");
  if (!checkWritable(SESSIONS_DIR)) warnings.push("sessions_not_writable");
  if (!checkWritable(BACKUP_DIR)) warnings.push("backup_not_writable");
  const configPublic = {
    host: config.host,
    port: config.port,
    authEnabled: config.authEnabled,
    productName: config.productName,
    allowOrigins: config.allowOrigins,
    tenantsFile: config.tenantsFile,
    storageDir: config.storageDir,
    sessionsDir: config.sessionsDir,
    usersFile: config.usersFile,
    serverAuditMaxBytes: config.serverAuditMaxBytes,
    serverAuditMaxFiles: config.serverAuditMaxFiles,
    autoBackupEnabled: config.autoBackupEnabled,
    autoBackupIntervalMinutes: config.autoBackupIntervalMinutes,
    autoBackupMaxFiles: config.autoBackupMaxFiles,
    llm: {
      mode: config.llm?.mode || "mock",
      endpoint: config.llm?.endpoint || "",
      model: config.llm?.model || "",
      timeoutMs: config.llm?.timeoutMs || 30000
    }
  };
  const pack = {
    exported_at: new Date().toISOString(),
    export_policy: { note: "LAN 产品版 ops handoff bundle (no secrets)" },
    server: {
      version: serverPackage.version || "0.0.0",
      product_name: config.productName,
      auth_enabled: config.authEnabled
    },
    runtime: { node: process.version, platform: process.platform, arch: process.arch },
    config: configPublic,
    health: {
      storage_writable: checkWritable(STORAGE_DIR),
      sessions_writable: checkWritable(SESSIONS_DIR),
      backup_writable: checkWritable(BACKUP_DIR)
    },
    metrics: metricsSnapshot(),
    users: { count: users.length, items: users },
    tenants: { count: tenants.length, items: tenants },
    reqbank: {
      source: reqbankInfo.source,
      bank_id: reqbankInfo.reqbank?.meta?.bank_id || null,
      versions: reqbankInfo.reqbank?.meta?.versions || []
    },
    backups: { total: backups.length, files: backups.slice(0, 20) },
    server_audit_tail: tailJsonl(serverAuditPath("global"), 200),
    warnings
  };
  const txt = JSON.stringify(pack, null, 2);
  const integrity_sha256 = sha256Hex(txt);
  appendServerAudit("global", "ops_handoff_exported", req, {
    integrity: integrity_sha256.slice(0, 10),
    tenants: tenants.length,
    users: users.length,
    backups: backups.length
  });
  res.setHeader("content-type", "application/json");
  res.setHeader("content-disposition", `attachment; filename=\"ops-handoff_${Date.now()}.json\"`);
  res.send(JSON.stringify({ version: "v1", integrity_sha256, pack }, null, 2));
});

app.post(
  "/api/import/tenant/:tenantId",
  requireAuth,
  requireSameOrigin,
  requireAnyRole(["qa_manager", "ra_manager"]),
  (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  const user = req.session?.user || null;
  if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });

  const parsed = ImportWrapperSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: "bad_request" });

  const wrapper = parsed.data;
  const pack = wrapper.pack;
  if (!pack || typeof pack !== "object") return res.status(400).json({ ok: false, error: "bad_pack" });

  const expected = wrapper.integrity_sha256 || null;
  const computed = sha256Hex(JSON.stringify(pack, null, 2));
  const integrity_ok = expected ? computed === expected : null;
  if (integrity_ok === false) return res.status(400).json({ ok: false, error: "integrity_mismatch", expected, computed });

  const incomingState = TenantStateSchema.safeParse(pack.state || {});
  if (!incomingState.success) return res.status(400).json({ ok: false, error: "bad_state" });
  const safe = sanitizeTenantStateForStorage(incomingState.data);
  const stateBytes = Buffer.byteLength(JSON.stringify(safe.state), "utf8");
  if (stateBytes > MAX_STATE_BYTES) return res.status(413).json({ ok: false, error: "state_too_large", bytes: stateBytes });
  writeJsonAtomic(tenantStatePath(tenantId), safe.state);

  if (pack.mapping) {
    const check = validateMappingShape(pack.mapping);
    if (!check.ok) return res.status(400).json({ ok: false, error: "bad_mapping", detail: check.error });
    const mappingBytes = Buffer.byteLength(JSON.stringify(pack.mapping), "utf8");
    if (mappingBytes > MAX_MAPPING_BYTES) return res.status(413).json({ ok: false, error: "mapping_too_large", bytes: mappingBytes });
    writeJsonAtomic(tenantMappingPath(tenantId), pack.mapping);
  }

  appendServerAudit(tenantId, "tenant_imported", req, {
    integrity_ok,
    computed: computed.slice(0, 12),
    redacted_local_doc_excerpts: safe.redacted_local_doc_excerpts
  });
  res.json({ ok: true, integrity_ok, computed, redacted_local_doc_excerpts: safe.redacted_local_doc_excerpts });
});

app.post(
  "/api/docgen/docx-template/:tenantId",
  requireAuth,
  requireSameOrigin,
  requireAnyRole(["qa_manager", "ra_manager", "engineer"]),
  upload.single("file"),
  (req, res) => {
    const tenantId = String(req.params.tenantId || "");
    if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
    const user = req.session?.user || null;
    if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
    const file = req.file;
    if (!file) return res.status(400).json({ ok: false, error: "missing_file" });
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (ext !== ".docx") return res.status(400).json({ ok: false, error: "unsupported_format" });

    let tagInfo = null;
    try {
      tagInfo = validateDocxTemplateBuffer(file.buffer);
    } catch (err) {
      const detail = String(err?.message || err);
      appendServerAudit(tenantId, "docgen_docx_template_invalid", req, { name: file.originalname, error: detail });
      return res.status(400).json({ ok: false, error: "template_invalid", detail });
    }

    const templateId = `DOCX-${Date.now().toString(16)}-${crypto.randomBytes(3).toString("hex")}`.toUpperCase();
    const dir = docgenTemplateDir(tenantId);
    ensureDir(dir);
    const filePath = docgenTemplatePath(tenantId, templateId);
    fs.writeFileSync(filePath, file.buffer);
    const meta = {
      template_id: templateId,
      name: file.originalname || templateId,
      bytes: file.size,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      tag_count: tagInfo?.tag_count || 0,
      tags_preview: tagInfo?.tags || []
    };
    appendServerAudit(tenantId, "docgen_docx_template_uploaded", req, {
      template_id: templateId,
      name: meta.name,
      bytes: meta.bytes
    });
    res.json({ ok: true, template: meta });
  }
);

app.get("/api/docgen/docx-template/:tenantId/:templateId", requireAuth, (req, res) => {
  const tenantId = String(req.params.tenantId || "");
  const templateId = String(req.params.templateId || "");
  if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
  if (!isSafeDocxTemplateId(templateId)) return res.status(400).json({ ok: false, error: "bad_template_id" });
  const user = req.session?.user || null;
  if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
  const filePath = docgenTemplatePath(tenantId, templateId);
  if (!fs.existsSync(filePath)) return res.status(404).json({ ok: false, error: "not_found" });
  const disposition = buildContentDisposition(`docgen_template_${templateId}`, "docx");
  res.setHeader("content-type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  res.setHeader("content-disposition", disposition);
  return res.send(fs.readFileSync(filePath));
});

app.post(
  "/api/docgen/docx-template/:tenantId/delete",
  requireAuth,
  requireSameOrigin,
  requireAnyRole(["qa_manager", "ra_manager", "engineer"]),
  (req, res) => {
    const tenantId = String(req.params.tenantId || "");
    if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
    const user = req.session?.user || null;
    if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
    const templateId = String(req.body?.template_id || "");
    if (!isSafeDocxTemplateId(templateId)) return res.status(400).json({ ok: false, error: "bad_template_id" });
    const filePath = docgenTemplatePath(tenantId, templateId);
    const existed = fs.existsSync(filePath);
    if (existed) fs.unlinkSync(filePath);
    appendServerAudit(tenantId, "docgen_docx_template_deleted", req, { template_id: templateId, existed });
    res.json({ ok: true, removed: existed });
  }
);

app.post(
  "/api/docgen/render",
  requireAuth,
  requireSameOrigin,
  requireAnyRole(["qa_manager", "ra_manager", "engineer"]),
  async (req, res) => {
    const parsed = DocgenRenderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: "bad_request" });
    const raw = parsed.data;
    const bytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
    if (bytes > MAX_DOCGEN_BYTES) return res.status(413).json({ ok: false, error: "payload_too_large", bytes });

    const payload = normalizeDocgenPayload(raw);
    try {
      if (payload.format === "docx") {
        const templateId = String(raw.docx_template_id || "").trim();
        const tenantId = String(raw.tenant_id || "").trim();
        if (templateId) {
          if (!isSafeDocxTemplateId(templateId)) return res.status(400).json({ ok: false, error: "bad_template_id" });
          if (!isSafeTenantId(tenantId)) return res.status(400).json({ ok: false, error: "bad_tenant_id" });
          const user = req.session?.user || null;
          if (config.authEnabled && !isTenantAllowed(user, tenantId)) return res.status(403).json({ ok: false, error: "forbidden" });
          const filePath = docgenTemplatePath(tenantId, templateId);
          if (!fs.existsSync(filePath)) return res.status(404).json({ ok: false, error: "template_not_found" });
          const buffer = await renderDocxTemplateBuffer(fs.readFileSync(filePath), payload);
          const disposition = buildContentDisposition(payload.doc_title, "docx");
          appendServerAudit(tenantId, "docgen_render_docx_template", req, { bytes: buffer.length, title: payload.doc_title, template_id: templateId });
          res.setHeader("content-type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
          res.setHeader("content-disposition", disposition);
          return res.send(buffer);
        }
        const buffer = await renderDocxBuffer(payload);
        const disposition = buildContentDisposition(payload.doc_title, "docx");
        appendServerAudit("global", "docgen_render_docx", req, { bytes: buffer.length, title: payload.doc_title });
        res.setHeader("content-type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        res.setHeader("content-disposition", disposition);
        return res.send(buffer);
      }
      if (payload.format === "pdf") {
        const buffer = await renderPdfBuffer(payload);
        const disposition = buildContentDisposition(payload.doc_title, "pdf");
        appendServerAudit("global", "docgen_render_pdf", req, { bytes: buffer.length, title: payload.doc_title });
        res.setHeader("content-type", "application/pdf");
        res.setHeader("content-disposition", disposition);
        return res.send(buffer);
      }
      return res.status(400).json({ ok: false, error: "unsupported_format" });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[demo_iso] docgen render failed:", err);
      const errMsg = String(err?.message || err);
      const isTemplateErr = err?.name === "TemplateError" || err?.properties?.id === "multi_error";
      if (isTemplateErr) {
        appendServerAudit("global", "docgen_render_failed", req, { error: "template_invalid", detail: errMsg });
        return res.status(400).json({ ok: false, error: "template_invalid", detail: errMsg });
      }
      appendServerAudit("global", "docgen_render_failed", req, { error: errMsg });
      return res.status(500).json({ ok: false, error: "render_failed" });
    }
  }
);

app.post(
  "/api/docgen/generate",
  requireAuth,
  requireSameOrigin,
  requireAnyRole(["qa_manager", "ra_manager", "engineer"]),
  async (req, res) => {
    const parsed = DocgenGenerateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ ok: false, error: "bad_request" });
    const raw = parsed.data;
    const bytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
    if (bytes > MAX_DOCGEN_BYTES) return res.status(413).json({ ok: false, error: "payload_too_large", bytes });

    const input = {
      doc_title: clampText(raw.doc_title || "", 200),
      doc_type: raw.doc_type || {},
      product: raw.product || {},
      fields: raw.fields || [],
      sections: raw.sections || [],
      reference_text: clampText(raw.reference_text || "", 200000)
    };

    let result = null;
    try {
      if (config.llm?.mode === "http") {
        result = await generateDocgenWithHttp(input, config.llm);
      }
    } catch (err) {
      appendServerAudit("global", "docgen_generate_llm_failed", req, { error: String(err?.message || err) });
      result = null;
    }
    if (!result) result = generateDocgenMock(input);

    appendServerAudit("global", "docgen_generate", req, { mode: result.mode || "mock", title: input.doc_title || null });
    res.json({ ok: true, mode: result.mode || "mock", result });
  }
);

app.post(
  "/api/docgen/parse-file",
  requireAuth,
  requireSameOrigin,
  requireAnyRole(["qa_manager", "ra_manager", "engineer"]),
  upload.single("file"),
  async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ ok: false, error: "missing_file" });
    try {
      const parsed = await parseDocFileToText(file);
      const rawText = String(parsed.text || "");
      const text = rawText.slice(0, 200000);
      const truncated = rawText.length > text.length;
      appendServerAudit("global", "docgen_parse_file", req, { name: file.originalname, bytes: file.size, ext: parsed.ext });
      res.json({
        ok: true,
        text,
        truncated,
        chars: text.length,
        source: { name: file.originalname, bytes: file.size, ext: parsed.ext }
      });
    } catch (err) {
      const code = String(err?.message || err);
      appendServerAudit("global", "docgen_parse_failed", req, { name: file?.originalname || null, error: code });
      const status = code === "unsupported_format" ? 400 : 500;
      res.status(status).json({ ok: false, error: code });
    }
  }
);

// Static hosting for product-like delivery (LAN).
app.use("/", express.static(ROOT_DIR, { etag: true, maxAge: 0, index: "index.html" }));

if (config.sessionSecret === "CHANGE_ME_DEMO_ISO" || String(config.sessionSecret || "").toUpperCase().includes("CHANGE_ME")) {
  // eslint-disable-next-line no-console
  console.warn("[demo_iso] WARNING: sessionSecret is using a placeholder; set DEMO_ISO_SESSION_SECRET or config.json for LAN use.");
}

const httpServer = app.listen(config.port, config.host, () => {
  // eslint-disable-next-line no-console
  console.log(
    `[demo_iso] server listening on http://localhost:${config.port} (auth=${config.authEnabled ? "on" : "off"}, version=${serverPackage.version || "0.0.0"})`
  );
});

if (config.autoBackupEnabled) {
  const minutes = Number.isFinite(config.autoBackupIntervalMinutes) ? config.autoBackupIntervalMinutes : 60;
  const intervalMs = Math.max(5, minutes) * 60 * 1000;
  setInterval(() => {
    try {
      runBackupOnce("auto");
    } catch {
      // ignore
    }
  }, intervalMs);
}

httpServer.on("error", (err) => {
  // eslint-disable-next-line no-console
  console.error("[demo_iso] server start failed:", err?.code || err?.message || err);
  if (err?.code === "EADDRINUSE") {
    // eslint-disable-next-line no-console
    console.error(`[demo_iso] Port ${config.port} is already in use. Set DEMO_ISO_PORT to an available port.`);
  }
  process.exit(1);
});
