const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const net = require("node:net");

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

let server = null;
let baseUrl = null;

function waitForHealth(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const poll = async () => {
      try {
        const res = await fetch(url + "/api/health");
        if (res.ok) return resolve();
      } catch {
        // ignore
      }
      if (Date.now() - start > timeoutMs) return reject(new Error("health_timeout"));
      setTimeout(poll, 200);
    };
    poll();
  });
}

async function startServer() {
  const port = await getFreePort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["index.js"], {
      cwd: __dirname + "/..",
      env: {
        ...process.env,
        DEMO_ISO_PORT: String(port),
        DEMO_ISO_AUTH: "0"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("server_start_timeout"));
    }, 10000);

    const finalize = async () => {
      clearTimeout(timer);
      try {
        await waitForHealth(`http://localhost:${port}`);
        resolve({ child, port });
      } catch (err) {
        child.kill();
        reject(err);
      }
    };

    child.stdout.on("data", () => {});
    child.stderr.on("data", () => {});
    setTimeout(finalize, 300);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server_exited:${code}`));
    });
  });
}

before(async () => {
  const started = await startServer();
  server = started.child;
  baseUrl = `http://localhost:${started.port}`;
});

after(() => {
  if (server) server.kill();
});

test("health endpoint responds", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.ok(json.ok);
});

test("reqbank endpoint returns versions", async () => {
  const res = await fetch(`${baseUrl}/api/reqbank`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.ok(json.reqbank);
  assert.ok(Array.isArray(json.reqbank.meta?.versions));
});

test("config endpoint returns basic fields", async () => {
  const res = await fetch(`${baseUrl}/api/config`);
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.ok("auth_required" in json);
  assert.ok("server_version" in json);
});

test("docgen render accepts minimal payload", async () => {
  const payload = {
    format: "docx",
    doc_title: "Smoke Doc",
    doc_type: { id: "quality_manual", name: "质量手册" },
    version: "DRAFT.1",
    generated_at: new Date().toISOString(),
    product: { product_name: "Demo" },
    fields: [],
    sections: []
  };
  const res = await fetch(`${baseUrl}/api/docgen/render`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  assert.equal(res.status, 200);
  const buf = await res.arrayBuffer();
  assert.ok(buf.byteLength > 200);
});
