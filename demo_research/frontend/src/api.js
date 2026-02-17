const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:5000/api/v1";
const IDEMPOTENT_PATHS = new Set([
  "/ingest/jobs",
  "/ingest/files",
  "/proposals",
  "/feedback",
  "/feedback/weights/approve",
  "/feedback/weights/rollback"
]);

function buildIdempotencyKey(path) {
  const rand = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  return `${path.replaceAll("/", "-")}-${rand}`;
}

function currentRole() {
  try {
    return localStorage.getItem("rnd_role") || "";
  } catch {
    return "";
  }
}

export async function callApi(path, payload, options = {}) {
  const method = (options.method || "POST").toUpperCase();
  const isFormData = Boolean(options.formData);
  const role = currentRole();
  const headers = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(role ? { "X-User-Role": role } : {}),
    ...(options.headers || {})
  };
  if (IDEMPOTENT_PATHS.has(path) && !headers["Idempotency-Key"]) {
    headers["Idempotency-Key"] = buildIdempotencyKey(path);
  }

  const fetchOptions = {
    method,
    headers,
  };
  if (method !== "GET" && method !== "HEAD") {
    fetchOptions.body = isFormData ? options.formData : JSON.stringify(payload || {});
  }

  const response = await fetch(`${API_BASE}${path}`, fetchOptions);

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const message = data?.error?.message || data?.error || "Request failed";
    throw new Error(message);
  }
  return data;
}

export function getApiBase() {
  return API_BASE;
}

export function setCurrentRole(role) {
  try {
    localStorage.setItem("rnd_role", role || "");
  } catch {
    // no-op
  }
}
