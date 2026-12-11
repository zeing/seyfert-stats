import { describe, it, expect, beforeEach, afterEach, vi } from "bun:test";
import type { Client, WorkerManager } from "seyfert";
import {
  createStatsReporter,
  createClientStatsReporter,
  type StatsReporter,
  type ClientStatsReporter,
} from "../src/stats-reporter.js";
import {
  createMockWorkerManager,
  createMockClient,
  createMockShard,
  createMockWorkerClient,
  type MockShard,
} from "./types.js";

describe("StatsReporter", () => {
  let manager: WorkerManager;
  let reporter: StatsReporter;

  beforeEach(() => {
    manager = createMockWorkerManager(2);
    reporter = createStatsReporter(manager, {
      interval: 1000,
      workerTimeout: 100,
      includeGuildIds: false,
    });
  });

  afterEach(() => {
    reporter.stop();
  });

  it("should create reporter with correct initial state", () => {
    expect(reporter.isRunning()).toBe(false);
  });

  it("should start and stop correctly", () => {
    reporter.start();
    expect(reporter.isRunning()).toBe(true);

    reporter.stop();
    expect(reporter.isRunning()).toBe(false);
  });

  it("should collect stats from multiple workers", async () => {
    const snapshot = await reporter.collect();

    expect(snapshot.timestamp).toBeGreaterThan(0);
    expect(snapshot.manager.workerCount).toBe(2);
    expect(snapshot.manager.totalShards).toBe(4);
    expect(snapshot.workers).toHaveLength(2);
    expect(snapshot.shards).toHaveLength(4);
  });

  it("should include correct worker stats structure", async () => {
    const snapshot = await reporter.collect();

    for (const worker of snapshot.workers) {
      expect(worker.workerId).toBeGreaterThanOrEqual(0);
      expect(["ok", "timeout", "error"]).toContain(worker.status);
      expect(worker.uptime).toBeGreaterThanOrEqual(0);
      expect(worker.memory).toHaveProperty("rss");
      expect(worker.memory).toHaveProperty("heapUsed");
      expect(worker.memory).toHaveProperty("external");
      expect(worker.memory).toHaveProperty("arrayBuffers");
      expect(Array.isArray(worker.shards)).toBe(true);
    }
  });

  it("should include correct shard stats structure", async () => {
    const snapshot = await reporter.collect();

    for (const shard of snapshot.shards) {
      expect(shard.id).toBeGreaterThanOrEqual(0);
      expect(shard.workerId).toBeGreaterThanOrEqual(0);
      expect(["ready", "connecting", "disconnected"]).toContain(shard.status);
      expect(shard.ping).toBeGreaterThanOrEqual(-1);
      expect(shard.guilds).toBeGreaterThanOrEqual(0);
      expect(shard.members).toBeGreaterThanOrEqual(0);
      expect(shard.guildIds).toBeUndefined();
    }
  });

  it("should include guildIds when includeGuildIds is true", async () => {
    const reporterWithGuildIds = createStatsReporter(manager, {
      includeGuildIds: true,
      workerTimeout: 100,
    });

    const snapshot = await reporterWithGuildIds.collect();

    for (const shard of snapshot.shards) {
      expect(shard.guildIds).toBeDefined();
      expect(Array.isArray(shard.guildIds)).toBe(true);
    }

    reporterWithGuildIds.stop();
  });

  it("should handle worker timeout", async () => {
    const slowManager = createMockWorkerManager(1, {
      tellWorker: async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { uptime: 0, memory: process.memoryUsage(), shards: [] } as never;
      },
    });

    const slowReporter = createStatsReporter(slowManager, {
      workerTimeout: 50,
      includeGuildIds: false,
    });

    const snapshot = await slowReporter.collect();
    const worker = snapshot.workers[0];

    expect(worker).toBeDefined();
    expect(worker?.status).toBe("timeout");
    expect(worker?.error).toContain("timed out");

    slowReporter.stop();
  });

  it("should handle worker error", async () => {
    const errorManager = createMockWorkerManager(1, {
      tellWorker: () => Promise.reject(new Error("Worker crashed")),
    });

    const errorReporter = createStatsReporter(errorManager, {
      workerTimeout: 100,
      includeGuildIds: false,
    });

    const snapshot = await errorReporter.collect();
    const worker = snapshot.workers[0];

    expect(worker).toBeDefined();
    expect(worker?.status).toBe("error");
    expect(worker?.error).toContain("Worker crashed");

    errorReporter.stop();
  });

  it("should prevent overlapping ticks", async () => {
    let collectCount = 0;
    const originalCollect = reporter.collect.bind(reporter);
    reporter.collect = async () => {
      collectCount++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return originalCollect();
    };

    reporter.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    reporter.stop();

    expect(collectCount).toBe(1);
  });

  it("should call onReport callback", async () => {
    const onReport = vi.fn();
    const reporterWithCallback = createStatsReporter(manager, {
      onReport,
      workerTimeout: 100,
      includeGuildIds: false,
    });

    await reporterWithCallback.collect();

    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onReport).toHaveBeenCalledWith(expect.any(Object));

    reporterWithCallback.stop();
  });

  it("should call onError on transport failure", async () => {
    const onError = vi.fn();
    const failingTransport = {
      send: () => Promise.reject(new Error("Transport failed")),
    };

    const reporterWithTransport = createStatsReporter(manager, {
      transport: failingTransport,
      onError,
      workerTimeout: 100,
      includeGuildIds: false,
    });

    await reporterWithTransport.collect();

    expect(onError).toHaveBeenCalledTimes(1);

    reporterWithTransport.stop();
  });

  it("should flush and return snapshot on shutdown", async () => {
    reporter.start();
    const snapshot = await reporter.flush();

    expect(snapshot).not.toBeNull();
    expect(snapshot?.manager.workerCount).toBe(2);
    expect(reporter.isRunning()).toBe(false);
  });

  it("should map shard gateway states and latency across workers", async () => {
    const shardManager = createMockWorkerManager(1, {
      tellWorker: (workerId, fn, vars) => {
        const shards = new Map<number, MockShard>([
          [0, createMockShard(0, { isReady: true, isOpen: true, latency: 42.6 })],
          [1, createMockShard(1, { isReady: false, isOpen: true, latency: 80 })],
          [2, createMockShard(2, { isReady: false, isOpen: false, latency: Number.NaN })],
        ]);
        return Promise.resolve(fn(createMockWorkerClient(workerId, { shards }), vars));
      },
    });

    const stateReporter = createStatsReporter(shardManager, {
      workerTimeout: 100,
      includeGuildIds: false,
    });

    const snapshot = await stateReporter.collect();

    expect(snapshot.shards).toMatchObject([
      { id: 0, workerId: 0, status: "ready", ping: 43 },
      { id: 1, workerId: 0, status: "connecting", ping: 80 },
      { id: 2, workerId: 0, status: "disconnected", ping: -1 },
    ]);

    stateReporter.stop();
  });

  it("should return null from flush when not running", async () => {
    const result = await reporter.flush();
    expect(result).toBeNull();
  });
});

describe("ClientStatsReporter", () => {
  let client: Client;
  let reporter: ClientStatsReporter;

  beforeEach(() => {
    client = createMockClient();
    reporter = createClientStatsReporter(client, {
      interval: 1000,
      includeGuildIds: false,
    });
  });

  afterEach(() => {
    reporter.stop();
  });

  it("should create reporter with correct initial state", () => {
    expect(reporter.isRunning()).toBe(false);
  });

  it("should start and stop correctly", () => {
    reporter.start();
    expect(reporter.isRunning()).toBe(true);

    reporter.stop();
    expect(reporter.isRunning()).toBe(false);
  });

  it("should collect stats from single client", async () => {
    const snapshot = await reporter.collect();

    expect(snapshot.timestamp).toBeGreaterThan(0);
    expect(snapshot.manager.workerCount).toBe(1);
    expect(snapshot.manager.totalShards).toBe(2);
    expect(snapshot.workers).toHaveLength(1);
    expect(snapshot.shards).toHaveLength(2);
  });

  it("should include correct worker stats structure", async () => {
    const snapshot = await reporter.collect();

    const worker = snapshot.workers[0];
    expect(worker).toBeDefined();
    expect(worker?.workerId).toBe(0);
    expect(worker?.status).toBe("ok");
    expect(worker?.uptime).toBeGreaterThanOrEqual(0);
    expect(worker?.memory).toHaveProperty("rss");
    expect(worker?.shards).toHaveLength(2);
  });

  it("should include correct shard stats structure", async () => {
    const snapshot = await reporter.collect();

    for (const shard of snapshot.shards) {
      expect(shard.id).toBeGreaterThanOrEqual(0);
      expect(shard.workerId).toBe(0);
      expect(shard.status).toBe("ready");
      expect(shard.ping).toBeGreaterThanOrEqual(-1);
      expect(shard.guilds).toBeGreaterThanOrEqual(0);
      expect(shard.members).toBeGreaterThanOrEqual(0);
    }
  });

  it("should include guildIds when includeGuildIds is true", async () => {
    const reporterWithGuildIds = createClientStatsReporter(client, {
      includeGuildIds: true,
    });

    const snapshot = await reporterWithGuildIds.collect();

    for (const shard of snapshot.shards) {
      expect(shard.guildIds).toBeDefined();
      expect(Array.isArray(shard.guildIds)).toBe(true);
    }

    reporterWithGuildIds.stop();
  });

  it("should prevent overlapping ticks", async () => {
    let collectCount = 0;
    const originalCollect = reporter.collect.bind(reporter);
    reporter.collect = async () => {
      collectCount++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return originalCollect();
    };

    reporter.start();
    await new Promise((resolve) => setTimeout(resolve, 150));
    reporter.stop();

    expect(collectCount).toBe(1);
  });

  it("should call onReport callback", async () => {
    const onReport = vi.fn();
    const reporterWithCallback = createClientStatsReporter(client, {
      onReport,
      includeGuildIds: false,
    });

    await reporterWithCallback.collect();

    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onReport).toHaveBeenCalledWith(expect.any(Object));

    reporterWithCallback.stop();
  });

  it("should call onError on transport failure", async () => {
    const onError = vi.fn();
    const failingTransport = {
      send: () => Promise.reject(new Error("Transport failed")),
    };

    const reporterWithTransport = createClientStatsReporter(client, {
      transport: failingTransport,
      onError,
      includeGuildIds: false,
    });

    await reporterWithTransport.collect();

    expect(onError).toHaveBeenCalledTimes(1);

    reporterWithTransport.stop();
  });

  it("should flush and return snapshot on shutdown", async () => {
    reporter.start();
    const snapshot = await reporter.flush();

    expect(snapshot).not.toBeNull();
    expect(snapshot?.manager.workerCount).toBe(1);
    expect(reporter.isRunning()).toBe(false);
  });

  it("should map shard gateway states and latency from client shards", async () => {
    const customClient = createMockClient({
      shards: new Map<number, MockShard>([
        [0, createMockShard(0, { isReady: true, isOpen: true, latency: 55.4 })],
        [1, createMockShard(1, { isReady: false, isOpen: true, latency: 120 })],
        [2, createMockShard(2, { isReady: false, isOpen: false, latency: Number.NaN })],
      ]),
    });

    const stateReporter = createClientStatsReporter(customClient, {
      includeGuildIds: false,
    });

    const snapshot = await stateReporter.collect();

    expect(snapshot.shards).toMatchObject([
      { id: 0, workerId: 0, status: "ready", ping: 55 },
      { id: 1, workerId: 0, status: "connecting", ping: 120 },
      { id: 2, workerId: 0, status: "disconnected", ping: -1 },
    ]);

    stateReporter.stop();
  });

  it("should return null from flush when not running", async () => {
    const result = await reporter.flush();
    expect(result).toBeNull();
  });
});
