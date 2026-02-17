import { afterEach, describe, expect, it, vi } from "vitest";

import { callApi, setCurrentRole } from "../src/api";

describe("callApi", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("injects role and idempotency headers for idempotent endpoints", async () => {
    setCurrentRole("rnd_manager");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ status: "ok" }),
    });

    await callApi("/feedback", { proposal_id: "P-1" });
    const [, options] = fetchMock.mock.calls[0];
    expect(options.headers["X-User-Role"]).toBe("rnd_manager");
    expect(options.headers["Idempotency-Key"]).toBeTruthy();
  });

  it("sends GET request without body", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ summary: {} }),
    });

    await callApi("/metrics/summary?days=7", null, { method: "GET" });
    const [, options] = fetchMock.mock.calls[0];
    expect(options.method).toBe("GET");
    expect(options.body).toBeUndefined();
  });
});
