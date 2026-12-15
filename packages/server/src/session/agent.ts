import { mkdirSync } from "node:fs";

import {
  classifyTool,
  ContextExtension,
  createMcpToolApprovalPattern,
  mcpApprovalClass,
  McpExtension,
  mcpServerNameForTool,
  MemoryExtension,
  SkillExtension,
  timeZoneOrHost,
} from "@workspace/agent";
import type {
  ApprovalClassResolver,
  AutomationToolsPort,
  BotToolsPort,
  DelegatableBot,
  McpManager,
  ResolveHostInput,
  SessionHostConfig,
  SessionKind,
} from "@workspace/agent";
import { persistentAllowRuleScope } from "@workspace/agent-client";
import type {
  AllowRule,
  ApprovalJudgeEventPayload,
} from "@workspace/agent-client";
import { skillReadOnlyDirs } from "@workspace/agent/skill";

import type { DataPaths } from "../config";
import { resolveEffectiveMcpServers } from "../mcp/effective";
import { createBotMemoryPorts } from "../memory/ports";
import type { SettingsService } from "../routers/settings/settings.service";
import type { SandboxRegistry } from "../sandbox/registry";
import type { SQLiteArtifactStore } from "../storage/artifact-store";
import type { SQLiteStore } from "../storage/sqlite-store";
import {
  createBotContextSource,
  createSessionSkillSources,
} from "./directories";
import type { SessionDirectoryResolver } from "./directories";
import { acceptedEffort } from "./host";
import {
  createModelTargetResolver,
  modelContextWindows,
} from "./model-targets";

export interface SessionHostResolverDeps {
  readonly settings: Pick<
    SettingsService,
    "findConfiguredModel" | "getUserSettings"
  >;
  readonly resolveDirectories: SessionDirectoryResolver;
  readonly sandboxes: Pick<SandboxRegistry, "acquire">;
  readonly mcpManager: McpManager;
  readonly paths: Pick<
    DataPaths,
    "getSessionDir" | "getBotWorkspaceDir" | "getBotMemoryDir"
  >;
  /** The recall index, so the Bot Memory tools can search earlier sessions. */
  readonly transcripts: SQLiteStore["transcripts"];
  /** Host Artifact persistence port, wired when artifact support is enabled. */
  readonly artifacts?: SQLiteArtifactStore;
  /**
   * The kind of one session, so only a main session writes Bot Memory.
   *
   * A Side Session is a full session, and it reads memory without changing it.
   */
  readonly sessionKindOf: (sessionId: string) => Promise<SessionKind>;
  /** The custom Bots this session's Bot may start, from the Delegation policy. */
  readonly resolveDelegatableBots: (botId: string) => Promise<DelegatableBot[]>;
  /**
   * The Bot management port, resolved late.
   *
   * The adapter needs the Bot service, and the Bot service needs the session
   * host, so the runtime binds the port here after it builds both. A run reads
   * it when it starts, which is after the binding.
   */
  readonly botTools: () => BotToolsPort | undefined;
  /**
   * The Automation management port, resolved late for the same reason.
   *
   * A run manages the Automations of the Bot it belongs to, not of the session.
   */
  readonly automationTools: () => AutomationToolsPort | undefined;
  /** Load active session and persistent Allow Rules for one run. */
  readonly loadAllowRules?: (input: {
    sessionId: string;
    botId: string;
    projectId?: string;
  }) => Promise<AllowRule[]>;
  /** Record one Approval Judge audit event on the session event log. */
  readonly onJudgeEvent?: (
    sessionId: string,
    event: ApprovalJudgeEventPayload
  ) => Promise<void> | void;
}

/**
 * Create a resolver that gathers host-owned environment facts for one session run:
 * model target, Bot & Project directories, sandbox, extensions, and MCP approval rules.
 */
export function createSessionHostResolver(deps: SessionHostResolverDeps) {
  return async ({
    sessionId,
    model,
    effort,
    botId,
    projectId,
    purpose,
  }: ResolveHostInput): Promise<SessionHostConfig> => {
    const configured = await deps.settings.findConfiguredModel(model);
    if (!configured) {
      throw new Error(
        `model is not configured: ${model.providerId}/${model.modelId}`
      );
    }

    const sessionDir = deps.paths.getSessionDir(sessionId);
    mkdirSync(sessionDir, { recursive: true });

    const dirs = await deps.resolveDirectories({ botId, projectId });
    const { bot } = dirs;

    const botTools = deps.botTools();
    const automationTools = deps.automationTools();
    const [delegatableBots, sandbox, settings, allowRules] = await Promise.all([
      deps.resolveDelegatableBots(bot.id),
      deps.sandboxes.acquire({
        sessionId,
        projectDirs: dirs.projectDirs,
        sessionDir,
        sandbox: bot.sandbox,
        readOnlyDirs: skillReadOnlyDirs(dirs.botSkillsDir),
        env: bot.env,
        homeDir: dirs.botIsolatedHomeDir,
      }),
      deps.settings.getUserSettings(),
      deps.loadAllowRules
        ? deps.loadAllowRules({
            sessionId,
            botId: bot.id,
            ...(dirs.hasProject && projectId !== undefined
              ? { projectId }
              : {}),
          })
        : Promise.resolve([]),
    ]);
    const configuredJudge = settings.approvalJudgeModel
      ? await deps.settings.findConfiguredModel(settings.approvalJudgeModel)
      : undefined;
    const approvalJudgeModel = configuredJudge?.ref ?? configured.ref;
    const timeZone = timeZoneOrHost(settings.timeZone);
    const effectiveMcpServers = resolveEffectiveMcpServers(
      bot.mcp,
      { env: bot.env, workspaceDir: dirs.botWorkspaceDir },
      settings.mcpServers
    );
    const effectiveMcpServerIds = new Set(
      effectiveMcpServers.map((server) => server.id)
    );
    const compactionOverrides = bot.compaction
      ? { ...settings.compaction, ...bot.compaction }
      : settings.compaction;
    const resolvedEffort = acceptedEffort(configured, effort);

    const memoryPorts = createBotMemoryPorts({
      paths: deps.paths,
      transcripts: deps.transcripts,
      botId: bot.id,
      sessionId,
    });
    // Only a main session and the offline pass change memory files. A Side
    // Session reads them: its edits belong to the host session it came from.
    const sessionKind =
      purpose === "compaction" || purpose === "memory-consolidation"
        ? undefined
        : await deps.sessionKindOf(sessionId);
    const memoryMode =
      purpose === "memory-consolidation" || sessionKind === "main"
        ? "write"
        : "read";
    const memoryExtension = new MemoryExtension({
      id: "memory",
      mode: memoryMode,
      memory: memoryPorts.memory,
      recall: memoryPorts.recall,
    });

    return {
      model: {
        ref: configured.ref,
        ...(resolvedEffort === undefined ? {} : { effort: resolvedEffort }),
      },
      resolveModel: createModelTargetResolver(settings),
      projectDirs: dirs.projectDirs,
      sessionDir,
      projectId: dirs.hasProject ? projectId : undefined,
      botId: bot.id,
      botWorkspaceDir: dirs.botWorkspaceDir,
      enabledToolGroups: bot.toolGroups,
      ...(deps.artifacts === undefined
        ? {}
        : { artifacts: deps.artifacts, blobOwnerSessionId: sessionId }),
      compactionOverrides,
      modelContextWindows: modelContextWindows(settings),
      timeZone,
      sandbox,
      toolApprovalPattern: createMcpToolApprovalPattern(
        deps.mcpManager,
        effectiveMcpServerIds
      ),
      resolveApprovalClass: resolveApprovalClass(
        deps.mcpManager,
        effectiveMcpServerIds
      ),
      allowRules,
      persistentRuleScope: persistentAllowRuleScope(projectId),
      approvalJudgeModel,
      resolveMcpServerName: (toolName) =>
        mcpServerNameForTool(deps.mcpManager, toolName, effectiveMcpServerIds),
      ...(deps.onJudgeEvent
        ? {
            onJudgeEvent: (event: ApprovalJudgeEventPayload) =>
              deps.onJudgeEvent?.(sessionId, event),
          }
        : {}),
      ...(bot.instructions?.trim()
        ? { botInstructions: bot.instructions }
        : {}),
      ...(botTools === undefined ? {} : { bots: botTools }),
      ...(automationTools === undefined
        ? {}
        : { automations: automationTools }),
      delegatableBots,
      extensions:
        purpose === "compaction"
          ? []
          : purpose === "memory-consolidation"
            ? [memoryExtension]
            : [
                new McpExtension({
                  id: "mcp",
                  manager: deps.mcpManager,
                  servers: effectiveMcpServers,
                }),
                new SkillExtension({
                  id: "filesystem-skills",
                  sources: createSessionSkillSources(dirs),
                }),
                new ContextExtension({
                  id: "filesystem-context",
                  sources: [createBotContextSource(dirs)],
                }),
                memoryExtension,
              ],
    };
  };
}

function resolveApprovalClass(
  mcpManager: McpManager,
  serverIds: ReadonlySet<string>
): ApprovalClassResolver {
  return (request) =>
    mcpApprovalClass(mcpManager, request.toolName, serverIds) ??
    classifyTool(request.toolName);
}
