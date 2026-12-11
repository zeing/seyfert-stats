import { describe, it, expect, vi } from "bun:test";
import { Client as SeyfertClient } from "seyfert";
import type { SeyfertPluginApi, SeyfertPluginClient, UsingClient } from "seyfert";
import { createStatsPlugin } from "../src/stats-plugin.js";
import type { StatsSnapshot, Transport } from "../src/types.js";
import { createMockClient, createMockWorkerClient } from "./types.js";

type ReadyHandler = (me: unknown, client: UsingClient, shardId: number) => unknown;

function createMockPluginApi() {
  const onceHandlers = new Map<string, ReadyHandler[]>();

  const api = {
    events: {
      once(name: string, handler: ReadyHandler) {
        const list = onceHandlers.get(name) ?? [];
        list.push(handler);
        onceHandlers.set(name, list);
        return () => {
          const current = onceHandlers.get(name);
          if (!current) return;
          onceHandlers.set(
            name,
            current.filter((item) => item !== handler),
          );
        };
      },
    },
  };

  async function emitOnce(name: string, client: unknown): Promise<void> {
    const handlers = onceHandlers.get(name) ?? [];
    onceHandlers.set(name, []);
    for (const handler of handlers) {
      await handler({}, client as UsingClient, -1);
    }
  }

  return {
    api: api as unknown as SeyfertPluginApi,
    onceHandlers,
    emitOnce,
  };
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("createStatsPlugin", () => {
  it("uses default name 'seyfert-stats' and allows custom name", () => {
    const defaultPlugin = createStatsPlugin();
    expect(defaultPlugin.name).toBe("seyfert-stats");

    const customPlugin = createStatsPlugin({ name: "custom-stats" });
    expect(customPlugin.name).toBe("custom-stats");
  });

  it("collects WorkerClient stats on WORKER_READY, ignores duplicate ready, and flushes on teardown", async () => {
    const snapshots: StatsSnapshot[] = [];
    const transport: Transport = {
      send: async (snapshot) => {
        snapshots.push(snapshot);
        await Promise.resolve();
      },
    };
    const onReport = vi.fn();

    const plugin = createStatsPlugin({
      interval: 60_000,
      includeGuildIds: true,
      transport,
      onReport,
    });

    const { api, onceHandlers, emitOnce } = createMockPluginApi();
    plugin.register?.(api);

    expect(onceHandlers.has("BOT_READY")).toBe(true);
    expect(onceHandlers.has("WORKER_READY")).toBe(true);

    const workerClient = createMockWorkerClient(2);
    await emitOnce("WORKER_READY", workerClient);
    await flushMicrotasks();

    expect(snapshots).toHaveLength(1);
    expect(onReport).toHaveBeenCalledTimes(1);

    const first = snapshots[0];
    expect(first).toBeDefined();
    expect(first?.manager.workerCount).toBe(1);
    expect(first?.manager.totalShards).toBe(2);
    expect(first?.workers).toHaveLength(1);
    expect(first?.workers[0]?.workerId).toBe(2);
    expect(first?.workers[0]?.status).toBe("ok");
    expect(first?.workers[0]?.uptime).toBeGreaterThanOrEqual(0);
    expect(first?.workers[0]?.memory).toHaveProperty("rss");
    expect(first?.shards).toHaveLength(2);
    expect(first?.shards[0]).toMatchObject({
      id: 4,
      workerId: 2,
      status: "ready",
      ping: 100,
      guilds: 2,
      members: 40,
      guildIds: ["9", "10"],
    });
    expect(first?.shards[1]).toMatchObject({
      id: 5,
      workerId: 2,
      status: "ready",
      ping: 100,
      guilds: 2,
      members: 30,
      guildIds: ["11", "12"],
    });

    // Duplicate BOT_READY after WORKER_READY must not start a second reporter
    await emitOnce("BOT_READY", workerClient);
    await flushMicrotasks();
    expect(snapshots).toHaveLength(1);
    expect(onReport).toHaveBeenCalledTimes(1);

    // Teardown flushes final snapshot
    await plugin.teardown?.(workerClient as unknown as SeyfertPluginClient);
    expect(snapshots).toHaveLength(2);
    expect(onReport).toHaveBeenCalledTimes(2);

    // Second teardown after already flushed is a no-op
    await plugin.teardown?.(workerClient as unknown as SeyfertPluginClient);
    expect(snapshots).toHaveLength(2);
  });

  it("collects Client stats on BOT_READY, ignores duplicate ready, and flushes on teardown", async () => {
    const snapshots: StatsSnapshot[] = [];
    const onReport = vi.fn((snapshot: StatsSnapshot) => {
      snapshots.push(snapshot);
    });

    const plugin = createStatsPlugin({
      interval: 60_000,
      includeGuildIds: false,
      onReport,
    });

    const { api, emitOnce } = createMockPluginApi();
    plugin.register?.(api);

    const client = createMockClient();
    await emitOnce("BOT_READY", client);
    await flushMicrotasks();

    expect(snapshots).toHaveLength(1);
    const first = snapshots[0];
    expect(first?.manager.workerCount).toBe(1);
    expect(first?.manager.totalShards).toBe(2);
    expect(first?.workers[0]?.workerId).toBe(0);
    expect(first?.workers[0]?.status).toBe("ok");
    expect(first?.shards).toHaveLength(2);
    expect(first?.shards[0]?.workerId).toBe(0);
    expect(first?.shards[0]?.guilds).toBe(2);
    expect(first?.shards[0]?.members).toBe(40);
    expect(first?.shards[0]?.guildIds).toBeUndefined();

    // Duplicate WORKER_READY after BOT_READY must be ignored
    await emitOnce("WORKER_READY", client);
    await flushMicrotasks();
    expect(snapshots).toHaveLength(1);

    // Teardown flushes final snapshot
    await plugin.teardown?.(client as unknown as SeyfertPluginClient);
    expect(snapshots).toHaveLength(2);
  });

  it("does not register listeners or start reporter when enabled is false", async () => {
    const onReport = vi.fn();
    const send = vi.fn(async () => {
      await Promise.resolve();
    });
    const transport: Transport = { send };

    const plugin = createStatsPlugin({
      enabled: false,
      onReport,
      transport,
    });

    const { api, onceHandlers, emitOnce } = createMockPluginApi();
    plugin.register?.(api);

    expect(onceHandlers.size).toBe(0);

    const client = createMockClient();
    await emitOnce("BOT_READY", client);
    await emitOnce("WORKER_READY", createMockWorkerClient(0));
    await flushMicrotasks();

    await plugin.teardown?.(client as unknown as SeyfertPluginClient);

    expect(onReport).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("registers cleanly with Seyfert Client plugins option", async () => {
    const onReport = vi.fn();
    const plugin = createStatsPlugin({
      enabled: false,
      onReport,
    });

    const client = new SeyfertClient({
      plugins: [plugin],
    });

    expect(client.plugins.some((item) => item.name === "seyfert-stats")).toBe(true);
    await client.close();
    expect(onReport).not.toHaveBeenCalled();
  });
});
