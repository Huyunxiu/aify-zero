import {
  createAgentRunner,
  createTimerScheduler,
  JobRegistry,
  SessionLedgerRecorder,
} from "@workspace/agent";
import type {
  McpConnectionHandle,
  McpServerConfig,
  RunnerStartReport,
} from "@workspace/agent";
import type { Database } from "@workspace/db";
import { logger } from "@workspace/shared/logger";

import { createAuthStore } from "./auth-store";
import { createDataPaths, getAppVersion } from "./config";
import { createJobNoticeAdapter } from "./job-notices";
import { parseBotMcpConfig } from "./mcp/effective";
import { createMcpHost } from "./mcp/host";
import { createOutboxChannels, createOutboxDispatcher } from "./outbox";
import { createBotRepository } from "./routers/bot/bot.repository";
import { createBotService, resolveBotForRun } from "./routers/bot/bot.service";
import { createDictRepository } from "./routers/dict/dict.repository";
import { createProjectRepository } from "./routers/project/project.repository";
import { createProjectService } from "./routers/project/project.service";
import { createSettingsService } from "./routers/settings/settings.service";
import { createWorkspaceService } from "./routers/workspace/workspace.service";
import { createSandboxRegistry } from "./sandbox/registry";
import { createSessionHostResolver } from "./session/agent";
import { createSessionDirectoryResolver } from "./session/directories";
import { createSessionHost } from "./session/host";
import { SQLiteStore } from "./storage/sqlite-store";

const SCAN_MS_ENV = "AIFY_TIMER_SCAN_MS";
const SUBAGENT_LIMIT_ENV = "AIFY_SUBAGENT_LIMIT";
const SUBAGENT_TIMEOUT_ENV = "AIFY_SUBAGENT_TIMEOUT_MS";

/** Positive whole number from an environment table; unset or malformed falls back to default. */
const positiveEnv = (
  env: NodeJS.ProcessEnv,
  name: string
): number | undefined => {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    return undefined;
  }

  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

export interface CreateServerRuntimeOptions {
  /** Caller-owned database handle; already opened and migrated when required. */
  readonly db: Database;
  /** Root directory for Bot Homes, Bot Workspaces, and Session directories. */
  readonly dataDir: string;
  /** Optional environment table used for runtime knobs and sandbox adapter selection. */
  readonly env?: NodeJS.ProcessEnv;
  /** Opens one MCP connection; the default uses the real transport. */
  readonly createMcpConnection?: (
    server: McpServerConfig
  ) => McpConnectionHandle;
}

/**
 * Create an isolated server runtime instance owning all stateful subsystems behind `start / stop`.
 *
 * Replaces module-level singletons so multiple runtimes and test suites can run independently
 * in the same process without mutating `process.env` or sharing in-memory state.
 */
export function createServerRuntime(options: CreateServerRuntimeOptions) {
  const env = options.env ?? process.env;
  const paths = createDataPaths(options.dataDir);
  /**
   * The one ledger recorder in this process.
   *
   * It is built beside the runner: the runner knows when a run starts and ends, and the
   * ledger only cares what happened between those two. A session directory that cannot be
   * opened is counted and not thrown, so a run is never interrupted.
   */
  const sessionLedger = new SessionLedgerRecorder({
    dirOf: (sessionId) => paths.getSessionDir(sessionId),
    pid: process.pid,
    appVersion: getAppVersion(),
  });
  const store = new SQLiteStore(options.db);
  const jobs = new JobRegistry();
  const sandboxes = createSandboxRegistry({ env });
  const outboxChannels = createOutboxChannels();

  const botRepo = createBotRepository(options.db);
  const projectRepo = createProjectRepository(options.db);
  const dictRepo = createDictRepository(options.db);
  const projectService = createProjectService(projectRepo);
  const mcpHost = createMcpHost({
    db: options.db,
    ...(options.createMcpConnection === undefined
      ? {}
      : { createConnection: options.createMcpConnection }),
  });
  const authStore = createAuthStore({ db: options.db });

  const settingsService = createSettingsService({
    dict: dictRepo,
    listBotMcpScopes: async () => {
      const rows = await botRepo.listActive();
      return rows.map((row) => parseBotMcpConfig(row.mcp));
    },
    mcpHost,
  });
  const resolveSessionDirectories = createSessionDirectoryResolver({
    bots: botRepo,
    projects: projectService,
    paths,
  });
  const resolveSessionWorkspace = createWorkspaceService({
    store,
    resolveDirectories: resolveSessionDirectories,
    paths,
  });
  const resolveSessionHost = createSessionHostResolver({
    settings: settingsService,
    resolveDirectories: resolveSessionDirectories,
    sandboxes,
    mcpManager: mcpHost.manager,
    paths,
  });

  const subagentLimit = positiveEnv(env, SUBAGENT_LIMIT_ENV);
  const subagentTimeoutMs = positiveEnv(env, SUBAGENT_TIMEOUT_ENV);

  const agentRunner = createAgentRunner({
    store,
    ledger: sessionLedger,
    jobs,
    timers: store,
    outbox: store,
    ...(subagentLimit === undefined ? {} : { subagentLimit }),
    ...(subagentTimeoutMs === undefined ? {} : { subagentTimeoutMs }),
    resolveHost: resolveSessionHost,
  });

  // Deliver job completion notices to the owner inbox and wake idle sessions.
  jobs.setNoticeAdapter(
    createJobNoticeAdapter({
      registry: jobs,
      notices: agentRunner.notices,
      store,
    })
  );

  const scanMs = positiveEnv(env, SCAN_MS_ENV);
  const timerScheduler = createTimerScheduler({
    store,
    wake: (sessionId) => {
      agentRunner.wake(sessionId);
    },
    ...(scanMs === undefined ? {} : { intervalMs: scanMs }),
  });

  const outboxDispatcher = createOutboxDispatcher({
    store,
    channels: outboxChannels,
  });

  const sessionHost = createSessionHost({
    runner: agentRunner,
    store,
    sandboxes,
    findConfiguredModel: (ref) => settingsService.findConfiguredModel(ref),
    resolveBotForRun: (botId) => resolveBotForRun(botRepo, botId),
    findProjectById: (id) => projectRepo.findById(id),
  });

  const botService = createBotService({
    bots: botRepo,
    projects: projectRepo,
    settings: settingsService,
    store,
    sessionHost,
    mcpHost,
    paths,
  });

  let starting: Promise<RunnerStartReport> | undefined;
  let stopping: Promise<void> | undefined;
  let stopped = false;

  const start = async (): Promise<RunnerStartReport> => {
    if (starting !== undefined) {
      return await starting;
    }

    stopped = false;
    stopping = undefined;
    const run = (async () => {
      await botService.ensureDefaultBot();

      const startup = await sessionHost.start();
      if (stopped) {
        return startup;
      }

      if (startup.recovered.length > 0) {
        logger.warn(
          `[startup] settled ${startup.recovered.length} interrupted session(s)`
        );
      }
      if (startup.woken.length > 0) {
        logger.warn(
          `[startup] resumed ${startup.woken.length} queued session(s)`
        );
      }
      for (const failure of startup.failures) {
        logger.warn("[startup] agent runner recovery failed", failure.error);
      }

      timerScheduler.start();
      await outboxDispatcher.start();
      if (stopped) {
        return startup;
      }

      try {
        await authStore.pruneExpired();
      } catch (error) {
        logger.warn("[auth] sign-in session cleanup failed", error);
      }

      return startup;
    })();

    starting = run;
    try {
      return await run;
    } catch (error) {
      if (starting === run) {
        starting = undefined;
      }
      throw error;
    }
  };

  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      stopped = true;
      // Wait for an in-flight `start()` before stopping subsystems so timers/outbox never start after stop.
      if (starting !== undefined) {
        await Promise.allSettled([starting]);
      }
      await Promise.all([timerScheduler.stop(), outboxDispatcher.stop()]);
      // Close the MCP servers even when the drain or the sandbox clear fails.
      // One teardown failure must not leak the other resources.
      try {
        await sessionHost.shutdown();
      } finally {
        // The runner has stopped, so nothing appends any more: flush and close every file.
        sessionLedger.close();
        await mcpHost.close();
      }
      starting = undefined;
    })();

    return stopping;
  };

  return {
    db: options.db,
    dataDir: options.dataDir,
    paths,
    store,
    jobs,
    sandboxes,
    outboxChannels,
    outboxDispatcher,
    timerScheduler,
    agentRunner,
    sessionLedger,
    sessionHost,
    mcpHost,
    authStore,
    botRepo,
    projectRepo,
    botService,
    projectService,
    settingsService,
    resolveSessionDirectories,
    resolveSessionWorkspace,
    resolveSessionHost,
    start,
    stop,
  };
}

export type ServerRuntime = ReturnType<typeof createServerRuntime>;
