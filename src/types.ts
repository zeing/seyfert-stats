import type { Client, WorkerManager } from "seyfert";

export type ShardStatus = "ready" | "connecting" | "disconnected";

export interface ShardStats {
  id: number;
  workerId: number;
  status: ShardStatus;
  ping: number;
  guilds: number;
  members: number;
  guildIds?: string[];
}

export interface WorkerStats {
  workerId: number;
  status: "ok" | "timeout" | "error";
  error?: string;
  uptime: number;
  memory: NodeJS.MemoryUsage;
  shards: ShardStats[];
}

export interface StatsSnapshot {
  timestamp: number;
  manager: {
    startedAt: number;
    uptime: number;
    memory: NodeJS.MemoryUsage;
    workerCount: number;
    totalShards: number;
  };
  workers: WorkerStats[];
  shards: ShardStats[];
}

export interface CreateStatsReporterOptions {
  transport?: Transport | Transport[];
  onReport?: (snapshot: StatsSnapshot) => void | Promise<void>;
  onError?: (error: unknown) => void;
  interval?: number;
  workerTimeout?: number;
  includeGuildIds?: boolean;
}

export interface CreateClientStatsReporterOptions {
  transport?: Transport | Transport[];
  onReport?: (snapshot: StatsSnapshot) => void | Promise<void>;
  onError?: (error: unknown) => void;
  interval?: number;
  includeGuildIds?: boolean;
}

export interface StatsPluginOptions extends CreateClientStatsReporterOptions {
  enabled?: boolean;
  name?: string;
}

export interface Transport {
  send(snapshot: StatsSnapshot): Promise<void>;
}

export interface HttpTransportOptions {
  url: string;
  apiKey?: string;
  authHeader?: string;
  authScheme?: string | null;
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>);
  method?: "POST" | "PUT" | "PATCH";
  timeout?: number;
  transform?: (snapshot: StatsSnapshot) => unknown;
  fetch?: typeof fetch;
  onError?: (error: unknown, response?: Response) => void;
}

export type { Client, WorkerManager };
