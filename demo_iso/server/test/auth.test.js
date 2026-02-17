const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

let serverProc = null;
let baseUrl = null;
let tempRoot = null;
let usersFile = null;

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

function requestJson(pathname, opts = {}) {
  return new Promise((resolve, reject) => {
    const body = opts.body || null;
    const headers = opts.headers || {};
    const req = http.request(
      baseUrl + pathname,
      { method: opts.method || "GET", headers },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          let json = null;
          try {
            json = data ? JSON.parse(data) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, json, headers: res.headers, text: data });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function requestBinary(pathname, opts = {}) {
  return new Promise((resolve, reject) => {
    const body = opts.body || null;
    const headers = opts.headers || {};
    const req = http.request(
      baseUrl + pathname,
      { method: opts.method || "GET", headers },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({ status: res.statusCode, headers: res.headers, buffer: Buffer.concat(chunks) });
        });
      }
    );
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

async function loginAndGetCookie() {
  const loginBody = JSON.stringify({ username: "admin", password: "admin123" });
  const login = await requestJson("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: loginBody
  });
  assert.equal(login.status, 200);
  assert.equal(login.json?.ok, true);
  const setCookie = login.headers["set-cookie"];
  assert.ok(setCookie);
  return Array.isArray(setCookie) ? setCookie[0] : setCookie;
}

test.before(async () => {
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;

  const serverDir = path.resolve(__dirname, "..");
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "demo_iso_auth_"));
  const storageDir = path.join(tempRoot, "storage");
  const sessionsDir = path.join(tempRoot, "sessions");
  fs.mkdirSync(storageDir, { recursive: true });
  fs.mkdirSync(sessionsDir, { recursive: true });

  usersFile = path.join(tempRoot, "users.json");
  fs.writeFileSync(
    usersFile,
    JSON.stringify(
      [
        {
          username: "admin",
          password: "admin123",
          display_name: "Admin",
          roles: ["ra_manager", "qa_manager"],
          allowed_tenants: ["*"],
          disabled: false
        }
      ],
      null,
      2
    ),
    "utf8"
  );

  serverProc = spawn("node", ["index.js"], {
    cwd: serverDir,
    env: {
      ...process.env,
      DEMO_ISO_PORT: String(port),
      DEMO_ISO_HOST: "127.0.0.1",
      DEMO_ISO_AUTH: "1",
      DEMO_ISO_SESSION_SECRET: "test_secret_" + Date.now(),
      DEMO_ISO_STORAGE_DIR: storageDir,
      DEMO_ISO_SESSIONS_DIR: sessionsDir,
      DEMO_ISO_USERS_FILE: usersFile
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

test("auth required + login flow", async () => {
  const unauth = await requestJson("/api/tenants");
  assert.equal(unauth.status, 401);

  const cookie = await loginAndGetCookie();

  const me = await requestJson("/api/me", { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal(me.json?.ok, true);
  assert.equal(me.json?.user?.username, "admin");

  const users = await requestJson("/api/users", { headers: { cookie } });
  assert.equal(users.status, 200);
  assert.equal(users.json?.ok, true);
  assert.ok(Array.isArray(users.json?.users));

  const upsertBody = JSON.stringify({
    username: "tester",
    display_name: "Tester",
    roles: ["engineer"],
    allowed_tenants: ["*"],
    disabled: false,
    password: "pass1234"
  });
  const upsert = await requestJson("/api/users/tester", {
    method: "PUT",
    headers: { "content-type": "application/json", cookie, origin: baseUrl },
    body: upsertBody
  });
  assert.equal(upsert.status, 200);
  assert.equal(upsert.json?.ok, true);

  const users2 = await requestJson("/api/users", { headers: { cookie } });
  assert.ok(users2.json?.users?.some((u) => u.username === "tester"));
  assert.ok(users2.json?.users?.every((u) => !("password" in u)));

  const reqbank = await requestJson("/api/reqbank", { headers: { cookie } });
  assert.equal(reqbank.status, 200);
  assert.equal(reqbank.json?.ok, true);
  assert.equal(reqbank.json?.reqbank?.meta?.bank_id, "reqbank");

  const putReqbank = await requestJson("/api/reqbank", {
    method: "PUT",
    headers: { "content-type": "application/json", cookie, origin: baseUrl },
    body: JSON.stringify(reqbank.json.reqbank)
  });
  assert.equal(putReqbank.status, 200);
  assert.equal(putReqbank.json?.ok, true);

  const backups = await requestJson("/api/backup/list", { headers: { cookie } });
  assert.equal(backups.status, 200);
  assert.equal(backups.json?.ok, true);

  const payload = JSON.stringify({
    format: "docx",
    doc_title: "Auth文档",
    version: "1.0",
    product: { 产品名称: "示例设备" },
    fields: [{ label: "产品名称", value: "示例设备" }],
    sections: [{ title: "目的", content: "这是授权模式下的 docx 渲染测试。" }]
  });
  const docx = await requestBinary("/api/docgen/render", {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin: baseUrl },
    body: payload
  });
  assert.equal(docx.status, 200);
  assert.ok((docx.headers["content-type"] || "").includes("application/vnd.openxmlformats-officedocument.wordprocessingml.document"));
  assert.ok(docx.buffer.length > 200);

  const gen = await requestJson("/api/docgen/generate", {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin: baseUrl },
    body: JSON.stringify({
      doc_title: "生成测试",
      product: { product_name: "示例设备" },
      fields: [{ label: "产品名称", value: "" }],
      sections: [{ title: "目的", content: "" }],
      reference_text: "1. 目的\n本文件用于示例设备的质量管理。"
    })
  });
  assert.equal(gen.status, 200);
  assert.equal(gen.json?.ok, true);

  const mp = buildMultipart({
    name: "ref.txt",
    type: "text/plain",
    data: Buffer.from("1. 目的\n本文件用于解析测试。", "utf8")
  });
  const parsed = await requestJson("/api/docgen/parse-file", {
    method: "POST",
    headers: { "content-type": mp.contentType, cookie, origin: baseUrl },
    body: mp.body
  });
  assert.equal(parsed.status, 200);
  assert.equal(parsed.json?.ok, true);
});
