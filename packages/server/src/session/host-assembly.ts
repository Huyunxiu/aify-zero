import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";

import {
  ContextExtension,
  createMcpApprovalAdapter,
  McpExtension,
  PluginHookExtension,
  PluginViewContextExtension,
  SkillExtension,
  strictestApprovalPolicy,
  TEXT_ONLY_INPUT_KINDS,
  timeZoneOrHost,
  toHostRuntimeMcpServer,
} from "@workspace/agent";
import type {
  AutomationToolsPort,
  BotToolsPort,
  DelegatableBot,
  Extension,
  McpExtensionOptions,
  McpManager,
  ModelTargetResolver,
  ResolveHostInput,
  RuntimeMcpServer,
  SessionAssemblyPurpose,
  SessionHostConfig,
  SessionKind,
  SessionModel,
  TraceQueryPort,
  TraceSink,
  SubagentHostRequest,
  SubagentHostResolution,
} from "@workspace/agent";
import {
  DEFAULT_BOT_SANDBOX_CONFIG,
  dedupeAllowRules,
  LOCAL_COMPUTER_ID,
  persistentAllowRuleScope,
  resolveRunGuardConfig,
  resolveTargetComputerId,
} from "@workspace/agent-client";
import type {
  AllowRule,
  ApprovalJudgeEventPayload,
  ApprovalPolicy,
  AutomationRunGuardOverride,
  BotSandboxConfig,
  BotToolGroups,
  MemoryScopeRef,
} from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";

import type { DataPaths } from "../config";
import { resolveEffectiveMcpServers } from "../mcp/effective";
import type { MemoryAdapter } from "../memory/adapter";
import type { PluginCanvasService } from "../plugin/canvas/canvas-service";
import type { PluginService } from "../plugin/plugin.service";
import { PluginRevisionLeaseExtension } from "../plugin/revision-lease";
import type { PluginRevisionLeaseRegistry } from "../plugin/revision-lease";
import { mergeHostAndManagedMcpServers } from "../plugin/session-plugins";
import type { SessionPluginResolver } from "../plugin/session-plugins";
import type { BotRepository } from "../routers/bot/bot.repository";
import { resolveBotForRun } from "../routers/bot/bot.service";
import type { NormalizedBot } from "../routers/bot/bot.service";
import type { NormalizedComputer } from "../routers/computer/computer.service";
import { providerKey } from "../routers/settings/provider-key";
import type { UserSettings } from "../routers/settings/settings.schema";
import type { SettingsService } from "../routers/settings/settings.service";
import { clampSandbox } from "../sandbox/registry";
import type { SandboxRegistry } from "../sandbox/registry";
import type { SQLiteDeliverableStore } from "../storage/deliverable-store";
import {
  createBotContextSource,
  createSessionSkillSources,
} from "./directories";
import type {
  SessionDirectoryResolution,
  SessionDirectoryResolver,
} from "./directories";
import { acceptedEffort } from "./host";

export interface HostAssemblyDeps {
  readonly bots: BotRepository;
  /** Resolve target Computer metadata, supported Isolation Tiers, and base env. */
  readonly resolveComputerForRun?: (
    computerId?: string
  ) => Promise<NormalizedComputer>;
  readonly settings: Pick<
    SettingsService,
    "findConfiguredModel" | "getUserSettings"
  >;
  readonly resolveDirectories: SessionDirectoryResolver;
  readonly sandboxes: Pick<SandboxRegistry, "acquire">;
  readonly mcpManager: McpManager;
  readonly paths: Pick<DataPaths, "getSessionDir">;
  /** Cross-session Memory Adapter mounted per session Run. */
  readonly memoryAdapter: Pick<MemoryAdapter, "mountSession">;
  /** Installed Plugin and standalone Registry Item runtime provider. */
  readonly plugins?: Pick<PluginService, "getActiveMcpServers" | "skillSource">;
  /** Three-tier Capability Scope and Workspace Trust resolver for per-session Plugins. */
  readonly resolveSessionPlugins?: SessionPluginResolver["resolveForSession"];
  /** Resource Lease registry pinning mounted `managed-copy` Install Revisions per Assembly Generation. */
  readonly revisionLeases?: Pick<PluginRevisionLeaseRegistry, "acquire">;
  /** Integrity gate executed before first local Plugin Hook subprocess launch. */
  readonly verifyPluginBeforeLaunch?: (
    installId: string,
    launchTarget: string
  ) => Promise<
    { readonly ok: true } | { readonly ok: false; readonly reason: string }
  >;
  /** Host Deliverable persistence port (always enabled). */
  readonly deliverables?: SQLiteDeliverableStore;
  /** Plugin Canvas service for sidecar `uiRef` snapshots and tail model context. */
  readonly pluginCanvas?: Pick<
    PluginCanvasService,
    "captureToolViewSnapshot" | "listModelContext"
  >;
  readonly env: NodeJS.ProcessEnv;
  /** Override the host home directory containing global skill roots (used by tests). */
  readonly skillHomeDir?: string;
  /** Load active session and persistent Allow Rules for one Run. */
  readonly loadAllowRules?: (input: {
    sessionId?: string;
    botId: string;
    projectId?: string;
  }) => Promise<AllowRule[]>;
  /** Record one Approval Judge audit event on the session event log. */
  readonly onJudgeEvent?: (
    sessionId: string,
    event: ApprovalJudgeEventPayload
  ) => Promise<void> | void;
  /** Host trace sink wired into every assembled AgentContext. */
  readonly traceSink?: TraceSink;
  /** Host read-only Trace query surface wired into AI self-analysis tools. */
  readonly traceQuery?: TraceQueryPort;
  /** The custom Bots a session's Bot may start as Delegated Bots. */
  readonly resolveDelegatableBots: (botId: string) => Promise<DelegatableBot[]>;
  /**
   * Session metadata used to select snapshot inheritance and write permissions.
   *
   * Only a main session and Dreaming pass write memory files; a Side Session or
   * built-in Subagent reads them and inherits its parent's frozen snapshot.
   */
  readonly sessionMetaOf: (sessionId: string) => Promise<{
    kind: SessionKind;
    parentSessionId?: string;
    automationId?: string;
    approvalPolicy?: ApprovalPolicy;
    computerId?: string;
  }>;
  /** Optional late-bound lookup for per-Automation Run Guard overrides (ADR-0092). */
  readonly automationRunGuardOf?: (
    automationId: string
  ) => Promise<AutomationRunGuardOverride | null>;
  /**
   * The Bot management port, resolved late.
   *
   * A run manages the Bots of its own Bot, and the Bot service needs the
   * session host, so the runtime binds the port here after it builds both.
   */
  readonly botTools: () => BotToolsPort | undefined;
  /**
   * The Automation management port, resolved late for the same reason.
   *
   * A run manages the Automations of the Bot it belongs to, not of the session.
   */
  readonly automationTools: () => AutomationToolsPort | undefined;
}

interface MemoryPlan {
  readonly kind: SessionKind;
  readonly mode: "read" | "write";
  readonly caller: "main" | "dream";
  readonly enabledBy: "settings" | "always";
  readonly parentSessionId?: string;
  readonly memoryScopes?: readonly MemoryScopeRef[];
}

interface HostProject {
  /** The attached Project id, when this Run has one. */
  readonly id: string | undefined;
  /**
   * Keep the projectId key when no Project is attached.
   *
   * The runner reads the key's presence to clear a detached Project, so the
   * main host keeps `projectId: undefined` while a Delegated Bot omits it.
   */
  readonly keepKey: boolean;
  /** The Project whose persistent Allow Rule scope the approval card follows. */
  readonly ruleScopeId: string | undefined;
}

interface HostAssemblyInput {
  readonly sessionId: string;
  readonly bot: NormalizedBot;
  readonly computerId: string;
  readonly computer?: NormalizedComputer;
  readonly directories: SessionDirectoryResolution;
  readonly project: HostProject;
  readonly modelRef: ModelRef;
  readonly requestedEffort: ModelEffort | undefined;
  readonly approvalPolicy: ApprovalPolicy;
  readonly sandboxConfig: BotSandboxConfig;
  readonly allowRules: readonly AllowRule[];
  readonly purpose: SessionAssemblyPurpose | undefined;
  readonly sessionKind: SessionKind;
  readonly automationRunGuard?: AutomationRunGuardOverride | null;
  readonly memory: MemoryPlan | null;
  readonly hostBotId?: string;
  readonly delegatableBots?: readonly DelegatableBot[];
  readonly botTools?: BotToolsPort;
  readonly automationTools?: AutomationToolsPort;
}

interface PromptPrefixDigestInput {
  readonly model: ModelRef;
  readonly effort?: ModelEffort;
  readonly botId: string;
  readonly instructions: string;
  readonly timeZone: string | null;
  readonly approvalPolicy: ApprovalPolicy;
  readonly projectDirs: readonly string[];
  readonly mcpServers: readonly string[];
  readonly toolGroups: BotToolGroups;
}

function buildPromptPrefixDigest(input: PromptPrefixDigestInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        model: input.model,
        effort: input.effort ?? null,
        botId: input.botId,
        instructions: input.instructions,
        timeZone: input.timeZone,
        approvalPolicy: input.approvalPolicy,
        projectDirs: input.projectDirs,
        mcpServers: input.mcpServers,
        toolGroups: input.toolGroups,
      })
    )
    .digest("hex");
}

export function createModelTargetResolver(
  settings: UserSettings
): ModelTargetResolver {
  const providers = new Map(
    settings.providers.map((provider) => [provider.id, provider])
  );

  return (ref) => {
    const provider = providers.get(ref.providerId);
    if (!provider?.active) {
      return;
    }
    const model = provider.models.find((entry) => entry.id === ref.modelId);
    if (!model?.active) {
      return;
    }
    return {
      ref,
      name: provider.id,
      protocol: provider.protocol,
      baseURL: provider.baseURL,
      apiKey: providerKey(provider),
      ...(provider.headers ? { headers: provider.headers } : {}),
      inputKinds: model.modalities?.input ?? TEXT_ONLY_INPUT_KINDS,
    };
  };
}

function modelContextWindows(
  settings: UserSettings
): Record<string, Record<string, number>> {
  return Object.fromEntries(
    settings.providers.map((provider) => [
      provider.id,
      Object.fromEntries(
        provider.models
          .filter((model) => (model.limit?.context ?? 0) > 0)
          .map((model) => [model.id, model.limit?.context ?? 0])
      ),
    ])
  );
}

function hostExtensions(input: {
  readonly purpose: SessionAssemblyPurpose | undefined;
  readonly mcpManager: McpManager;
  readonly effectiveMcpServers: readonly RuntimeMcpServer[];
  readonly directories: SessionDirectoryResolution;
  readonly disabledGlobalSkills: readonly string[];
  readonly skillHomeDir?: string;
  readonly pluginSkillSource?: PluginService["skillSource"];
  readonly pluginHookExtension: Extension | null;
  readonly pluginRevisionLeaseExtension: Extension | null;
  readonly redactMcpText?: (text: string) => string;
  readonly onUiToolResult?: McpExtensionOptions["onUiToolResult"];
  readonly pluginViewContextExtension: Extension | null;
  readonly memoryExtension: Extension | null;
}): Extension[] {
  const memory = input.memoryExtension === null ? [] : [input.memoryExtension];
  const pluginHooks =
    input.pluginHookExtension === null ? [] : [input.pluginHookExtension];
  const revisionLeases =
    input.pluginRevisionLeaseExtension === null
      ? []
      : [input.pluginRevisionLeaseExtension];
  const viewContext =
    input.pluginViewContextExtension === null
      ? []
      : [input.pluginViewContextExtension];

  if (input.purpose === "compaction") {
    return [];
  }
  if (input.purpose === "memory-dreaming") {
    return memory;
  }
  return [
    ...revisionLeases,
    new McpExtension({
      id: "mcp",
      manager: input.mcpManager,
      servers: input.effectiveMcpServers,
      ...(input.redactMcpText === undefined
        ? {}
        : { redactText: input.redactMcpText }),
      ...(input.onUiToolResult === undefined
        ? {}
        : { onUiToolResult: input.onUiToolResult }),
    }),
    new SkillExtension({
      id: "filesystem-skills",
      sources: [
        ...createSessionSkillSources(input.directories, {
          disabledGlobalSkills: input.disabledGlobalSkills,
          ...(input.skillHomeDir === undefined
            ? {}
            : { homeDir: input.skillHomeDir }),
        }),
        ...(input.pluginSkillSource === undefined
          ? []
          : [input.pluginSkillSource]),
      ],
    }),
    new ContextExtension({
      id: "filesystem-context",
      sources: [createBotContextSource(input.directories)],
    }),
    ...pluginHooks,
    ...memory,
    ...viewContext,
  ];
}

async function assembleHost(
  deps: HostAssemblyDeps,
  input: HostAssemblyInput
): Promise<{ host: SessionHostConfig; model: SessionModel }> {
  const configured = await deps.settings.findConfiguredModel(input.modelRef);
  if (!configured) {
    throw new Error(
      `model is not configured: ${input.modelRef.providerId}/${input.modelRef.modelId}`
    );
  }

  const settings = await deps.settings.getUserSettings();
  const effort = acceptedEffort(configured, input.requestedEffort);
  const model: SessionModel = {
    ref: configured.ref,
    ...(effort === undefined ? {} : { effort }),
  };
  const { bot, directories } = input;
  const projectId = directories.hasProject ? input.project.id : undefined;
  const sessionDir = deps.paths.getSessionDir(input.sessionId);
  mkdirSync(sessionDir, { recursive: true });

  const configuredJudge = settings.approvalJudgeModel
    ? await deps.settings.findConfiguredModel(settings.approvalJudgeModel)
    : undefined;
  const approvalJudgeModel = configuredJudge?.ref ?? configured.ref;
  const configuredRunProgress = settings.memoryModel
    ? await deps.settings.findConfiguredModel(settings.memoryModel)
    : undefined;
  const timeZone = timeZoneOrHost(settings.timeZone);
  const skipPluginsForPurpose =
    input.purpose === "compaction" || input.purpose === "memory-dreaming";
  const resolvedPlugins =
    !skipPluginsForPurpose && deps.resolveSessionPlugins !== undefined
      ? await deps.resolveSessionPlugins({
          sessionId: input.sessionId,
          botId: bot.id,
          botPlugins: bot.plugins,
          ...(projectId === undefined ? {} : { projectId }),
          sessionKind: input.sessionKind,
        })
      : undefined;
  const pluginMcpServers = skipPluginsForPurpose
    ? []
    : resolvedPlugins !== undefined
      ? resolvedPlugins.mcpServers
      : (deps.plugins?.getActiveMcpServers() ?? []);
  // Only repo-local trusted Plugin directories (living inside the Project's
  // Computer) appear in `resolvedPlugins.readOnlyDirs`; Brain-owned Skills and
  // Brain-installed Plugins are never mounted into the session Sandbox (ADR-0099).
  const repoPluginReadOnlyDirs = skipPluginsForPurpose
    ? []
    : (resolvedPlugins?.readOnlyDirs ?? []);
  const pluginWritableDirs = skipPluginsForPurpose
    ? []
    : (resolvedPlugins?.writableDirs ?? []);
  const pluginSkillSource = skipPluginsForPurpose
    ? undefined
    : resolvedPlugins !== undefined
      ? resolvedPlugins.skillSource
      : deps.plugins?.skillSource;
  const hostMcpServers = resolveEffectiveMcpServers(
    bot.mcp,
    { env: bot.env, workspaceDir: directories.botWorkspaceDir },
    settings.mcpServers
  ).map((server) => toHostRuntimeMcpServer(server));
  const mergedMcp = mergeHostAndManagedMcpServers({
    hostServers: hostMcpServers,
    managedServers: pluginMcpServers,
  });
  const effectiveMcpServers = mergedMcp.effectiveServers;
  const effectiveMcpServerIds = new Set(
    effectiveMcpServers.map((server) => server.id)
  );
  const compactionOverrides = bot.compaction
    ? { ...settings.compaction, ...bot.compaction }
    : settings.compaction;
  const runGuard = resolveRunGuardConfig({
    sessionKind: input.sessionKind,
    global: settings.runGuard,
    bot: bot.runGuard,
    automation: input.automationRunGuard,
  });
  const subagentRunGuard = resolveRunGuardConfig({
    sessionKind: "subagent",
    global: settings.runGuard,
    bot: bot.runGuard,
  });
  const prefixDigest = buildPromptPrefixDigest({
    model: model.ref,
    ...(model.effort === undefined ? {} : { effort: model.effort }),
    botId: bot.id,
    instructions: bot.instructions ?? "",
    timeZone,
    approvalPolicy: input.approvalPolicy,
    projectDirs: directories.projectDirs,
    mcpServers: [...effectiveMcpServerIds].toSorted(),
    toolGroups: bot.toolGroups,
  });
  const mergedEnv =
    input.computer === undefined
      ? bot.env
      : { ...input.computer.env, ...bot.env };
  // Brain-owned Skills and Plugins are served directly by the Brain; never mount
  // Brain-local skill or plugin paths into the session Sandbox (ADR-0099).
  const sandbox = await deps.sandboxes.acquire({
    sessionId: input.sessionId,
    computerId: input.computerId,
    ...(input.computer === undefined
      ? {}
      : {
          supportedIsolationTiers: input.computer.supportedIsolationTiers,
          computerDefaultIsolationTier: input.computer.defaultIsolationTier,
        }),
    projectDirs: directories.projectDirs,
    sessionDir,
    sandbox: input.sandboxConfig,
    ...(repoPluginReadOnlyDirs.length > 0
      ? { readOnlyDirs: repoPluginReadOnlyDirs }
      : {}),
    ...(pluginWritableDirs.length > 0
      ? { writableDirs: pluginWritableDirs }
      : {}),
    env: mergedEnv,
    ...(directories.botIsolatedHomeDir === undefined
      ? {}
      : { homeDir: directories.botIsolatedHomeDir }),
  });
  const memoryExtension =
    input.memory === null
      ? null
      : await deps.memoryAdapter.mountSession({
          sessionId: input.sessionId,
          botId: bot.id,
          ...(projectId === undefined ? {} : { projectId }),
          kind: input.memory.kind,
          mode: input.memory.mode,
          caller: input.memory.caller,
          ...(input.memory.parentSessionId === undefined
            ? {}
            : { parentSessionId: input.memory.parentSessionId }),
          ...(input.memory.memoryScopes === undefined
            ? {}
            : { memoryScopes: input.memory.memoryScopes }),
          prefixDigest,
          enabled:
            input.memory.enabledBy === "always" || settings.memoryEnabled,
        });
  const pluginHookExtension =
    !skipPluginsForPurpose &&
    resolvedPlugins !== undefined &&
    resolvedPlugins.pluginHooks.length > 0
      ? new PluginHookExtension({
          entries: resolvedPlugins.pluginHooks,
          isEnabled: async () => {
            const currentSettings = await deps.settings.getUserSettings();
            return currentSettings.pluginHooksEnabled;
          },
          ...(deps.verifyPluginBeforeLaunch === undefined
            ? {}
            : {
                verifyBeforeLaunch: async (entry) =>
                  entry.installId === undefined
                    ? { ok: true }
                    : await deps.verifyPluginBeforeLaunch!(
                        entry.installId,
                        entry.hookKey
                      ),
              }),
          ...(resolvedPlugins.activeSecretValues.length > 0
            ? {
                redactText: (text: string) =>
                  resolvedPlugins.redactor.redact(text),
              }
            : {}),
        })
      : null;
  const pluginRevisionLeaseExtension =
    !skipPluginsForPurpose &&
    deps.revisionLeases !== undefined &&
    resolvedPlugins !== undefined &&
    resolvedPlugins.mountedRevisions.length > 0
      ? new PluginRevisionLeaseExtension({
          revisions: resolvedPlugins.mountedRevisions,
          acquire: (installId, revision) =>
            deps.revisionLeases!.acquire(installId, revision),
        })
      : null;
  const pluginViewContextExtension =
    !skipPluginsForPurpose && deps.pluginCanvas !== undefined
      ? new PluginViewContextExtension({
          id: "plugin-view-context",
          getEntries: () =>
            deps.pluginCanvas!.listModelContext(input.sessionId),
        })
      : null;
  const onUiToolResult: McpExtensionOptions["onUiToolResult"] =
    !skipPluginsForPurpose && deps.pluginCanvas !== undefined
      ? ({ server, definition, toolInput, redactedResult }) =>
          deps.pluginCanvas!.captureToolViewSnapshot({
            sessionId: input.sessionId,
            serverCanonicalId: server.runtime?.canonicalId,
            serverKey: server.runtime?.serverKey,
            ...(server.runtime?.rootPath === undefined
              ? {}
              : { rootPath: server.runtime.rootPath }),
            serverName: server.name,
            toolName: definition.name,
            toolMeta: definition.meta,
            toolInput,
            redactedResult,
          })
      : undefined;
  const extensions = hostExtensions({
    purpose: input.purpose,
    mcpManager: deps.mcpManager,
    effectiveMcpServers,
    directories,
    disabledGlobalSkills: settings.disabledGlobalSkills,
    ...(deps.skillHomeDir === undefined
      ? {}
      : { skillHomeDir: deps.skillHomeDir }),
    ...(pluginSkillSource === undefined ? {} : { pluginSkillSource }),
    pluginHookExtension,
    pluginRevisionLeaseExtension,
    ...(resolvedPlugins !== undefined &&
    resolvedPlugins.activeSecretValues.length > 0
      ? {
          redactMcpText: (text: string) =>
            resolvedPlugins.redactor.redact(text),
        }
      : {}),
    ...(onUiToolResult === undefined ? {} : { onUiToolResult }),
    pluginViewContextExtension,
    memoryExtension,
  });
  const host: SessionHostConfig = {
    model,
    resolveModel: createModelTargetResolver(settings),
    projectDirs: directories.projectDirs,
    sessionDir,
    computerId: input.computerId,
    sessionKind: input.sessionKind,
    ...(input.project.keepKey ? { projectId } : {}),
    ...(input.hostBotId === undefined ? {} : { botId: input.hostBotId }),
    botWorkspaceDir: directories.botWorkspaceDir,
    enabledToolGroups: bot.toolGroups,
    ...(deps.deliverables === undefined
      ? {}
      : {
          deliverables: deps.deliverables,
          blobOwnerSessionId: input.sessionId,
        }),
    compactionOverrides,
    runGuard,
    subagentRunGuard,
    modelContextWindows: modelContextWindows(settings),
    timeZone,
    sandbox,
    approvalAdapter: createMcpApprovalAdapter(
      deps.mcpManager,
      effectiveMcpServers
    ),
    allowRules: input.allowRules,
    persistentRuleScope: persistentAllowRuleScope(input.project.ruleScopeId),
    approvalJudgeModel,
    ...(configuredRunProgress === undefined
      ? {}
      : { runProgressModel: configuredRunProgress.ref }),
    ...(deps.onJudgeEvent
      ? {
          onJudgeEvent: (event: ApprovalJudgeEventPayload) =>
            deps.onJudgeEvent?.(input.sessionId, event),
        }
      : {}),
    ...(deps.traceSink ? { traceSink: deps.traceSink } : {}),
    ...(deps.traceQuery ? { traceQuery: deps.traceQuery } : {}),
    ...(bot.instructions?.trim() ? { botInstructions: bot.instructions } : {}),
    ...(input.delegatableBots === undefined
      ? {}
      : { delegatableBots: input.delegatableBots }),
    ...(input.botTools === undefined ? {} : { bots: input.botTools }),
    ...(input.automationTools === undefined
      ? {}
      : { automations: input.automationTools }),
    extensions,
  };

  return { host, model };
}

/**
 * Create the resolvers that assemble a main session and a Delegated Bot run.
 *
 * One dependency bundle and one assembly core produce both host shapes. The
 * main resolver answers each Run's Bot plus the `compaction` and
 * `memory-dreaming` purposes; the Subagent Host resolver answers a Delegated Bot
 * child under its parent's safety floors.
 */
export function createHostAssembly(deps: HostAssemblyDeps) {
  const resolveSessionHost = async (
    input: ResolveHostInput
  ): Promise<SessionHostConfig> => {
    const directories = await deps.resolveDirectories({
      botId: input.botId,
      projectId: input.projectId,
    });
    const { bot } = directories;
    const sessionMeta =
      input.purpose === "compaction" || input.purpose === "memory-dreaming"
        ? undefined
        : await deps.sessionMetaOf(input.sessionId);
    const [delegatableBots, allowRules] = await Promise.all([
      deps.resolveDelegatableBots(bot.id),
      deps.loadAllowRules
        ? deps.loadAllowRules({
            sessionId: input.sessionId,
            botId: bot.id,
            ...(directories.hasProject && input.projectId !== undefined
              ? { projectId: input.projectId }
              : {}),
          })
        : Promise.resolve([]),
    ]);
    const approvalPolicy =
      sessionMeta?.approvalPolicy ?? bot.defaultApprovalPolicy;
    const sessionKind = sessionMeta?.kind;
    const automationRunGuard =
      sessionKind === "automation" &&
      sessionMeta?.automationId !== undefined &&
      deps.automationRunGuardOf !== undefined
        ? await deps.automationRunGuardOf(sessionMeta.automationId)
        : null;
    const memory: MemoryPlan | null =
      input.purpose === "compaction"
        ? null
        : {
            kind: sessionKind ?? "main",
            mode:
              input.purpose === "memory-dreaming" || sessionKind === "main"
                ? "write"
                : "read",
            caller: input.purpose === "memory-dreaming" ? "dream" : "main",
            enabledBy:
              input.purpose === "memory-dreaming" ? "always" : "settings",
            ...(sessionMeta?.parentSessionId === undefined
              ? {}
              : { parentSessionId: sessionMeta.parentSessionId }),
            ...(input.memoryScopes === undefined
              ? {}
              : { memoryScopes: input.memoryScopes }),
          };
    const botTools = deps.botTools();
    const automationTools = deps.automationTools();
    const computerId =
      sessionMeta?.computerId ??
      input.computerId ??
      resolveTargetComputerId({
        botDefaultComputerId: bot.sandbox.defaultComputerId,
      });
    const computer =
      deps.resolveComputerForRun === undefined
        ? undefined
        : await deps.resolveComputerForRun(computerId);
    const { host } = await assembleHost(deps, {
      sessionId: input.sessionId,
      bot,
      computerId,
      ...(computer === undefined ? {} : { computer }),
      directories,
      project: {
        id: directories.hasProject ? input.projectId : undefined,
        keepKey: true,
        ruleScopeId: input.projectId,
      },
      modelRef: input.model,
      requestedEffort: input.effort,
      approvalPolicy,
      sandboxConfig: bot.sandbox,
      allowRules,
      purpose: input.purpose,
      sessionKind: sessionKind ?? "main",
      automationRunGuard,
      memory,
      hostBotId: bot.id,
      delegatableBots,
      ...(botTools === undefined ? {} : { botTools }),
      ...(automationTools === undefined ? {} : { automationTools }),
    });

    return host;
  };

  const resolveSubagentHost = async (
    request: SubagentHostRequest
  ): Promise<SubagentHostResolution> => {
    const target = await resolveBotForRun(deps.bots, request.botId);
    const parentBot =
      request.parentBotId === undefined
        ? undefined
        : await resolveBotForRun(deps.bots, request.parentBotId);

    const parentProjectId = request.projectId;
    const projectId = parentProjectId;
    const directories = await deps.resolveDirectories({
      botId: target.id,
      ...(projectId === undefined ? {} : { projectId }),
    });
    const hasProject = directories.hasProject && projectId !== undefined;

    const parentMeta =
      request.parentSessionId === undefined
        ? undefined
        : await deps.sessionMetaOf(request.parentSessionId);
    const parentComputerId = parentMeta?.computerId ?? LOCAL_COMPUTER_ID;
    const targetComputerId = hasProject
      ? parentComputerId
      : (target.sandbox.defaultComputerId ?? parentComputerId);
    const [parentComputer, targetComputer] =
      deps.resolveComputerForRun === undefined
        ? [undefined, undefined]
        : await Promise.all([
            deps.resolveComputerForRun(parentComputerId),
            deps.resolveComputerForRun(targetComputerId),
          ]);

    const owningBotId = request.parentBotId ?? target.id;
    const owningBotRules = dedupeAllowRules((parentBot ?? target).allowRules);
    const loadedAllowRules = deps.loadAllowRules
      ? await deps.loadAllowRules({
          ...(request.parentSessionId === undefined
            ? {}
            : { sessionId: request.parentSessionId }),
          botId: owningBotId,
          ...(hasProject ? { projectId } : {}),
        })
      : hasProject
        ? []
        : owningBotRules;
    const allowRules = dedupeAllowRules(loadedAllowRules);
    const sandboxConfig = clampSandbox(
      parentBot?.sandbox ?? { ...DEFAULT_BOT_SANDBOX_CONFIG },
      target.sandbox,
      deps.env,
      {
        ...(parentComputer === undefined
          ? {}
          : { parentDefaultTier: parentComputer.defaultIsolationTier }),
        ...(targetComputer === undefined
          ? {}
          : {
              targetDefaultTier: targetComputer.defaultIsolationTier,
              targetSupportedTiers: targetComputer.supportedIsolationTiers,
            }),
        targetComputerId,
      }
    );
    const approvalPolicy = strictestApprovalPolicy(
      request.parentApprovalPolicy,
      target.defaultApprovalPolicy
    );
    const { host, model } = await assembleHost(deps, {
      sessionId: request.childSessionId,
      bot: target,
      computerId: targetComputerId,
      ...(targetComputer === undefined ? {} : { computer: targetComputer }),
      directories,
      project: {
        id: hasProject ? projectId : undefined,
        keepKey: hasProject,
        ruleScopeId: parentProjectId,
      },
      modelRef: target.defaultModel ?? request.fallbackModel,
      requestedEffort: target.defaultEffort ?? request.fallbackEffort,
      approvalPolicy,
      sandboxConfig,
      allowRules,
      purpose: undefined,
      sessionKind: "subagent",
      memory: {
        kind: "subagent",
        mode: "read",
        caller: "main",
        enabledBy: "settings",
      },
      ...(request.parentBotId === undefined
        ? {}
        : { hostBotId: request.parentBotId }),
    });

    return {
      host,
      model,
      approvalPolicy,
      botName: target.name,
      botAvatarPath: target.avatarPath,
    };
  };

  return { resolveSessionHost, resolveSubagentHost };
}
