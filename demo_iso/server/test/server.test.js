const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Document, Packer, Paragraph } = require("docx");

let serverProc = null;
let baseUrl = null;
let tempRoot = null;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = addr && typeof addr === "object" ? addr.port : null;
      srv.close(() => resolve(port));
    });
  });
}

function waitForReady(proc, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timeout = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error("server start timeout"));
    }, timeoutMs);

    const onData = (buf) => {
      const text = buf.toString("utf8");
      if (text.includes("server listening on http://localhost:")) {
        clearTimeout(timeout);
        if (done) return;
        done = true;
        resolve();
      }
    };

    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    proc.on("exit", (code) => {
      if (done) return;
      clearTimeout(timeout);
      done = true;
      reject(new Error(`server exited early: ${code}`));
    });

    const checkHealth = () =>
      new Promise((res) => {
        const req = http.request(baseUrl + "/api/health", { method: "GET" }, (r) => {
          r.resume();
          res(r.statusCode === 200);
        });
        req.on("error", () => res(false));
        req.end();
      });

    const poll = async () => {
      if (done) return;
      const ok = await checkHealth();
      if (ok) {
        clearTimeout(timeout);
        if (done) return;
        done = true;
        resolve();
        return;
      }
      setTimeout(poll, 200);
    };
    poll();
  });
}

async function requestJson(path, options = {}) {
  const url = baseUrl + path;
  const method = options.method || "GET";
  const headers = options.headers || {};
  const body = options.body || null;
  if (globalThis.fetch) {
    const res = await fetch(url, { method, headers, body });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  }
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        let json = null;
        try {
          json = data ? JSON.parse(data) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, json, text: data });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function requestBinary(path, options = {}) {
  const url = baseUrl + path;
  const method = options.method || "GET";
  const body = options.body || null;
  const headers = options.headers || {};
  if (globalThis.fetch) {
    const res = await fetch(url, { method, headers, body });
    const buf = Buffer.from(await res.arrayBuffer());
    const outHeaders = {};
    res.headers.forEach((v, k) => {
      outHeaders[k.toLowerCase()] = v;
    });
    return { status: res.status, headers: outHeaders, buffer: buf };
  }
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        resolve({ status: res.statusCode, headers: res.headers, buffer: Buffer.concat(chunks) });
      });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function buildMultipart(file) {
  const boundary = "----demoiso" + Math.random().toString(16).slice(2);
  const chunks = [];
  const push = (s) => chunks.push(Buffer.from(s, "utf8"));
  push(`--${boundary}\r\n`);
  push(`Content-Disposition: form-data; name="file"; filename="${file.name}"\r\n`);
  push(`Content-Type: ${file.type || "application/octet-stream"}\r\n\r\n`);
  chunks.push(file.data);
  push("\r\n");
  push(`--${boundary}--\r\n`);
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function buildDocxTemplateBuffer() {
  const doc = new Document({
    sections: [
      {
        properties: {},
        children: [
          new Paragraph("DocGen Template"),
          new Paragraph("Section placeholder")
        ]
      }
    ]
  });
  return await Packer.toBuffer(doc);
}

test.before(async () => {
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const serverDir = path.resolve(__dirname, "..");
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "demo_iso_test_"));
  const storageDir = path.join(tempRoot, "storage");
  const sessionsDir = path.join(tempRoot, "sessions");
  fs.mkdirSync(storageDir, { recursive: true });
  fs.mkdirSync(sessionsDir, { recursive: true });

  serverProc = spawn("node", ["index.js"], {
    cwd: serverDir,
    env: {
      ...process.env,
      DEMO_ISO_PORT: String(port),
      DEMO_ISO_HOST: "127.0.0.1",
      DEMO_ISO_AUTH: "0",
      DEMO_ISO_SESSION_SECRET: "test_secret_" + Date.now(),
      DEMO_ISO_STORAGE_DIR: storageDir,
      DEMO_ISO_SESSIONS_DIR: sessionsDir
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  await waitForReady(serverProc);
});

test.after(() => {
  if (serverProc) {
    serverProc.kill();
    serverProc = null;
  }
  if (tempRoot && fs.existsSync(tempRoot)) {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

test("health endpoints", async () => {
  const r1 = await requestJson("/api/health");
  assert.equal(r1.status, 200);
  assert.equal(r1.json?.ok, true);

  const r2 = await requestJson("/api/health/detail");
  assert.equal(r2.status, 200);
  assert.equal(r2.json?.ok, true);
  assert.ok(r2.json?.server?.version);
  assert.ok(r2.json?.storage?.storage_dir);
  assert.ok(r2.json?.storage?.sessions_dir);

  const r3 = await requestJson("/api/metrics");
  assert.equal(r3.status, 200);
  assert.equal(r3.json?.ok, true);
  assert.ok(r3.json?.metrics);
});

test("reqbank + tenants", async () => {
  const r1 = await requestJson("/api/reqbank");
  assert.equal(r1.status, 200);
  assert.equal(r1.json?.ok, true);
  assert.equal(r1.json?.reqbank?.meta?.bank_id, "reqbank");

  const r2 = await requestJson("/api/tenants");
  assert.equal(r2.status, 200);
  assert.equal(r2.json?.ok, true);
  assert.ok(Array.isArray(r2.json?.tenants));
});

test("backup + ops handoff + global audit", async () => {
  const r1 = await requestJson("/api/backup/list");
  assert.equal(r1.status, 200);
  assert.equal(r1.json?.ok, true);

  const r2 = await requestJson("/api/backup/run", { method: "POST" });
  assert.equal(r2.status, 200);
  assert.equal(r2.json?.ok, true);
  assert.ok(r2.json?.file);

  const r3 = await requestJson(`/api/backup/download/${encodeURIComponent(r2.json.file)}`);
  assert.equal(r3.status, 200);

  const r4 = await requestJson("/api/export/ops-handoff");
  assert.equal(r4.status, 200);
  assert.ok(r4.json?.integrity_sha256);
  assert.ok(r4.json?.pack?.server);
  assert.ok(Array.isArray(r4.json?.pack?.warnings));

  const r5 = await requestJson("/api/server-audit/global?limit=5");
  assert.equal(r5.status, 200);
  assert.equal(r5.json?.ok, true);
  assert.equal(r5.json?.tenant_id, "global");
});

test("delivery manifest export", async () => {
  const r1 = await requestJson("/api/export/delivery-manifest");
  assert.equal(r1.status, 200);
  assert.ok(r1.json?.manifest);
  assert.ok(Array.isArray(r1.json?.manifest?.files));
});

test("docgen render docx/pdf", async () => {
  const payload = {
    format: "docx",
    doc_title: "测试文档",
    version: "1.0",
    product: { 产品名称: "示例设备" },
    fields: [{ label: "产品名称", value: "示例设备" }],
    sections: [{ title: "目的", content: "本文件为演示生成的质量文档草稿。" }]
  };

  const r1 = await requestBinary("/api/docgen/render", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  assert.equal(r1.status, 200);
  assert.ok((r1.headers["content-type"] || "").includes("application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
  assert.ok(r1.buffer.length > 200);

  const r2 = await requestBinary("/api/docgen/render", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...payload, format: "pdf" })
  });
  assert.equal(r2.status, 200);
  assert.ok((r2.headers["content-type"] || "").includes("application/pdf"));
  assert.ok(r2.buffer.length > 200);
});

test("docgen docx template upload/render/download/delete", async () => {
  const tenantId = "yingtai_demo";
  const templateBuf = await buildDocxTemplateBuffer();
  const mp = buildMultipart({
    name: "template.docx",
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    data: templateBuf
  });
  const upload = await requestJson(`/api/docgen/docx-template/${encodeURIComponent(tenantId)}`, {
    method: "POST",
    headers: { "content-type": mp.contentType },
    body: mp.body
  });
  assert.equal(upload.status, 200);
  assert.equal(upload.json?.ok, true);
  const templateId = upload.json?.template?.template_id;
  assert.ok(templateId);

  const renderPayload = {
    format: "docx",
    doc_title: "模板渲染测试",
    version: "1.0",
    tenant_id: tenantId,
    docx_template_id: templateId,
    sections: [{ title: "目的", content: "用于模板渲染。" }]
  };
  const render = await requestBinary("/api/docgen/render", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(renderPayload)
  });
  assert.equal(render.status, 200);
  assert.ok((render.headers["content-type"] || "").includes("application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
  assert.ok(render.buffer.length > 200);

  const download = await requestBinary(`/api/docgen/docx-template/${encodeURIComponent(tenantId)}/${encodeURIComponent(templateId)}`, {
    method: "GET"
  });
  assert.equal(download.status, 200);
  assert.ok(download.buffer.length > 200);

  const del = await requestJson(`/api/docgen/docx-template/${encodeURIComponent(tenantId)}/delete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ template_id: templateId })
  });
  assert.equal(del.status, 200);
  assert.equal(del.json?.ok, true);
});

test("docgen generate (mock)", async () => {
  const payload = {
    doc_title: "生成测试",
    product: { product_name: "示例设备" },
    fields: [{ label: "产品名称", value: "" }],
    sections: [{ title: "目的", content: "" }],
    reference_text: "1. 目的\n本文件用于示例设备的质量管理。"
  };
  const res = await requestJson("/api/docgen/generate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  assert.equal(res.status, 200);
  assert.equal(res.json?.ok, true);
  assert.ok(Array.isArray(res.json?.result?.sections));
});

test("docgen parse-file (txt)", async () => {
  const mp = buildMultipart({
    name: "ref.txt",
    type: "text/plain",
    data: Buffer.from("1. 目的\n本文件用于解析测试。", "utf8")
  });
  const res = await requestJson("/api/docgen/parse-file", {
    method: "POST",
    headers: { "content-type": mp.contentType },
    body: mp.body
  });
  assert.equal(res.status, 200);
  assert.equal(res.json?.ok, true);
  assert.ok(String(res.json?.text || "").includes("解析测试"));
});
