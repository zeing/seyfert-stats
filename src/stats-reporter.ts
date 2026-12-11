import type {
  Client,
  CreateClientStatsReporterOptions,
  CreateStatsReporterOptions,
  ShardStats,
  StatsSnapshot,
  Transport,
  WorkerManager,
  WorkerStats,
} from "./types.js";

const DEFAULT_WORKER_TIMEOUT = 5_000;
const DEFAULT_INTERVAL = 60_000;

interface GuildBucket {
  count: number;
  members: number;
  ids: string[];
}

interface ReporterBaseOptions {
  transport?: Transport | Transport[];
  onReport?: (snapshot: StatsSnapshot) => void | Promise<void>;
  onError?: (error: unknown) => void;
  interval?: number;
  includeGuildIds?: boolean;
}

function getMemoryUsage(): NodeJS.MemoryUsage {
  return process.memoryUsage();
}

function getProcessUptimeMs(): number {
  return Math.floor(process.uptime() * 1000);
}

function normalizeTransports(transport?: Transport | Transport[]): Transport[] {
  if (Array.isArray(transport)) return transport;
  return transport ? [transport] : [];
}

async function collectWorkerStats(
  manager: WorkerManager,
  workerId: number,
  workerTimeout: number,
  includeGuildIds: boolean,
): Promise<WorkerStats> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new DOMException("Worker collection timed out", "AbortError"));
      }, workerTimeout);
    });

    const worker = await Promise.race([
      manager.tellWorker(
        workerId,
        async (workerClient, vars) => {
          const guildsByShard = new Map<
            number,
            { count: number; members: number; ids: string[] }
          >();
          const rawGuilds = workerClient.cache?.guilds?.valuesRaw
            ? await Promise.resolve(workerClient.cache.guilds.valuesRaw())
            : [];

          for (const guild of rawGuilds) {
            const shardId = workerClient.calculateShardId(guild.id);
            let entry = guildsByShard.get(shardId);
            if (!entry) {
              entry = { count: 0, members: 0, ids: [] };
              guildsByShard.set(shardId, entry);
            }
            entry.count += 1;
            entry.members += guild.member_count ?? 0;
            if (vars.includeGuildIds) {
              entry.ids.push(guild.id);
            }
          }

          const shards: ShardStats[] = [];
          for (const shard of workerClient.shards.values()) {
            const entry = guildsByShard.get(shard.id);
            const stat: ShardStats = {
              id: shard.id,
              workerId: vars.workerId,
              status: shard.isReady ? "ready" : shard.isOpen ? "connecting" : "disconnected",
              ping: Number.isFinite(shard.latency) ? Math.round(shard.latency) : -1,
              guilds: entry?.count ?? 0,
              members: entry?.members ?? 0,
            };
            if (vars.includeGuildIds) {
              stat.guildIds = entry?.ids ?? [];
            }
            shards.push(stat);
          }

          return {
            uptime: Math.floor(process.uptime() * 1000),
            memory: process.memoryUsage(),
            shards,
          };
        },
        { workerId, includeGuildIds },
      ),
      timeoutPromise,
    ]);

    return {
      workerId,
      status: "ok",
      uptime: worker.uptime,
      memory: worker.memory,
      shards: worker.shards,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return {
        workerId,
        status: "timeout",
        error: "Worker collection timed out",
        uptime: 0,
        memory: getMemoryUsage(),
        shards: [],
      };
    }

    return {
      workerId,
      status: "error",
      error: error instanceof Error ? error.message : String(error),
      uptime: 0,
      memory: getMemoryUsage(),
      shards: [],
    };
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

export interface ProcessStatsSource {
  workerId: number;
  shards: Iterable<{ id: number; latency?: number; isReady?: boolean; isOpen?: boolean }>;
  guilds?: {
    valuesRaw?: () =>
      | Iterable<{ id: string; member_count?: number }>
      | Promise<Iterable<{ id: string; member_count?: number }>>;
  };
  calculateShardId: (guildId: string) => number;
}

export async function collectProcessStats(
  source: ProcessStatsSource,
  includeGuildIds: boolean,
): Promise<{ uptime: number; memory: NodeJS.MemoryUsage; shards: ShardStats[] }> {
  const guildsByShard = new Map<number, GuildBucket>();
  const rawGuilds = source.guilds?.valuesRaw
    ? await Promise.resolve(source.guilds.valuesRaw())
    : [];

  for (const guild of rawGuilds) {
    const shardId = source.calculateShardId(guild.id);
    let entry = guildsByShard.get(shardId);
    if (!entry) {
      entry = { count: 0, members: 0, ids: [] };
      guildsByShard.set(shardId, entry);
    }
    entry.count += 1;
    entry.members += guild.member_count ?? 0;
    if (includeGuildIds) {
      entry.ids.push(guild.id);
    }
  }

  const shardStats: ShardStats[] = [];
  for (const shard of source.shards) {
    const entry = guildsByShard.get(shard.id);
    const stat: ShardStats = {
      id: shard.id,
      workerId: source.workerId,
      status: shard.isReady ? "ready" : shard.isOpen ? "connecting" : "disconnected",
      ping:
        typeof shard.latency === "number" && Number.isFinite(shard.latency)
          ? Math.round(shard.latency)
          : -1,
      guilds: entry?.count ?? 0,
      members: entry?.members ?? 0,
    };
    if (includeGuildIds) {
      stat.guildIds = entry?.ids ?? [];
    }
    shardStats.push(stat);
  }

  return {
    uptime: getProcessUptimeMs(),
    memory: getMemoryUsage(),
    shards: shardStats,
  };
}

function createSnapshot(workers: WorkerStats[], startedAt: number): StatsSnapshot {
  const allShards: ShardStats[] = [];
  for (const worker of workers) {
    allShards.push(...worker.shards);
  }

  const now = Date.now();
  return {
    timestamp: now,
    manager: {
      startedAt,
      uptime: now - startedAt,
      memory: getMemoryUsage(),
      workerCount: workers.length,
      totalShards: allShards.length,
    },
    workers,
    shards: allShards,
  };
}

export function createProcessSnapshot(
  workerId: number,
  data: { uptime: number; memory: NodeJS.MemoryUsage; shards: ShardStats[] },
  startedAt: number,
): StatsSnapshot {
  const now = Date.now();
  return {
    timestamp: now,
    manager: {
      startedAt,
      uptime: now - startedAt,
      memory: data.memory,
      workerCount: 1,
      totalShards: data.shards.length,
    },
    workers: [
      {
        workerId,
        status: "ok",
        uptime: data.uptime,
        memory: data.memory,
        shards: data.shards,
      },
    ],
    shards: data.shards,
  };
}

export abstract class BaseStatsReporter {
  private readonly transports: Transport[];
  private readonly onReport?: (snapshot: StatsSnapshot) => void | Promise<void>;
  private readonly onError?: (error: unknown) => void;
  private readonly intervalMs: number;
  protected readonly includeGuildIds: boolean;
  protected readonly startedAt: number;

  private intervalId: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;

  constructor(options: ReporterBaseOptions = {}) {
    this.transports = normalizeTransports(options.transport);
    this.onReport = options.onReport;
    this.onError = options.onError;
    this.intervalMs = options.interval ?? DEFAULT_INTERVAL;
    this.includeGuildIds = options.includeGuildIds ?? false;
    this.startedAt = Date.now();
  }

  start(): void {
    if (this.intervalId) return;

    void this.tick();

    this.intervalId = setInterval(() => {
      void this.tick();
    }, this.intervalMs);

    if (typeof this.intervalId === "object" && "unref" in this.intervalId) {
      this.intervalId.unref();
    }
  }

  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  isRunning(): boolean {
    return this.intervalId !== null;
  }

  async collect(): Promise<StatsSnapshot> {
    const snapshot = await this.collectSnapshot();
    await this.dispatchReport(snapshot);
    return snapshot;
  }

  async flush(): Promise<StatsSnapshot | null> {
    if (!this.isRunning()) return null;

    this.stop();
    return this.collect();
  }

  protected abstract collectSnapshot(): Promise<StatsSnapshot>;

  private async tick(): Promise<void> {
    if (this.inFlight) return;

    this.inFlight = true;
    try {
      await this.collect();
    } catch (error) {
      this.onError?.(error);
    } finally {
      this.inFlight = false;
    }
  }

  private async dispatchReport(snapshot: StatsSnapshot): Promise<void> {
    const results = await Promise.allSettled(
      this.transports.map((transport) => transport.send(snapshot)),
    );

    for (const result of results) {
      if (result.status === "rejected") {
        this.onError?.(result.reason);
      }
    }

    if (this.onReport) {
      try {
        await this.onReport(snapshot);
      } catch (error) {
        this.onError?.(error);
      }
    }
  }
}

export class StatsReporter extends BaseStatsReporter {
  private readonly manager: WorkerManager;
  private readonly workerTimeout: number;

  constructor(manager: WorkerManager, options: CreateStatsReporterOptions = {}) {
    super(options);
    this.manager = manager;
    this.workerTimeout = options.workerTimeout ?? DEFAULT_WORKER_TIMEOUT;
  }

  protected override async collectSnapshot(): Promise<StatsSnapshot> {
    const workerIds = Array.from(this.manager.keys());
    const workers = await Promise.all(
      workerIds.map((workerId) =>
        collectWorkerStats(this.manager, workerId, this.workerTimeout, this.includeGuildIds),
      ),
    );

    return createSnapshot(workers, this.startedAt);
  }
}

export class ClientStatsReporter extends BaseStatsReporter {
  private readonly client: Client;

  constructor(client: Client, options: CreateClientStatsReporterOptions = {}) {
    super(options);
    this.client = client;
  }

  protected override async collectSnapshot(): Promise<StatsSnapshot> {
    const data = await collectProcessStats(
      {
        workerId: 0,
        shards: this.client.gateway.values(),
        guilds: this.client.cache?.guilds,
        calculateShardId: (guildId) => this.client.gateway.calculateShardId(guildId),
      },
      this.includeGuildIds,
    );
    return createProcessSnapshot(0, data, this.startedAt);
  }
}

export function createStatsReporter(
  manager: WorkerManager,
  options: CreateStatsReporterOptions = {},
): StatsReporter {
  return new StatsReporter(manager, options);
}

export function createClientStatsReporter(
  client: Client,
  options: CreateClientStatsReporterOptions = {},
): ClientStatsReporter {
  return new ClientStatsReporter(client, options);
}
