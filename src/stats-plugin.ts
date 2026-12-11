import { createPlugin } from "seyfert";
import type { Client, SeyfertPlugin, UsingClient, WorkerClient } from "seyfert";
import {
  BaseStatsReporter,
  collectProcessStats,
  createClientStatsReporter,
  createProcessSnapshot,
} from "./stats-reporter.js";
import type { StatsPluginOptions, StatsSnapshot } from "./types.js";

class WorkerClientStatsReporter extends BaseStatsReporter {
  private readonly workerClient: WorkerClient;

  constructor(workerClient: WorkerClient, options: Omit<StatsPluginOptions, "enabled" | "name">) {
    super(options);
    this.workerClient = workerClient;
  }

  protected override async collectSnapshot(): Promise<StatsSnapshot> {
    const data = await collectProcessStats(
      {
        workerId: this.workerClient.workerId,
        shards: this.workerClient.shards.values(),
        guilds: this.workerClient.cache?.guilds,
        calculateShardId: (guildId) => this.workerClient.calculateShardId(guildId),
      },
      this.includeGuildIds,
    );
    return createProcessSnapshot(this.workerClient.workerId, data, this.startedAt);
  }
}

function isWorkerClient(client: unknown): client is WorkerClient {
  return (
    typeof client === "object" && client !== null && "workerId" in client && "shards" in client
  );
}

/**
 * Creates a Seyfert plugin that automatically starts reporting stats when the
 * client or worker becomes ready (`BOT_READY` or `WORKER_READY`) and flushes
 * a final snapshot during plugin `teardown()`.
 *
 * @remarks
 * Plugin Mode runs inside the `Client` or `WorkerClient` process and therefore
 * does **not** include `WorkerManager` process metrics (`manager.memory` /
 * `manager.uptime` reflect the current process rather than a separate manager
 * process, and each worker reports its own shards independently). If you want
 * `WorkerManager` process metrics and a single aggregated snapshot across all
 * workers, use `createStatsReporter(manager, options)` instead.
 */
export function createStatsPlugin(options: StatsPluginOptions = {}): SeyfertPlugin {
  const { enabled = true, name = "seyfert-stats", ...reporterOptions } = options;

  let reporter: BaseStatsReporter | null = null;
  let started = false;

  return createPlugin({
    name,
    register(api) {
      if (!enabled) return;

      const startOnce = (_me: unknown, client: UsingClient) => {
        if (started) return;
        started = true;

        if (isWorkerClient(client)) {
          reporter = new WorkerClientStatsReporter(client, reporterOptions);
        } else {
          reporter = createClientStatsReporter(client as unknown as Client, reporterOptions);
        }

        reporter.start();
      };

      api.events.once("BOT_READY", startOnce);
      api.events.once("WORKER_READY", startOnce);
    },
    async teardown() {
      await reporter?.flush();
    },
  });
}
