import type { Client, WorkerManager } from "seyfert";

export interface MockShard {
  id: number;
  latency: number;
  isReady: boolean;
  isOpen: boolean;
}

export interface MockGuild {
  id: string;
  member_count?: number;
}

export interface MockWorkerClient {
  workerId: number;
  shards: Map<number, MockShard>;
  cache: {
    guilds?: {
      valuesRaw: () => MockGuild[];
    };
  };
  calculateShardId: (guildId: string) => number;
}

export interface MockClient {
  gateway: Map<number, MockShard> & {
    calculateShardId: (guildId: string) => number;
  };
  cache: {
    guilds?: {
      valuesRaw: () => MockGuild[];
    };
  };
}

export interface MockWorkerManagerOptions {
  tellWorker?: <R, V extends Record<string, unknown>>(
    workerId: number,
    fn: (worker: MockWorkerClient, vars: V) => R,
    vars: V,
  ) => Promise<R>;
}

export function createMockShard(id: number, options: Partial<MockShard> = {}): MockShard {
  return {
    id,
    latency: options.latency ?? 100,
    isReady: options.isReady ?? true,
    isOpen: options.isOpen ?? true,
  };
}

function createDefaultGuilds(shardCount: number): MockGuild[] {
  const guilds: MockGuild[] = [];
  for (let shardId = 0; shardId < shardCount; shardId++) {
    guilds.push(
      { id: String(shardId * 2 + 1), member_count: 15 },
      { id: String(shardId * 2 + 2), member_count: 25 },
    );
  }
  return guilds;
}

export function createMockClient(
  options: { shards?: Map<number, MockShard>; guilds?: MockGuild[] } = {},
): Client {
  const shards =
    options.shards ??
    new Map<number, MockShard>([
      [0, createMockShard(0)],
      [1, createMockShard(1)],
    ]);

  const guilds = options.guilds ?? createDefaultGuilds(shards.size);
  const shardIds = Array.from(shards.keys());

  const gateway = Object.assign(shards, {
    calculateShardId: (guildId: string): number => {
      const idx = (Number(guildId) - 1) >> 1;
      return shardIds[idx % shardIds.length] ?? 0;
    },
  });

  const client: MockClient = {
    gateway,
    cache: {
      guilds: {
        valuesRaw: () => guilds,
      },
    },
  };

  return client as unknown as Client;
}

export function createMockWorkerClient(
  workerId = 0,
  options: { shards?: Map<number, MockShard> } = {},
): MockWorkerClient {
  const shards =
    options.shards ??
    new Map<number, MockShard>([
      [workerId * 2, createMockShard(workerId * 2)],
      [workerId * 2 + 1, createMockShard(workerId * 2 + 1)],
    ]);
  const guilds: MockGuild[] = [
    { id: String(workerId * 4 + 1), member_count: 15 },
    { id: String(workerId * 4 + 2), member_count: 25 },
    { id: String(workerId * 4 + 3), member_count: 10 },
    { id: String(workerId * 4 + 4), member_count: 20 },
  ];
  return {
    workerId,
    shards,
    cache: {
      guilds: {
        valuesRaw: () => guilds,
      },
    },
    calculateShardId: (guildId: string): number => {
      const offset = Number(guildId) - workerId * 4 - 1;
      return workerId * 2 + (offset < 2 ? 0 : 1);
    },
  };
}

export function createMockWorkerManager(
  workerCount: number,
  options: MockWorkerManagerOptions = {},
): WorkerManager {
  const workers = new Map<number, { ready?: boolean }>();

  for (let i = 0; i < workerCount; i++) {
    workers.set(i, { ready: true });
  }

  const defaultTellWorker = <R, V extends Record<string, unknown>>(
    workerId: number,
    fn: (worker: MockWorkerClient, vars: V) => R,
    vars: V,
  ): Promise<R> => {
    return Promise.resolve(fn(createMockWorkerClient(workerId), vars));
  };

  const manager = Object.assign(workers, {
    tellWorker: options.tellWorker ?? defaultTellWorker,
  });

  return manager as unknown as WorkerManager;
}
