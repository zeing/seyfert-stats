# @zeing/seyfert-stats

[![npm version](https://img.shields.io/npm/v/@zeing/seyfert-stats.svg)](https://www.npmjs.com/package/@zeing/seyfert-stats)
[![license](https://img.shields.io/github/license/zeing/seyfert-stats.svg)](./LICENSE)

Production-ready stats reporter for **Seyfert v6+** Discord bots. Works with `WorkerManager` (threads/clusters), Seyfert's plugin system (`Client` & `WorkerClient`), and standalone `Client` instances.

- **npm:** https://www.npmjs.com/package/@zeing/seyfert-stats
- **GitHub:** https://github.com/zeing/seyfert-stats

## Features

- **3 Integration Modes** — Manager-aggregated (`createStatsReporter`), Seyfert Plugin (`createStatsPlugin`), and Imperative Client (`createClientStatsReporter`)
- **Manager-Aggregated Reporting** — Collects stats from all workers/shards via `manager.tellWorker()` with per-worker timeout isolation
- **Flexible Transports** — Built-in `httpTransport` with multiple auth styles, custom headers, transform, and timeout
- **Zero External Runtime Deps** — Only peer dependency on `seyfert >=6.0.0`
- **Graceful Shutdown** — `flush()` (or automatic plugin `teardown()`) collects final snapshot before exit
- **Non-Blocking** — Interval timer uses `.unref()` so it never blocks process exit
- **Overlap Protection** — In-flight guard prevents concurrent collection ticks

## Modes Comparison

| Mode                       | Entry Point                                  | Target                                        | Snapshot Scope                                                       | WorkerManager Metrics                        | Lifecycle                                                |
| -------------------------- | -------------------------------------------- | --------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------- |
| **Manager Mode**           | `createStatsReporter(manager, options)`      | `WorkerManager`                               | Single aggregated snapshot across all workers & shards               | **Yes** (`manager.memory`, `manager.uptime`) | Manual (`start()` / `flush()`)                           |
| **Plugin Mode**            | `createStatsPlugin(options)`                 | `Client` or `WorkerClient` (`plugins: [...]`) | Current process (`Client` or individual `WorkerClient` + its shards) | **No** (runs inside client/worker process)   | Automatic (`BOT_READY` / `WORKER_READY` -> `teardown()`) |
| **Imperative Client Mode** | `createClientStatsReporter(client, options)` | Single `Client`                               | Single `Client` process + its shards                                 | **No** (single process)                      | Manual (`start()` / `flush()`)                           |

## Installation

```bash
npm install @zeing/seyfert-stats
# or
bun add @zeing/seyfert-stats
# or
pnpm add @zeing/seyfert-stats
# or
yarn add @zeing/seyfert-stats
```

Peer dependency required:

```bash
npm install seyfert@^6.0.0
```

## Quick Start

### WorkerManager (Threads / Clusters)

```typescript
import { WorkerManager } from "seyfert";
import { createStatsReporter, httpTransport } from "@zeing/seyfert-stats";

const manager = new WorkerManager({
  // your manager config
});

const reporter = createStatsReporter(manager, {
  transport: httpTransport({
    url: "https://api.example.com/stats",
    apiKey: "your-api-key",
  }),
  interval: 60_000, // collect every 60s
  workerTimeout: 5_000, // per-worker timeout
  includeGuildIds: false, // set true to include guild IDs
});

manager.on("ready", () => {
  reporter.start();
});

// Graceful shutdown
process.on("SIGTERM", async () => {
  await reporter.flush();
  process.exit(0);
});
```

### Plugin Mode (`Client` & `WorkerClient`)

Register `createStatsPlugin` in your `Client` or `WorkerClient` `plugins` array. It automatically starts on `BOT_READY` or `WORKER_READY` (whichever fires first, guarded so it only starts once) and flushes a final snapshot when `client.close()` triggers plugin `teardown()`.

```typescript
import { Client } from "seyfert";
import { createStatsPlugin, httpTransport } from "@zeing/seyfert-stats";

const client = new Client({
  plugins: [
    createStatsPlugin({
      transport: httpTransport({
        url: "https://api.example.com/stats",
        apiKey: "your-api-key",
      }),
      interval: 60_000,
      includeGuildIds: false,
      enabled: process.env.NODE_ENV === "production",
    }),
  ],
});

await client.start();

process.on("SIGTERM", async () => {
  await client.close();
  process.exit(0);
});
```

> [!NOTE]
> **Plugin Mode does not include `WorkerManager` process metrics.** Because plugins run inside the `Client` or `WorkerClient` process, `manager.memory` and `manager.uptime` reflect the current client/worker process rather than a separate manager process, and each worker reports its own shards independently. If you want `WorkerManager` process metrics and a single aggregated snapshot across all workers, use **Manager Mode** (`createStatsReporter(manager, options)`) instead.

### Imperative Client Mode (Single `Client`, No `WorkerManager`)

```typescript
import { Client } from "seyfert";
import { createClientStatsReporter, httpTransport } from "@zeing/seyfert-stats";

const client = new Client({/* ... */});

const reporter = createClientStatsReporter(client, {
  transport: httpTransport({
    url: "https://api.example.com/stats",
    apiKey: "your-api-key",
  }),
  interval: 60_000,
  includeGuildIds: false,
});

client.once("ready", () => {
  reporter.start();
});

process.on("SIGTERM", async () => {
  await reporter.flush();
  process.exit(0);
});
```

## httpTransport Auth Examples

### Bearer Token (Default)

```typescript
httpTransport({
  url: "https://api.example.com/stats",
  apiKey: "sk_live_...",
});
// Authorization: Bearer sk_live_...
```

### Custom Header (e.g., `x-api-key`)

```typescript
httpTransport({
  url: "https://api.example.com/stats",
  apiKey: "your-key",
  authHeader: "x-api-key",
});
// x-api-key: Bearer your-key
```

### Raw Key (No Prefix)

```typescript
httpTransport({
  url: "https://api.example.com/stats",
  apiKey: "raw-secret",
  authScheme: null,
});
// Authorization: raw-secret
```

### Custom Headers (Sync or Async)

```typescript
httpTransport({
  url: "https://api.example.com/stats",
  headers: {
    "x-client-version": "1.0.0",
    "x-deployment": "production",
  },
});

// Async headers (e.g., rotating tokens)
httpTransport({
  url: "https://api.example.com/stats",
  headers: async () => ({
    authorization: `Bearer ${await getRotatingToken()}`,
  }),
});
```

### Payload Transform

```typescript
httpTransport({
  url: "https://api.example.com/stats",
  apiKey: "key",
  transform: (snapshot) => ({
    timestamp: snapshot.timestamp,
    guilds: snapshot.manager.totalShards,
    shards: snapshot.shards.map((s) => ({ id: s.id, ping: s.ping })),
  }),
});
```

## Snapshot Schema

```typescript
interface StatsSnapshot {
  timestamp: number;
  manager: {
    startedAt: number;
    uptime: number;
    memory: NodeJS.MemoryUsage; // rss, heapUsed, external, arrayBuffers
    workerCount: number;
    totalShards: number;
  };
  workers: WorkerStats[];
  shards: ShardStats[];
}

interface WorkerStats {
  workerId: number;
  status: "ok" | "timeout" | "error";
  error?: string;
  uptime: number;
  memory: NodeJS.MemoryUsage;
  shards: ShardStats[];
}

interface ShardStats {
  id: number;
  workerId: number;
  status: "ready" | "connecting" | "disconnected";
  ping: number;
  guilds: number;
  members: number;
  guildIds?: string[]; // only when includeGuildIds: true
}
```

## API Reference

### `createStatsReporter(manager, options)`

| Option            | Type                                  | Default  | Description                             |
| ----------------- | ------------------------------------- | -------- | --------------------------------------- |
| `transport`       | `Transport \| Transport[]`            | `[]`     | Transport(s) to send snapshots          |
| `onReport`        | `(snapshot) => void \| Promise<void>` | —        | Called after each successful collection |
| `onError`         | `(error) => void`                     | —        | Called on transport/collection errors   |
| `interval`        | `number`                              | `60_000` | Collection interval (ms)                |
| `workerTimeout`   | `number`                              | `5_000`  | Per-worker `tellWorker` timeout (ms)    |
| `includeGuildIds` | `boolean`                             | `false`  | Include guild IDs in shard stats        |

Returns `StatsReporter` with:

- `start()` — Begin periodic collection
- `stop()` — Stop periodic collection
- `collect()` — Manual one-shot collection
- `flush()` — Stop and collect final snapshot (for shutdown)
- `isRunning()` — Check if interval is active

### `createStatsPlugin(options)`

Creates a Seyfert plugin compatible with both `Client` and `WorkerClient`.

| Option            | Type                                  | Default           | Description                             |
| ----------------- | ------------------------------------- | ----------------- | --------------------------------------- |
| `enabled`         | `boolean`                             | `true`            | Enable or disable plugin registration   |
| `name`            | `string`                              | `'seyfert-stats'` | Seyfert plugin name                     |
| `transport`       | `Transport \| Transport[]`            | `[]`              | Transport(s) to send snapshots          |
| `onReport`        | `(snapshot) => void \| Promise<void>` | —                 | Called after each successful collection |
| `onError`         | `(error) => void`                     | —                 | Called on transport/collection errors   |
| `interval`        | `number`                              | `60_000`          | Collection interval (ms)                |
| `includeGuildIds` | `boolean`                             | `false`           | Include guild IDs in shard stats        |

### `createClientStatsReporter(client, options)`

Same as above but without `workerTimeout` (single process).

### `httpTransport(options)`

| Option       | Type                                 | Default            | Description                     |
| ------------ | ------------------------------------ | ------------------ | ------------------------------- |
| `url`        | `string`                             | **required**       | Destination endpoint            |
| `apiKey`     | `string`                             | —                  | Convenience auth key            |
| `authHeader` | `string`                             | `'authorization'`  | Header name for auth            |
| `authScheme` | `string \| null`                     | `'Bearer'`         | Prefix for apiKey, `null` = raw |
| `headers`    | `Record<string,string> \| () => ...` | `{}`               | Additional headers              |
| `method`     | `'POST' \| 'PUT' \| 'PATCH'`         | `'POST'`           | HTTP method                     |
| `timeout`    | `number`                             | `5_000`            | Request timeout (ms)            |
| `transform`  | `(snapshot) => unknown`              | —                  | Map snapshot to custom payload  |
| `fetch`      | `typeof fetch`                       | `globalThis.fetch` | Custom fetch impl (testing)     |
| `onError`    | `(error, response?) => void`         | —                  | Error hook                      |

## Graceful Shutdown Example

```typescript
import { createStatsReporter, httpTransport } from "@zeing/seyfert-stats";

const reporter = createStatsReporter(manager, {
  transport: httpTransport({
    url: "https://api.example.com/stats",
    apiKey: process.env.STATS_API_KEY!,
    timeout: 10_000,
  }),
  interval: 30_000,
});

manager.on("ready", () => reporter.start());

async function shutdown(signal: string) {
  console.log(`Received ${signal}, flushing stats...`);
  const finalSnapshot = await reporter.flush();
  if (finalSnapshot) {
    console.log("Final snapshot sent:", finalSnapshot.timestamp);
  }
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
```

## Multiple Transports

```typescript
createStatsReporter(manager, {
  transport: [
    httpTransport({ url: "https://primary.example.com/stats", apiKey: "key1" }),
    httpTransport({ url: "https://backup.example.com/stats", apiKey: "key2" }),
  ],
});
```

All transports fire in parallel; failures are isolated via `Promise.allSettled`.

## License

MIT
