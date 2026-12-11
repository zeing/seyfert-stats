import { describe, it, expect, beforeEach, afterEach, vi } from "bun:test";
import { httpTransport } from "../src/http-transport.js";
import type { StatsSnapshot, WorkerStats, ShardStats } from "../src/types.js";

function mockGlobalFetch(impl: ReturnType<typeof vi.fn>): typeof fetch {
  const fetchMock = Object.assign(impl, {
    preconnect: vi.fn(),
  }) as unknown as typeof fetch;
  globalThis.fetch = fetchMock;
  return fetchMock;
}

async function expectRejectsWithMessage(
  promise: Promise<unknown>,
  expected: string,
): Promise<void> {
  try {
    await promise;
    expect.unreachable("Expected promise to reject");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toContain(expected);
  }
}

function createMockSnapshot(): StatsSnapshot {
  const shards: ShardStats[] = [
    { id: 0, workerId: 0, status: "ready", ping: 100, guilds: 10, members: 100 },
    { id: 1, workerId: 0, status: "ready", ping: 120, guilds: 5, members: 50 },
  ];

  const workers: WorkerStats[] = [
    {
      workerId: 0,
      status: "ok",
      uptime: 3600000,
      memory: process.memoryUsage(),
      shards,
    },
  ];

  return {
    timestamp: Date.now(),
    manager: {
      startedAt: Date.now() - 3600000,
      uptime: 3600000,
      memory: process.memoryUsage(),
      workerCount: 1,
      totalShards: 2,
    },
    workers,
    shards,
  };
}

describe("httpTransport", () => {
  const mockSnapshot = createMockSnapshot();
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("should send snapshot with Bearer token by default", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-api-key",
    });

    await transport.send(mockSnapshot);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.example.com/stats",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "content-type": "application/json",
          authorization: "Bearer test-api-key",
        }),
        body: JSON.stringify(mockSnapshot),
      }),
    );
  });

  it("should use custom authHeader", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-api-key",
      authHeader: "x-api-key",
    });

    await transport.send(mockSnapshot);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.example.com/stats",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-api-key": "Bearer test-api-key",
        }),
      }),
    );
  });

  it("should send raw key with authScheme: null", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "raw-key",
      authScheme: null,
    });

    await transport.send(mockSnapshot);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.example.com/stats",
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: "raw-key",
        }),
      }),
    );
  });

  it("should merge custom headers", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-key",
      headers: {
        "x-custom-header": "custom-value",
        "x-another": "another-value",
      },
    });

    await transport.send(mockSnapshot);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.example.com/stats",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-custom-header": "custom-value",
          "x-another": "another-value",
          authorization: "Bearer test-key",
        }),
      }),
    );
  });

  it("should support async headers function", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-key",
      headers: () =>
        Promise.resolve({
          "x-dynamic": "dynamic-value",
        }),
    });

    await transport.send(mockSnapshot);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.example.com/stats",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-dynamic": "dynamic-value",
        }),
      }),
    );
  });

  it("should support custom HTTP method", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-key",
      method: "PUT",
    });

    await transport.send(mockSnapshot);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.example.com/stats",
      expect.objectContaining({
        method: "PUT",
      }),
    );
  });

  it("should apply transform function", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));

    const transform = vi.fn().mockReturnValue({ custom: "payload" });

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-key",
      transform,
    });

    await transport.send(mockSnapshot);

    expect(transform).toHaveBeenCalledWith(mockSnapshot);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.example.com/stats",
      expect.objectContaining({
        body: JSON.stringify({ custom: "payload" }),
      }),
    );
  });

  it("should respect timeout", async () => {
    const abortError = new DOMException("Aborted", "AbortError");
    mockGlobalFetch(
      vi.fn().mockImplementation(() => {
        return new Promise((_, reject) => {
          setTimeout(() => reject(abortError), 100);
        });
      }),
    );

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-key",
      timeout: 50,
    });

    await expectRejectsWithMessage(transport.send(mockSnapshot), "Aborted");
  });

  it("should call onError on non-2xx response", async () => {
    const mockResponse = { ok: false, status: 500, statusText: "Internal Server Error" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));
    const onError = vi.fn();

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-key",
      onError,
    });

    await expectRejectsWithMessage(transport.send(mockSnapshot), "HTTP 500");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), mockResponse);
  });

  it("should call onError on network error", async () => {
    const networkError = new Error("Network error");
    mockGlobalFetch(vi.fn().mockRejectedValue(networkError));
    const onError = vi.fn();

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-key",
      onError,
    });

    await expectRejectsWithMessage(transport.send(mockSnapshot), "Network error");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(networkError);
  });

  it("should use custom fetch implementation", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    const globalFetchSpy = mockGlobalFetch(vi.fn());
    const customFetch = vi.fn().mockResolvedValue(mockResponse) as unknown as typeof fetch;

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      apiKey: "test-key",
      fetch: customFetch,
    });

    await transport.send(mockSnapshot);

    expect(customFetch).toHaveBeenCalled();
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it("should work without apiKey", async () => {
    const mockResponse = { ok: true, status: 200, statusText: "OK" };
    mockGlobalFetch(vi.fn().mockResolvedValue(mockResponse));

    const transport = httpTransport({
      url: "https://api.example.com/stats",
      headers: { "x-custom-auth": "custom-token" },
    });

    await transport.send(mockSnapshot);

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "https://api.example.com/stats",
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-custom-auth": "custom-token",
        }),
      }),
    );
  });
});
