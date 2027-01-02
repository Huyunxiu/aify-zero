import path from "node:path";

import type { MCPTransport } from "@ai-sdk/mcp";
import {
  createAgentRunner,
  createAutomationScheduler,
  createTimerScheduler,
  JobRegistry,
  mcpPoolKey,
  PluginHookExtension,
  repoMcpServerIdentity,
  resolveMcpRuntimeMeta,
} from "@workspace/agent";
import type {
  AutomationToolsPort,
  BotToolsPort,
  McpConnectionHandle,
  RunnerStartReport,
  RuntimeMcpServer,
} from "@workspace/agent";
import { generateSpanId, generateTraceId } from "@workspace/agent-client";
import type {
  AllowRule,
  ApprovalJudgeEventPayload,
} from "@workspace/agent-client";
import type { Database } from "@workspace/db";
import { logger } from "@workspace/shared/logger";
import {
  DEFAULT_HOST_VERSION,
  HOST_VERSION_ENV,
  isValidGitCommitSha,
  isValidSemver,
  isValidSemverRange,
} from "@workspace/shared/plugin";

import { createAuthService } from "./auth";
import { createComputerHub } from "./computer/hub";
import { readWorkerBundleDigest } from "./computer/worker-dist.route";
import { createDataPaths } from "./config";
import { ApiError } from "./errors";
import { createJobNoticeAdapter } from "./job-notices";
import { parseBotMcpConfig } from "./mcp/effective";
import { createMcpHost } from "./mcp/host";
import type { MemoryLifecycleEvent } from "./memory/adapter";
import { createMarkdownDreamingAdapter } from "./memory/markdown-dreaming";
import { createBrainAccessService } from "./network/brain-access.service";
import type { BrainAccessServiceDeps } from "./network/brain-access.service";
import { createOutboxChannels, createOutboxDispatcher } from "./outbox";
import { createBuiltInPluginStateRepository } from "./plugin/builtin-plugin-state.repository";
import {
  buildBuiltInRuntimeMcpServer,
  BuiltInPluginRegistry,
  listBuiltInServerConfigSpecs,
} from "./plugin/builtin-plugins";
import { registerArtifactsBuiltInPlugin } from "./plugin/builtin/artifacts";
import { registerDeepSeekToolsBuiltInPlugin } from "./plugin/builtin/deepseek-tools";
import { createPluginCanvasAiService } from "./plugin/canvas/ai-complete.service";
import type { PluginCanvasAiCompleteFn } from "./plugin/canvas/ai-complete.service";
import { createPluginCanvasService } from "./plugin/canvas/canvas-service";
import { PluginModelContextStore } from "./plugin/canvas/model-context-store";
import type { PluginRenderTicketAuthority } from "./plugin/canvas/render-authority";
import { PluginRenderAuthority } from "./plugin/canvas/render-authority";
import { PluginRenderTicketStore } from "./plugin/canvas/render-ticket";
import { PluginToolSnapshotStore } from "./plugin/canvas/snapshot-store";
import { authorizeAndCallCanvasTool } from "./plugin/canvas/tool-authorization";
import { createPluginConfigRepository } from "./plugin/config/plugin-config.repository";
import { createPluginConfigService } from "./plugin/config/plugin-config.service";
import { createPluginDiagnosticsService } from "./plugin/diagnostics.service";
import { createInstallRecordRepository } from "./plugin/install-record.repository";
import { createPluginInstallManager } from "./plugin/installer/install-manager";
import {
  parsePluginMcpServerId,
  pluginMcpServerIdPrefix,
} from "./plugin/mcp-server-id";
import { createPluginService } from "./plugin/plugin.service";
import { createRegistryIndexCache } from "./plugin/registry/registry-index-cache";
import { createRegistrySourceRepository } from "./plugin/registry/registry-source.repository";
import { createRegistryService } from "./plugin/registry/registry.service";
import type {
  GitRunnerPort,
  RegistryFetchFn,
  RuntimeProbePort,
  SkillsClientPort,
} from "./plugin/registry/types";
import { createPluginRevisionLeaseRegistry } from "./plugin/revision-lease";
import { createHostMasterKeyProvider } from "./plugin/secrets/master-key";
import { createSecretManager } from "./plugin/secrets/secret-manager";
import { createSessionPluginResolver } from "./plugin/session-plugins";
import { createWorkspaceTrustRepository } from "./plugin/trust/workspace-trust.repository";
import { createWorkspaceTrustService } from "./plugin/trust/workspace-trust.service";
import { createAutomationToolsPort } from "./routers/automation/automation-tools";
import { createAutomationService } from "./routers/automation/automation.service";
import { createBotToolsPort } from "./routers/bot/bot-tools";
import { createBotRepository } from "./routers/bot/bot.repository";
import {
  createBotService,
  normalizeBotRow,
  resolveBotForRun,
  resolveDelegatableBots,
} from "./routers/bot/bot.service";
import type { LocalComputerProbeFn } from "./routers/computer/computer.probe";
import { createComputerRepository } from "./routers/computer/computer.repository";
import { createComputerService } from "./routers/computer/computer.service";
import type { RemoteComputerClient } from "./routers/computer/computer.service";
import { createDictRepository } from "./routers/dict/dict.repository";
import { createProjectRepository } from "./routers/project/project.repository";
import { createProjectService } from "./routers/project/project.service";
import { createSettingsService } from "./routers/settings/settings.service";
import { createWorkspaceService } from "./routers/workspace/workspace.service";
import { wireHookExtension } from "./runtime-canvas-host";
import type { ServerRuntimeServices } from "./runtime-canvas-host";
import { createSandboxHandleStore } from "./sandbox/handle-store";
import { createSandboxRegistry } from "./sandbox/registry";
import type { SandboxRegistryOptions } from "./sandbox/registry";
import { createSessionDirectoryResolver } from "./session/directories";
import { createSessionHost } from "./session/host";
import {
  createHostAssembly,
  createModelTargetResolver,
} from "./session/host-assembly";
import { createTraceQueryService } from "./session/trace-query";
import { createAllowRuleRepository } from "./storage/allow-rule.repository";
import type { AllowRuleScopeRef } from "./storage/allow-rule.repository";
import { AutomationStore } from "./storage/automation-store";
import { SQLiteDeliverableStore } from "./storage/deliverable-store";
import {
  createSessionEventLog,
  readEventLogSettings,
} from "./storage/event-log";
import { createEventLogCompressor } from "./storage/event-log-compressor";
import type { SessionEventLogBackend } from "./storage/event-log/types";
import { createSessionLocks } from "./storage/session-lock";
import { SQLiteStore } from "./storage/sqlite-store";
import { spawnShellPty } from "./terminal/pty";
import {
  createBotsChangedChannel,
  createDeliverablesChangedChannel,
  createWorkspaceTrustNoticeChannel,
} from "./ws-channel";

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
    server: RuntimeMcpServer
  ) => McpConnectionHandle;
  /** Overrides `AIFY_EVENT_STORE`, so a test names the backend it proves. */
  readonly eventStore?: SessionEventLogBackend;
  /** Overrides `AIFY_EVENT_COMPRESS_IDLE_DAYS`; 0 disables cold compression. */
  readonly compressIdleDays?: number;
  /** Overrides remote Worker command disconnect grace window (default 45s). */
  readonly workerDisconnectGraceMs?: number;
  /** Explicit compiled Worker bundle path (used by tests overriding bundle hash). */
  readonly workerBundlePath?: string;
  /** Override the host home directory containing global skill roots (used by tests). */
  readonly skillHomeDir?: string;
  /** Host application version for Plugin `minHostVersion` checks. */
  readonly hostVersion?: string;
  /** Injectable HTTP fetch used by Registry adapters (tests override for offline replay). */
  readonly registryFetch?: RegistryFetchFn;
  /** Injectable Git transport port used by Registry adapters. */
  readonly registryGit?: GitRunnerPort;
  /** Injectable host runtime probe used by MCP Registry distribution checks. */
  readonly registryRuntimeProbe?: RuntimeProbePort;
  /** Injectable `skills` client port used by `skills.sh` and GitHub Skill adapters. */
  readonly registrySkillsClient?: SkillsClientPort;
  /** Optional secret lookup callback for `${secret.<key>}` Registry headers. */
  readonly registrySecretLookup?: (key: string) => string | undefined;
  /** Host-owned bundle registrations. Tests can inject an in-process fixture here. */
  readonly builtInPlugins?: (registry: BuiltInPluginRegistry) => void;
  /** Injectable completion callback for host-mediated `ui/ai-complete` (used by tests). */
  readonly completeCanvasAi?: PluginCanvasAiCompleteFn;
  /** Optional local Computer capability probe override (used by tests). */
  readonly probeLocalComputer?: LocalComputerProbeFn;
  /** Optional sandbox adapter factory overrides (used by tests). */
  readonly sandboxAdapterFactories?: SandboxRegistryOptions["adapterFactories"];
  /** Optional Remote Computer execution client resolver (WS/SSH transports or test fakes). */
  readonly resolveRemoteComputer?: (
    computerId: string
  ) => RemoteComputerClient | undefined;
  /** Optional overrides for `BrainAccessService` network discovery (used by deterministic tests). */
  readonly brainAccessOverrides?: Pick<
    BrainAccessServiceDeps,
    | "discoverInterfaces"
    | "detectTailscaleServe"
    | "probePort"
    | "isRelayConnected"
  >;
}

/**
 * Create an isolated server runtime instance owning all stateful subsystems behind `start / stop`.
 *
 * Replaces module-level singletons so multiple runtimes and test suites can run independently
 * in the same process without mutating `process.env` or sharing in-memory state.
 */
/** Built-in Plugin registry seams supplied by the host composition root. */

export function createServerRuntime(options: CreateServerRuntimeOptions) {
  const env = options.env ?? process.env;
  const paths = createDataPaths(options.dataDir);
  const trimmedHostVersion = (
    options.hostVersion ?? env[HOST_VERSION_ENV]
  )?.trim();
  const hostVersion =
    trimmedHostVersion === undefined || trimmedHostVersion === ""
      ? DEFAULT_HOST_VERSION
      : trimmedHostVersion;
  if (!isValidSemver(hostVersion)) {
    throw new Error(`Invalid host version "${hostVersion}": expected SemVer.`);
  }
  const eventLogSettings = readEventLogSettings({
    env,
    ...(options.eventStore === undefined
      ? {}
      : { backend: options.eventStore }),
    ...(options.compressIdleDays === undefined
      ? {}
      : { compressIdleDays: options.compressIdleDays }),
  });
  const locks = createSessionLocks();
  const eventLog = createSessionEventLog({
    db: options.db,
    settings: eventLogSettings,
    sessionDirOf: (sessionId) => paths.getSessionDir(sessionId),
    locks,
  });
  const outboxChannels = createOutboxChannels();
  const botsChanged = createBotsChangedChannel();
  const deliverablesChanged = createDeliverablesChangedChannel();
  const workspaceTrustNotices = createWorkspaceTrustNoticeChannel();
  const deliverableStore = new SQLiteDeliverableStore(options.db, paths, {
    onChanged: (event) => deliverablesChanged.emit(event),
  });
  /**
   * The Memory Adapter lifecycle sink, bound after the adapter exists.
   *
   * The store emits neutral session lifecycle events, and the adapter reads
   * from the store, so the composition root binds this holder after it builds
   * the adapter.
   */
  const memoryLifecycle: {
    onEvent?: (event: MemoryLifecycleEvent) => Promise<void> | void;
  } = {};
  const allowRuleRepo = createAllowRuleRepository(options.db);
  const store = new SQLiteStore(options.db, {
    allowRules: allowRuleRepo,
    eventLog,
    locks,
    compressIdleDays: eventLogSettings.compressIdleDays,
    forkDeliverableReferences: (sessionId) =>
      deliverableStore.listForkDeliverableReferences(sessionId),
    onMemoryLifecycleEvent: (event) => memoryLifecycle.onEvent?.(event),
  });
  /** Walk `parentSessionId` to find the root session id for Subagent-owned spans. */
  const resolveRootSessionId = async (sessionId: string): Promise<string> => {
    const visited = new Set<string>([sessionId]);
    let current = sessionId;
    while (true) {
      const row = await store.findSessionRow(current);
      if (!row?.parentSessionId || visited.has(row.parentSessionId)) {
        return current;
      }
      visited.add(row.parentSessionId);
      current = row.parentSessionId;
    }
  };

  const jobs = new JobRegistry();
  const jobSpanIds = new Map<
    string,
    { traceId: string; spanId: string; rootSessionId: string }
  >();
  jobs.events.subscribe({ owners: "all" }, (event) => {
    if (event.type === "registered") {
      const { owner } = event.job;
      if (!owner) {
        return;
      }
      const traceId = generateTraceId();
      const spanId = generateSpanId();
      const entry = { traceId, spanId, rootSessionId: owner };
      jobSpanIds.set(event.job.id, entry);
      const liveBase = {
        traceId,
        spanId,
        parentSpanId: null,
        sessionId: owner,
        rootSessionId: owner,
        kind: "activity.job",
        name: event.job.label || event.job.kind,
        actionCategory: "shell" as const,
        entityKind: "job",
        entityId: event.job.id,
        status: "running" as const,
        startedAt: event.job.startedAt,
        summary: event.job.command ?? event.job.label,
      };
      store.liveSpans.startSpan(liveBase);
      void resolveRootSessionId(owner)
        .then((resolvedRoot) => {
          entry.rootSessionId = resolvedRoot;
          if (resolvedRoot !== owner && jobSpanIds.has(event.job.id)) {
            store.liveSpans.startSpan({
              ...liveBase,
              rootSessionId: resolvedRoot,
            });
          }
        })
        .catch(() => undefined);
      return;
    }

    if (event.type === "settled") {
      const { owner } = event.job;
      const ids = jobSpanIds.get(event.job.id);
      jobSpanIds.delete(event.job.id);
      if (!owner) {
        return;
      }
      const traceId = ids?.traceId ?? generateTraceId();
      const spanId = ids?.spanId ?? generateSpanId();
      store.liveSpans.endSpan(owner, spanId);
      const endedAt = event.job.finishedAt ?? Date.now();
      const status =
        event.job.status === "failed"
          ? "error"
          : event.job.status === "killed"
            ? "canceled"
            : "done";
      void (async () => {
        const rootSessionId =
          ids?.rootSessionId && ids.rootSessionId !== owner
            ? ids.rootSessionId
            : await resolveRootSessionId(owner);
        await store.recordTraceSpan({
          sessionId: owner,
          at: endedAt,
          payload: {
            traceId,
            spanId,
            parentSpanId: null,
            rootSessionId,
            kind: "activity.job",
            name: event.job.label || event.job.kind,
            actionCategory: "shell",
            entityKind: "job",
            entityId: event.job.id,
            status,
            startedAt: event.job.startedAt,
            endedAt,
            durationMs: Math.max(0, endedAt - event.job.startedAt),
            outputBytes: event.job.output.total,
            summary: event.job.command ?? event.job.label,
            ...(status === "error" && event.job.detail
              ? { errorText: event.job.detail }
              : {}),
            attrs: {
              jobKind: event.job.kind,
              settleCause: event.cause,
              ...(event.job.detail ? { detail: event.job.detail } : {}),
            },
          },
        });
      })().catch((error: unknown) => {
        logger.warn("[trace] failed to persist background job span", error);
      });
    }
  });
  const sandboxHandleStore = createSandboxHandleStore(options.db);
  const computerRepo = createComputerRepository(options.db);
  const computerSandboxEvict: { evict?: (computerId: string) => void } = {};
  const brainEndpointsPush: {
    broadcast?: (
      payload: Parameters<
        NonNullable<BrainAccessServiceDeps["onEndpointsChanged"]>
      >[0]
    ) => Promise<void>;
  } = {};
  const brainAccess = createBrainAccessService({
    identityPath: paths.getBrainIdentityPath(),
    networkAccessPath: paths.getNetworkAccessPath(),
    env,
    ...options.brainAccessOverrides,
    onEndpointsChanged: async (payload) => {
      await brainEndpointsPush.broadcast?.(payload);
    },
  });
  const computerHub = createComputerHub({
    computers: computerRepo,
    ...(options.workerDisconnectGraceMs === undefined
      ? {}
      : { disconnectGraceMs: options.workerDisconnectGraceMs }),
    onComputerDisconnected: (computerId) => {
      computerSandboxEvict.evict?.(computerId);
    },
    getBrainEndpointsPayload: () => brainAccess.getWorkerEndpointsPayload(),
  });
  brainEndpointsPush.broadcast = (payload) =>
    computerHub.broadcastEndpoints(payload);
  const resolveActiveRemoteComputer = (
    computerId: string
  ): RemoteComputerClient | undefined =>
    options.resolveRemoteComputer?.(computerId) ??
    computerHub.getClient(computerId);

  const sandboxes = createSandboxRegistry({
    env,
    handleStore: sandboxHandleStore,
    spawnPty: spawnShellPty,
    ...(options.sandboxAdapterFactories === undefined
      ? {}
      : { adapterFactories: options.sandboxAdapterFactories }),
    resolveRemoteAdapter: (computerId, tier, image) =>
      resolveActiveRemoteComputer(computerId)?.resolveAdapter(tier, image),
  });
  computerSandboxEvict.evict = (computerId) => {
    sandboxes.evictByComputer(computerId);
  };
  /**
   * The Bot management port, bound after the Bot service exists.
   *
   * The adapter needs the Bot service, and the Bot service needs the session
   * host, which needs this resolver. A run reads the port when it starts, so a
   * late binding closes the cycle without a second composition root.
   */
  const botTools: { port?: BotToolsPort } = {};
  /**
   * The Automation management port, bound after the store exists.
   *
   * The tools read it when a run assembles, which is after the binding.
   */
  const automationTools: { port?: AutomationToolsPort } = {};
  /** Late-bound session busy check used by Computer delete active-session guards. */
  const computerSessionCheck: { isBusy?: (sessionId: string) => boolean } = {};

  const botRepo = createBotRepository(options.db, allowRuleRepo);
  const computerService = createComputerService({
    computers: computerRepo,
    ...(options.probeLocalComputer === undefined
      ? {}
      : { probeLocal: options.probeLocalComputer }),
    resolveRemoteComputer: resolveActiveRemoteComputer,
    getWorkerRuntimeInfo: (computerId) =>
      computerHub.getWorkerRuntimeInfo(computerId),
    getServerBundleSha256: () =>
      readWorkerBundleDigest(env, options.workerBundlePath),
    triggerWorkerUpdate: (computerId, targetSha256) =>
      computerHub.triggerWorkerUpdate(computerId, targetSha256),
    onDisconnectComputer: (computerId, code, reason) => {
      computerHub.disconnect(computerId, code, reason);
      sandboxes.evictByComputer(computerId);
    },
    findBusySessionForComputer: async (computerId) => {
      const sessions =
        await computerRepo.listNonDeletedSessionsForComputer(computerId);
      for (const session of sessions) {
        if (
          computerSessionCheck.isBusy?.(session.id) === true ||
          session.activeStreamId !== null ||
          session.status === "running" ||
          session.status === "wait_review"
        ) {
          return session.id;
        }
      }
      return null;
    },
  });
  const projectRepo = createProjectRepository(options.db, allowRuleRepo);
  const dictRepo = createDictRepository(options.db);
  const projectService = createProjectService(projectRepo);
  const masterKeyProvider = createHostMasterKeyProvider({
    dataDir: options.dataDir,
    env,
  });
  const secretManager = createSecretManager({
    db: options.db,
    masterKeyProvider,
    env,
  });
  const pluginRevisionLeases = createPluginRevisionLeaseRegistry();
  const pluginLaunchGate: {
    verifyBeforeLaunch?: (
      installId: string,
      launchTarget: string
    ) => Promise<
      { readonly ok: true } | { readonly ok: false; readonly reason: string }
    >;
  } = {};
  const inProcessTransports = new Map<string, () => MCPTransport>();
  const hookInstances = new Map<string, PluginHookExtension>();
  const mcpHost = createMcpHost({
    db: options.db,
    allowRules: allowRuleRepo,
    redactText: (text) => secretManager.redactKnownSecrets(text),
    createInProcessTransport: (server) => {
      const key = server.runtime?.inProcessTransportKey;
      if (key === undefined) {
        return;
      }
      return inProcessTransports.get(key)?.();
    },
    beforeConnect: async (server) => {
      if (server.transport.type !== "stdio") {
        return;
      }
      const parsed = parsePluginMcpServerId(server.id);
      if (
        parsed === null ||
        pluginLaunchGate.verifyBeforeLaunch === undefined
      ) {
        return;
      }
      const check = await pluginLaunchGate.verifyBeforeLaunch(
        parsed.installId,
        `mcp:${parsed.serverKey}`
      );
      if (!check.ok) {
        throw new ApiError("PLUGIN_QUARANTINED", {
          message: `Quarantined Plugin MCP Server "${server.name}" blocked before launch: ${check.reason}`,
          data: {
            installId: parsed.installId,
            canonicalId:
              resolveMcpRuntimeMeta(server).canonicalId ?? server.name,
            reason: check.reason,
          },
        });
      }
    },
    ...(options.createMcpConnection === undefined
      ? {}
      : { createConnection: options.createMcpConnection }),
  });
  const installRecordRepo = createInstallRecordRepository(options.db);
  const pluginConfigRepo = createPluginConfigRepository(options.db);
  const pluginConfigService = createPluginConfigService({
    configRepo: pluginConfigRepo,
    secrets: secretManager,
  });
  const runtimePluginCallbacks: {
    removeFromAllBots?: (installIds: readonly string[]) => Promise<void>;
    assignToBots?: (
      installId: string,
      botIds: readonly string[]
    ) => Promise<void>;
    listDirectExposureMcpIds?: () => Promise<readonly string[]>;
    pruneDirectExposureMcpIds?: (
      installIds: readonly string[]
    ) => Promise<void>;
  } = {};
  const pluginService = createPluginService({
    repo: installRecordRepo,
    paths,
    mcpHost,
    configService: pluginConfigService,
    listDirectExposureMcpIds: async () =>
      (await runtimePluginCallbacks.listDirectExposureMcpIds?.()) ?? [],
    revisionLeases: pluginRevisionLeases,
    onRecordsEvicted: async (evicted) => {
      const installIds = evicted.map((e) => e.installId);
      await Promise.all([
        ...evicted.map((e) =>
          pluginConfigService.deleteByCanonicalId(e.canonicalId)
        ),
        runtimePluginCallbacks.removeFromAllBots?.(installIds),
        runtimePluginCallbacks.pruneDirectExposureMcpIds?.(installIds),
        projectRepo.removePluginsFromAllProjects(installIds),
      ]);
    },
    currentHostVersion: hostVersion,
  });
  const builtInPluginStateRepo = createBuiltInPluginStateRepository(options.db);
  const builtInPlugins = new BuiltInPluginRegistry();
  registerArtifactsBuiltInPlugin(
    builtInPlugins,
    path.join(options.dataDir, "plugin-data", "builtin-artifacts"),
    env
  );
  registerDeepSeekToolsBuiltInPlugin(
    builtInPlugins,
    path.join(options.dataDir, "plugin-data", "builtin-deepseek-tools"),
    env
  );
  options.builtInPlugins?.(builtInPlugins);
  const pluginToolSnapshots = new PluginToolSnapshotStore();
  const pluginModelContext = new PluginModelContextStore();
  const pluginRenderTickets = new PluginRenderTicketStore();
  const pluginRenderAuthority = new PluginRenderAuthority();
  const pluginCanvasService = createPluginCanvasService({
    pluginService,
    builtInPlugins,
    snapshots: pluginToolSnapshots,
    modelContext: pluginModelContext,
    tickets: pluginRenderTickets,
    resolveSessionScope: async (sessionId) => {
      const session = await store.getSessionById(sessionId);
      if (!session) {
        return null;
      }
      const botRow = await botRepo.findRowById(session.botId);
      if (!botRow) {
        return null;
      }
      const bot = normalizeBotRow(botRow);
      return {
        botId: bot.id,
        botPlugins: bot.plugins,
      };
    },
    callAuthorizedTool: async (callInput) => {
      const resolveSessionBundle = async (sessionId: string) => {
        const session = await store.getSessionById(sessionId);
        if (!session) {
          return null;
        }
        const botRow = await botRepo.findRowById(session.botId);
        if (!botRow) {
          return null;
        }
        const bot = normalizeBotRow(botRow);
        const dirs = await resolveSessionDirectories({
          botId: bot.id,
          ...(session.projectId === null
            ? {}
            : { projectId: session.projectId }),
        });
        const resolved = await sessionPluginResolver.resolveForSession({
          sessionId,
          botId: bot.id,
          botPlugins: bot.plugins,
          sessionKind: session.kind,
          ...(session.projectId === null
            ? {}
            : { projectId: session.projectId }),
        });
        return { session, bot, dirs, resolved };
      };

      const buildHookExtension = async (sessionId: string) => {
        const bundle = await resolveSessionBundle(sessionId);
        if (!bundle || bundle.resolved.pluginHooks.length === 0) {
          return null;
        }
        const existing = hookInstances.get(sessionId);
        if (existing) {
          return existing;
        }
        const ext = new PluginHookExtension({
          entries: bundle.resolved.pluginHooks,
          isEnabled: async () => {
            const settings = await settingsService.getUserSettings();
            return settings.pluginHooksEnabled;
          },
          verifyBeforeLaunch: async (entry) =>
            entry.installId === undefined
              ? { ok: true }
              : await pluginService.verifyBeforeSubprocessLaunch(
                  entry.installId,
                  entry.hookKey
                ),
          ...(bundle.resolved.activeSecretValues.length > 0
            ? {
                redactText: (text: string) =>
                  bundle.resolved.redactor.redact(text),
              }
            : {}),
        });
        const sandbox = await sandboxes.acquire({
          sessionId,
          projectDirs: bundle.dirs.projectDirs,
          sessionDir: paths.getSessionDir(sessionId),
          sandbox: bundle.bot.sandbox,
          env: bundle.bot.env,
        });
        wireHookExtension(ext, {
          environment: {
            sandbox,
            sessionId,
            sessionDir: paths.getSessionDir(sessionId),
            projectDirs: [...bundle.dirs.projectDirs],
            primaryProjectDir:
              bundle.dirs.projectDirs[0] ?? paths.getSessionDir(sessionId),
          },
          approvalPolicy: bundle.session.approvalPolicy,
        });
        hookInstances.set(sessionId, ext);
        return ext;
      };

      const builtInDef = builtInPlugins.get(callInput.canonicalId);
      const serverKey = callInput.serverKey ?? "main";
      const hasInProcessServer = Boolean(
        builtInDef?.inProcessServers?.[serverKey]
      );
      const builtInServer = hasInProcessServer
        ? await ensureBuiltInMcpServer(
            callInput.canonicalId,
            serverKey,
            callInput.sessionId
          )
        : undefined;
      if (hasInProcessServer && !builtInServer) {
        throw new Error(
          `Built-in MCP server "${serverKey}" for "${callInput.canonicalId}" is not available for this session.`
        );
      }
      const scope = builtInServer
        ? { poolKeys: new Set([mcpPoolKey(builtInServer)]) }
        : undefined;

      return await authorizeAndCallCanvasTool(
        {
          mcpManager: mcpHost.manager,
          getSession: async (id) => await store.getSessionById(id),
          loadAllowRules,
          isBuiltInToolAutoApproved: (canonicalId, srvKey, toolName) =>
            builtInPlugins
              .get(canonicalId)
              ?.inProcessServers?.[
                srvKey ?? "main"
              ]?.autoApproveTools?.includes(toolName) ?? false,
          getRedactor: async (id) => {
            const bundle = await resolveSessionBundle(id);
            if (!bundle || bundle.resolved.activeSecretValues.length === 0) {
              return;
            }
            return (text: string) => bundle.resolved.redactor.redact(text);
          },
          hooks: {
            runPreToolUse: async ({ sessionId, toolName, toolInput }) => {
              if (!sessionId || sessionId === "standalone-page") {
                return { decision: "allow" };
              }
              const bundle = await resolveSessionBundle(sessionId);
              if (!bundle) {
                return {
                  decision: "deny",
                  reason: `Session "${sessionId}" not found.`,
                };
              }
              if (bundle.resolved.pluginHooks.length === 0) {
                return { decision: "allow" };
              }
              const hook = await buildHookExtension(sessionId);
              if (!hook) {
                // No Plugin Hooks are configured, so no hook decides this call.
                return null;
              }
              const res = await hook.callPreToolUse({
                sessionId,
                toolName,
                input: toolInput,
              });
              if (res?.decision === "deny") {
                return {
                  decision: "deny",
                  ...(res.reason === undefined ? {} : { reason: res.reason }),
                };
              }
              return res?.decision === "ask"
                ? {
                    decision: "deny",
                    reason:
                      res.reason ??
                      "A Plugin Hook requires Operator approval, which is unavailable in a canvas call.",
                  }
                : { decision: "allow" };
            },
            runPostToolUse: async ({
              sessionId,
              toolName,
              toolInput,
              output,
              isError,
            }) => {
              if (!sessionId || sessionId === "standalone-page") {
                return;
              }
              const hook = await buildHookExtension(sessionId);
              if (!hook) {
                return;
              }
              await hook.callPost({
                sessionId,
                toolName,
                input: toolInput,
                output,
                outcome: isError ? "error" : "result",
                messages: [],
                durationMs: 0,
              });
            },
          },
        },
        scope === undefined ? callInput : { ...callInput, scope }
      );
    },
  });
  const pluginCanvasAiService = createPluginCanvasAiService({
    canvasService: pluginCanvasService,
    ...(options.completeCanvasAi === undefined
      ? {}
      : { completeOverride: options.completeCanvasAi }),
    resolveSessionModel: async (sessionId) => {
      const session = await store.getSessionById(sessionId);
      if (!session) {
        return null;
      }
      const settings = await settingsService.getUserSettings();
      const botRow = await botRepo.findRowById(session.botId);
      const bot = botRow ? normalizeBotRow(botRow) : null;
      const candidate = bot?.defaultModel ?? settings.defaultModel;
      if (!candidate) {
        return null;
      }
      const targetResolver = createModelTargetResolver(settings);
      if (!targetResolver(candidate) && !options.completeCanvasAi) {
        return null;
      }
      return { modelRef: candidate, targetResolver };
    },
  });
  pluginLaunchGate.verifyBeforeLaunch = (installId, launchTarget) =>
    pluginService.verifyBeforeSubprocessLaunch(installId, launchTarget);
  const registrySourceRepo = createRegistrySourceRepository(options.db);
  const registryCache = createRegistryIndexCache({
    cacheDir: paths.getRegistryCacheDir(),
  });
  const registryService = createRegistryService({
    repo: registrySourceRepo,
    cache: registryCache,
    env,
    ...(options.registryFetch === undefined
      ? {}
      : { fetch: options.registryFetch }),
    ...(options.registryGit === undefined ? {} : { git: options.registryGit }),
    ...(options.registryRuntimeProbe === undefined
      ? {}
      : { runtimeProbe: options.registryRuntimeProbe }),
    ...(options.registrySkillsClient === undefined
      ? {}
      : { skillsClient: options.registrySkillsClient }),
    ...(options.registrySecretLookup === undefined
      ? {}
      : { secretLookup: options.registrySecretLookup }),
  });
  const pluginInstallManager = createPluginInstallManager({
    repo: installRecordRepo,
    paths,
    registryService,
    pluginService,
    revisionLeases: pluginRevisionLeases,
    assignPluginToBots: async (installId, botIds) => {
      await runtimePluginCallbacks.assignToBots?.(installId, botIds);
    },
    listHostMcpNames: async () => {
      const settings = await settingsService.getUserSettings();
      return settings.mcpServers.map((s) => s.name);
    },
    listTrustedProjectRanges: async () => {
      const allProjects = await projectRepo.list();
      const ranges: {
        readonly projectId: string;
        readonly projectName: string;
        readonly primaryDir: string;
        readonly canonicalId: string;
        readonly declaredRange?: string;
      }[] = [];
      for (const project of allProjects) {
        try {
          const trust = await workspaceTrustService.inspectProject(project.id);
          if (trust.effectiveState !== "trusted") {
            continue;
          }
          for (const ext of trust.summary.externalItems) {
            ranges.push({
              projectId: project.id,
              projectName: project.name,
              primaryDir: project.primaryDir,
              canonicalId: ext.canonicalId,
              ...(ext.version === undefined
                ? {}
                : { declaredRange: ext.version }),
            });
          }
        } catch {
          // Ignore malformed or unreachable project directories during upgrade preflight.
        }
      }
      return ranges;
    },
    listStoredConfigKeys: (canonicalId) =>
      pluginConfigService.listStoredKeysByCanonicalId(canonicalId),
    currentHostVersion: hostVersion,
  });
  const workspaceTrustRepo = createWorkspaceTrustRepository(options.db);
  const workspaceTrustService = createWorkspaceTrustService({
    trustRepo: workspaceTrustRepo,
    projects: projectRepo,
    installRecords: installRecordRepo,
    registrySources: registrySourceRepo,
    paths,
    getPluginManifestSchema: (canonicalId) =>
      pluginService.getManifestSchema(canonicalId) ??
      builtInPlugins.get(canonicalId)?.manifest.config,
    currentHostVersion: hostVersion,
    installExternalItem: async ({
      canonicalId,
      version,
      registry,
      projectRegistries,
    }) => {
      const pin =
        version === undefined
          ? undefined
          : isValidGitCommitSha(version)
            ? { commitSha: version }
            : isValidSemver(version)
              ? { version }
              : isValidSemverRange(version)
                ? { range: version }
                : { version };
      await pluginInstallManager.install({
        item: {
          canonicalId,
          kind: "plugin",
          ...(registry === undefined ? {} : { namespace: registry }),
        },
        // Project-declared installs stay scoped to Projects that declare them; never leak globally to Default Bot.
        defaultForAllBots: false,
        ...(pin === undefined ? {} : { pin }),
        ...(projectRegistries.size === 0
          ? {}
          : { ephemeralRegistries: projectRegistries }),
      });
    },
    onTrustFingerprintChanged: async ({ projectId, repoLocalPlugins }) => {
      for (const local of repoLocalPlugins) {
        for (const server of local.mcpServers) {
          await allowRuleRepo.invalidateMcpByIdentity({
            serverIdentity: repoMcpServerIdentity(
              local.canonicalId,
              server.serverKey
            ),
            scopeFilter: { scope: "project", scopeId: projectId },
          });
        }
      }
    },
    onSafeModeDowngrade: async (notice) => {
      workspaceTrustNotices.emit(notice);
      try {
        await store.appendSessionEvent({
          sessionId: notice.sessionId,
          event: {
            type: "workspace.trust.safe_mode",
            at: Date.now(),
            payload: notice,
          },
        });
      } catch (error) {
        logger.warn(
          `[workspace-trust] failed to record safe-mode event for session ${notice.sessionId}`,
          error
        );
      }
    },
  });
  const sessionPluginResolver = createSessionPluginResolver({
    pluginService,
    configService: pluginConfigService,
    trustService: workspaceTrustService,
    projects: projectRepo,
    builtInPlugins,
    listAncestorSessionIds: (sessionId) =>
      store.listAncestorSessionIds(sessionId),
    registerInProcessTransport: (key, factory) => {
      inProcessTransports.set(key, factory);
    },
    listDirectExposureMcpIds: async () =>
      (await runtimePluginCallbacks.listDirectExposureMcpIds?.()) ?? [],
  });
  const auth = createAuthService({
    dataDir: options.dataDir,
    db: options.db,
    env,
  });

  const settingsService = createSettingsService({
    dict: dictRepo,
    listBotMcpScopes: async () => {
      const rows = await botRepo.listActive();
      return rows.map((row) => parseBotMcpConfig(row.mcp));
    },
    mcpHost,
    onDirectExposureChanged: async () => {
      await pluginService.reconcileMcp();
    },
  });
  runtimePluginCallbacks.listDirectExposureMcpIds = async () => {
    const settings = await settingsService.getUserSettings();
    return settings.directExposureMcpIds;
  };
  runtimePluginCallbacks.pruneDirectExposureMcpIds = async (installIds) => {
    if (installIds.length === 0) {
      return;
    }
    const prefixes = installIds.map((id) => pluginMcpServerIdPrefix(id));
    await settingsService.mutateUserSettings(
      (current) => {
        const next = current.directExposureMcpIds.filter(
          (entry) => !prefixes.some((prefix) => entry.startsWith(prefix))
        );
        if (next.length === current.directExposureMcpIds.length) {
          return {};
        }
        return { directExposureMcpIds: next };
      },
      // Caller (`evictRecordsUnlocked`) already holds the plugin serialization lock and reconciles right after.
      { skipDirectExposureCallback: true }
    );
  };
  const resolveSessionDirectories = createSessionDirectoryResolver({
    bots: botRepo,
    projects: projectService,
    paths,
  });
  const pluginDiagnosticsService = createPluginDiagnosticsService({
    pluginService,
    builtInPlugins,
    configService: pluginConfigService,
    mcpHost,
    settings: settingsService,
    resolveDirectories: resolveSessionDirectories,
    sessionPluginResolver,
    projects: projectRepo,
    store,
    ...(options.skillHomeDir === undefined
      ? {}
      : { skillHomeDir: options.skillHomeDir }),
  });
  const resolveSessionWorkspace = createWorkspaceService({
    store,
    resolveDirectories: resolveSessionDirectories,
    resolveComputerForRun: (computerId) =>
      computerService.resolveComputerForRun(computerId),
    sandboxes,
    paths,
  });
  const loadAllowRules = async (input: {
    sessionId?: string;
    botId: string;
    projectId?: string;
  }): Promise<AllowRule[]> => {
    const scopes: AllowRuleScopeRef[] = [];
    if (input.sessionId !== undefined) {
      scopes.push({ scope: "session", scopeId: input.sessionId });
    }
    if (input.projectId !== undefined) {
      scopes.push({ scope: "project", scopeId: input.projectId });
    } else {
      scopes.push({ scope: "bot", scopeId: input.botId });
    }
    return await allowRuleRepo.listForScopes(scopes);
  };
  const onJudgeEvent = async (
    sessionId: string,
    payload: ApprovalJudgeEventPayload
  ): Promise<void> => {
    await store.appendSessionEvent({
      sessionId,
      event: {
        type: "approval.judge",
        at: Date.now(),
        payload,
      },
    });
  };
  const memoryAdapter = createMarkdownDreamingAdapter({
    db: options.db,
    paths,
    bots: botRepo,
    projects: projectRepo,
    settings: settingsService,
    store,
    runner: {
      runDreaming: (input) => agentRunner.runDreaming(input),
    },
  });
  memoryLifecycle.onEvent = (event) => memoryAdapter.onLifecycleEvent(event);
  const traceQueryService = createTraceQueryService({
    db: options.db,
    store,
    paths,
    memoryAdapter,
    pluginModelContext,
    resolveDelegatedBotLabel: async (botId) => {
      const row = await botRepo.findRowById(botId);
      if (row === null) {
        return null;
      }
      const bot = normalizeBotRow(row);
      return { name: bot.name, avatarPath: bot.avatarPath };
    },
  });
  const { resolveSessionHost, resolveSubagentHost } = createHostAssembly({
    bots: botRepo,
    resolveComputerForRun: (computerId) =>
      computerService.resolveComputerForRun(computerId),
    settings: settingsService,
    resolveDirectories: resolveSessionDirectories,
    sandboxes,
    mcpManager: mcpHost.manager,
    paths,
    memoryAdapter,
    plugins: pluginService,
    resolveSessionPlugins: (input) =>
      sessionPluginResolver.resolveForSession(input),
    revisionLeases: pluginRevisionLeases,
    verifyPluginBeforeLaunch: (installId, launchTarget) =>
      pluginService.verifyBeforeSubprocessLaunch(installId, launchTarget),
    deliverables: deliverableStore,
    pluginCanvas: pluginCanvasService,
    env,
    ...(options.skillHomeDir === undefined
      ? {}
      : { skillHomeDir: options.skillHomeDir }),
    sessionMetaOf: async (sessionId) => {
      const session = await store.getSessionById(sessionId);
      if (session === null) {
        return { kind: "side" };
      }
      return {
        kind: session.kind,
        ...(session.parentSessionId === null
          ? {}
          : { parentSessionId: session.parentSessionId }),
        ...(session.automationId === null
          ? {}
          : { automationId: session.automationId }),
        approvalPolicy: session.approvalPolicy,
        computerId: session.computerId,
      };
    },
    automationRunGuardOf: async (automationId) => {
      const row = await automationStore.get(automationId);
      return row?.runGuard ?? null;
    },
    resolveDelegatableBots: (botId) => resolveDelegatableBots(botRepo, botId),
    botTools: () => botTools.port,
    automationTools: () => automationTools.port,
    loadAllowRules,
    onJudgeEvent,
    traceSink: {
      startLiveSpan: (span) => store.liveSpans.startSpan(span),
      endLiveSpan: (sessionId, spanId) =>
        store.liveSpans.endSpan(sessionId, spanId),
      recordSpan: async (input) => {
        store.liveSpans.endSpan(input.sessionId, input.payload.spanId);
        if (
          (input.payload.kind === "approval.wait" ||
            input.payload.kind === "tool") &&
          input.payload.entityId !== undefined
        ) {
          store.liveSpans.endMatching({
            sessionId: input.sessionId,
            kind: input.payload.kind,
            entityId: input.payload.entityId,
          });
        }
        await store.recordTraceSpan(input);
      },
    },
    traceQuery: traceQueryService,
  });
  /**
   * A Delegated Bot's display facts, for Activity rows and Completion Notices.
   *
   * A soft-deleted Bot still answers: its finished Subagent transcripts keep the
   * name and the face of the Bot that did the work.
   */
  const resolveDelegatedBotLabel = async (
    botId: string
  ): Promise<{ name: string; avatarPath: string | null } | null> => {
    const row = await botRepo.findRowById(botId);
    if (row === null) {
      return null;
    }
    const bot = normalizeBotRow(row);
    return { name: bot.name, avatarPath: bot.avatarPath };
  };

  const subagentLimit = positiveEnv(env, SUBAGENT_LIMIT_ENV);
  const subagentTimeoutMs = positiveEnv(env, SUBAGENT_TIMEOUT_ENV);

  const agentRunner = createAgentRunner({
    store,
    jobs,
    timers: store,
    outbox: store,
    deliverables: deliverableStore,
    ...(subagentLimit === undefined ? {} : { subagentLimit }),
    ...(subagentTimeoutMs === undefined ? {} : { subagentTimeoutMs }),
    resolveHost: resolveSessionHost,
    resolveSubagentHost,
    resolveDelegatedBotLabel,
    onPreCompact: (sessionId) => {
      void Promise.resolve(
        memoryAdapter.onLifecycleEvent({
          type: "session.pre_compact",
          sessionId,
        })
      ).catch((error: unknown) => {
        logger.warn(
          `[memory] failed to queue pre-compact dreaming for ${sessionId}`,
          error
        );
      });
    },
  });

  // Deliver job completion notices to the owner inbox and wake idle sessions.
  jobs.setNoticeAdapter(
    createJobNoticeAdapter({
      registry: jobs,
      notices: agentRunner.notices,
      store,
    })
  );

  /**
   * Recurring work of one Bot (ADR 0031).
   *
   * It owns the rules, the firing transaction, and the run sessions. Its two
   * reads are the Bot defaults and the user's Time Zone, and both are services
   * that exist by the time a firing runs.
   */
  const automationStore = new AutomationStore({
    db: options.db,
    resolveBot: async (botId) => await resolveBotForRun(botRepo, botId),
    resolveTimeZone: async () => await settingsService.resolveTimeZone(),
  });

  const scanMs = positiveEnv(env, SCAN_MS_ENV);
  const timerScheduler = createTimerScheduler({
    store,
    wake: (sessionId) => {
      agentRunner.wake(sessionId);
    },
    onFired: (fired) => {
      agentRunner.notifyTimersFired(fired);
      for (const timer of fired) {
        void (async () => {
          const rootSessionId = await resolveRootSessionId(timer.sessionId);
          await store.recordTraceSpan({
            sessionId: timer.sessionId,
            at: timer.firedAt,
            payload: {
              traceId: generateTraceId(),
              spanId: generateSpanId(),
              parentSpanId: null,
              rootSessionId,
              kind: "activity.timer",
              name: "timer-fired",
              actionCategory: "automation",
              entityKind: "timer",
              entityId: timer.id,
              status: "done",
              startedAt: timer.createdAt,
              endedAt: timer.firedAt,
              durationMs: Math.max(0, timer.firedAt - timer.createdAt),
              summary: timer.note,
              attrs: {
                dueAt: timer.dueAt,
                toolCallId: timer.toolCallId,
              },
            },
          });
        })().catch((error: unknown) => {
          logger.warn("[trace] failed to persist timer span", error);
        });
      }
    },
    ...(scanMs === undefined ? {} : { intervalMs: scanMs }),
  });

  const automationScheduler = createAutomationScheduler({
    store: automationStore,
    wake: (sessionId) => {
      agentRunner.wake(sessionId);
    },
    ...(scanMs === undefined ? {} : { intervalMs: scanMs }),
  });

  const outboxDispatcher = createOutboxDispatcher({
    store,
    channels: outboxChannels,
  });

  const eventLogCompressor = createEventLogCompressor({ store });

  const sessionHost = createSessionHost({
    runner: agentRunner,
    store,
    sandboxes,
    findConfiguredModel: (ref) => settingsService.findConfiguredModel(ref),
    resolveBotForRun: (botId) => resolveBotForRun(botRepo, botId),
    findProjectById: (id) => projectRepo.findById(id),
    resolveComputerForRun: (computerId) =>
      computerService.resolveComputerForRun(computerId),
    addProjectAllowRule: (projectId, rule) =>
      projectRepo.addAllowRule(projectId, rule),
    addBotAllowRule: async (botId, rule) => {
      await botRepo.addAllowRule(botId, rule);
      botsChanged.emit({ action: "updated", botId });
    },
    onSessionDeleted: (sessionId) => {
      store.liveSpans.clearSession(sessionId);
      pluginCanvasService.deleteSession(sessionId);
      pluginCanvasAiService.deleteSession(sessionId);
      pluginRenderAuthority.deleteSession(sessionId);
    },
  });
  computerSessionCheck.isBusy = (sessionId) =>
    sessionHost.isSessionBusy(sessionId);

  const botService = createBotService({
    bots: botRepo,
    computers: computerRepo,
    settings: settingsService,
    store,
    sessionHost,
    mcpHost,
    paths,
    ...(options.skillHomeDir === undefined
      ? {}
      : { skillHomeDir: options.skillHomeDir }),
    onBotDeleted: async (botId) => {
      await Promise.all([
        pluginConfigService.deleteByScope({ scope: "bot", scopeId: botId }),
        allowRuleRepo.deleteByScope("bot", botId),
        mcpHost.deleteScopeCredentials("bot", botId),
      ]);
    },
    notifyBotsChanged: (data) => {
      botsChanged.emit(data);
    },
  });
  runtimePluginCallbacks.removeFromAllBots =
    botService.removePluginsFromAllBots;
  runtimePluginCallbacks.assignToBots = botService.assignPluginToBots;

  const automationService = createAutomationService({
    store: automationStore,
    sessionHost,
  });

  botTools.port = createBotToolsPort({
    bots: botService,
    projects: projectRepo,
    settings: settingsService,
  });

  automationTools.port = createAutomationToolsPort({
    store: automationStore,
    projects: projectRepo,
    computers: computerRepo,
    settings: settingsService,
    deleteAutomation: automationService.deleteAutomation,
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
      await brainAccess.init();
      await computerRepo.resetOnlineWsComputersToOffline();
      await computerService.ensureLocalComputer();
      await botService.ensureDefaultBot();

      // The index is derived: a failed rebuild must not keep the server down.
      try {
        const backfilled = await store.backfillTranscriptIndex();
        if (backfilled > 0) {
          logger.info(
            `[startup] indexed ${backfilled} transcript session(s) for recall`
          );
        }
      } catch (error) {
        logger.warn("[startup] the transcript index rebuild failed", error);
      }

      // The record is the truth, and recovery reads the rows it explains: a
      // crash between an event and its row is settled here, before the runner
      // settles the interrupted turns themselves.
      try {
        const reconciled = await store.reconcileInterruptedEventLogs();
        if (reconciled > 0) {
          logger.warn(
            `[startup] reconciled ${reconciled} turn row(s) from the event log`
          );
        }
      } catch (error) {
        logger.warn("[startup] the event log reconciliation failed", error);
      }

      const persistedBuiltInStates = await builtInPluginStateRepo.listAll();
      builtInPlugins.hydrate(persistedBuiltInStates);

      await pluginService.start();
      if (stopped) {
        return { recovered: [], woken: [], failures: [] };
      }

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
      automationScheduler.start();
      eventLogCompressor.start();
      memoryAdapter.start();
      await outboxDispatcher.start();
      if (stopped) {
        return startup;
      }

      // Resolve the signing secret once, before the first request needs it.
      await auth.ready();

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
      await Promise.all([
        brainAccess.stop(),
        timerScheduler.stop(),
        automationScheduler.stop(),
        eventLogCompressor.stop(),
        outboxDispatcher.stop(),
        memoryAdapter.stop(),
        pluginService.stop(),
      ]);
      // Close the MCP servers even when the drain or the sandbox clear fails.
      // One teardown failure must not leak the other resources.
      try {
        await sessionHost.shutdown();
      } finally {
        computerHub.closeAll();
        await mcpHost.close();
      }
      starting = undefined;
    })();

    return stopping;
  };

  const bindRenderAuthority = (
    ticketId: string,
    authority: PluginRenderTicketAuthority
  ): void => {
    pluginRenderAuthority.set(ticketId, authority);
    pluginRenderTickets.bind(ticketId, authority);
  };

  const retireBuiltInMcpServers = async (
    canonicalId: string
  ): Promise<void> => {
    const prefix = `builtin:${canonicalId}:`;
    for (const key of inProcessTransports.keys()) {
      if (key.startsWith(prefix)) {
        inProcessTransports.delete(key);
      }
    }
    await mcpHost.manager.removeServersByPrefix(prefix);
  };

  const ensureBuiltInMcpServer = async (
    canonicalId: string,
    serverKey = "main",
    sessionId?: string
  ): Promise<RuntimeMcpServer | undefined> => {
    const def = builtInPlugins.get(canonicalId);
    if (!def || !builtInPlugins.isEnabled(canonicalId)) {
      return undefined;
    }
    const disabled = new Set(builtInPlugins.getDisabledComponents(canonicalId));
    if (disabled.has(`mcp:${serverKey}`)) {
      return undefined;
    }
    const srv = def.inProcessServers?.[serverKey];
    if (!srv) {
      return undefined;
    }
    const installId = `builtin:${canonicalId}`;
    let botId = "default";
    let projectId: string | undefined;
    let ancestorSessionIds: string[] = [];
    if (sessionId !== undefined && sessionId !== "standalone-page") {
      const session = await store.getSessionById(sessionId);
      if (!session) {
        return undefined;
      }
      const botRow = await botRepo.findRowById(session.botId);
      if (!botRow) {
        return undefined;
      }
      const bot = normalizeBotRow(botRow);
      if (bot.plugins.disabledInstallIds.includes(installId)) {
        return undefined;
      }
      if (
        bot.plugins.mode === "selected" &&
        !bot.plugins.installIds.includes(installId)
      ) {
        return undefined;
      }
      botId = bot.id;
      projectId = session.projectId ?? undefined;
      ancestorSessionIds = await store.listAncestorSessionIds(sessionId);
    }
    const repoConfigMap =
      projectId === undefined
        ? undefined
        : await workspaceTrustService.getTrustedRepoConfig(projectId);
    const repoConfig = repoConfigMap?.get(canonicalId);
    const serverSpecs = listBuiltInServerConfigSpecs(def, disabled);
    const resolvedBuiltIn =
      await pluginConfigService.resolveBuiltInPluginRuntime({
        canonicalId,
        schema: def.manifest.config ?? {},
        serverSpecs,
        ...(sessionId !== undefined && sessionId !== "standalone-page"
          ? { botId }
          : {}),
        ...(projectId === undefined ? {} : { projectId }),
        ...(repoConfig === undefined ? {} : { repoConfig }),
      });
    if (!resolvedBuiltIn.readyServerKeys.has(serverKey)) {
      return undefined;
    }
    const transportKey = `builtin:${canonicalId}:${serverKey}:${sessionId ?? "standalone"}`;
    const server = buildBuiltInRuntimeMcpServer({
      definition: def,
      serverKey,
      transportKey,
      effectiveConfigFingerprint: resolvedBuiltIn.effectiveConfigFingerprint,
      exposure: srv.exposure ?? "direct",
    });
    const registeredKey = server.runtime?.inProcessTransportKey ?? transportKey;
    inProcessTransports.set(registeredKey, () =>
      srv.createTransport({
        sessionId: sessionId ?? "standalone-page",
        ancestorSessionIds,
        botId,
        ...(projectId === undefined ? {} : { projectId }),
        workspaceDir: def.dataDir,
        config: resolvedBuiltIn.configValues,
        secrets: resolvedBuiltIn.secretValues,
      })
    );
    const lease = await mcpHost.manager.acquire(server);
    lease.release();
    return server;
  };

  return {
    ensureBuiltInMcpServer,
    retireBuiltInMcpServers,
    builtInPluginStateRepo,
    pluginRenderAuthority,
    pluginModelContext,
    bindRenderAuthority,
    db: options.db,
    dataDir: options.dataDir,
    // The environment this runtime was built from. A route that answers with an
    // address needs it, and ADR-0045 keeps `createAppRouter` at one argument.
    env,
    skillHomeDir: options.skillHomeDir,
    paths,
    store,
    allowRuleRepo,
    deliverableStore,
    jobs,
    sandboxes,
    outboxChannels,
    botsChanged,
    deliverablesChanged,
    workspaceTrustNotices,
    outboxDispatcher,
    timerScheduler,
    automationStore,
    automationService,
    automationScheduler,
    eventLogCompressor,
    agentRunner,
    sessionHost,
    mcpHost,
    installRecordRepo,
    builtInPlugins,
    pluginRenderTickets,
    pluginToolSnapshots,
    pluginCanvasService,
    pluginCanvasAiService,
    pluginService,
    pluginRevisionLeases,
    pluginDiagnosticsService,
    masterKeyProvider,
    secretManager,
    pluginConfigRepo,
    pluginConfigService,
    workspaceTrustRepo,
    workspaceTrustService,
    sessionPluginResolver,
    registrySourceRepo,
    registryCache,
    registryService,
    pluginInstallManager,
    auth,
    brainAccess,
    botRepo,
    computerRepo,
    computerHub,
    computerService,
    sandboxHandleStore,
    projectRepo,
    botService,
    memoryAdapter,
    projectService,
    settingsService,
    resolveSessionDirectories,
    resolveSessionWorkspace,
    resolveSessionHost,
    resolveSubagentHost,
    resolveDelegatedBotLabel,
    traceQueryService,
    start,
    stop,
  };
}

export type ServerRuntime = ReturnType<typeof createServerRuntime> &
  ServerRuntimeServices;
