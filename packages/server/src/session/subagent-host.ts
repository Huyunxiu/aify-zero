import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";

import {
  classifyTool,
  ContextExtension,
  createMcpToolApprovalPattern,
  mcpApprovalClass,
  McpExtension,
  mcpServerNameForTool,
  SkillExtension,
  strictestApprovalPolicy,
  timeZoneOrHost,
} from "@workspace/agent";
import type {
  ApprovalClassResolver,
  McpManager,
  SessionHostConfig,
  SessionModel,
  SubagentHostRequest,
  SubagentHostResolution,
} from "@workspace/agent";
import {
  dedupeAllowRules,
  persistentAllowRuleScope,
} from "@workspace/agent-client";
import type {
  AllowRule,
  ApprovalJudgeEventPayload,
  BotSandboxConfig,
} from "@workspace/agent-client";
import { skillReadOnlyDirs } from "@workspace/agent/skill";

import type { DataPaths } from "../config";
import { resolveEffectiveMcpServers } from "../mcp/effective";
import type { MemoryAdapter } from "../memory/adapter";
import type { BotRepository } from "../routers/bot/bot.repository";
import {
  resolveBotForRun,
  resolveBotWorkspaceDir,
} from "../routers/bot/bot.service";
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

/** The adapter names the registry knows, ranked by how much they isolate. */
const ADAPTER_RANK = {
  host: 0,
  isolated: 1,
  "apple-container": 2,
} as const;

type EffectiveAdapter = keyof typeof ADAPTER_RANK;

const ADAPTER_ENV = "AIFY_SANDBOX_ADAPTER";
const DEFAULT_ADAPTER = "host";

/**
 * The adapter a Bot runs under once `inherit` is resolved.
 *
 * The registry resolves `inherit` the same way; this is the read-only twin that
 * lets the clamp compare two Bots without acquiring anything.
 */
function effectiveAdapter(
  sandbox: BotSandboxConfig,
  env: NodeJS.ProcessEnv
): EffectiveAdapter {
  const name =
    sandbox.adapter === "inherit"
      ? (env[ADAPTER_ENV] ?? DEFAULT_ADAPTER).trim() || DEFAULT_ADAPTER
      : sandbox.adapter;

  return name === "apple-container" || name === "isolated" ? name : "host";
}

/**
 * The stricter of two isolation levels, with the target Bot's container facts.
 *
 * Delegating can keep the parent's isolation or tighten it, never loosen it.
 */
export function clampSandbox(
  parent: BotSandboxConfig,
  target: BotSandboxConfig,
  env: NodeJS.ProcessEnv
): BotSandboxConfig {
  const parentAdapter = effectiveAdapter(parent, env);
  const targetAdapter = effectiveAdapter(target, env);
  const adapter =
    ADAPTER_RANK[parentAdapter] >= ADAPTER_RANK[targetAdapter]
      ? parentAdapter
      : targetAdapter;

  return {
    adapter,
    // The image only matters for a container, and the target Bot brought it.
    ...(adapter === "apple-container" && target.image !== undefined
      ? { image: target.image }
      : {}),
    isolateHome: target.isolateHome,
  };
}

export interface SubagentHostResolverDeps {
  readonly bots: BotRepository;
  readonly settings: Pick<
    SettingsService,
    "findConfiguredModel" | "getUserSettings"
  >;
  readonly resolveDirectories: SessionDirectoryResolver;
  readonly sandboxes: Pick<SandboxRegistry, "acquire">;
  readonly mcpManager: McpManager;
  readonly paths: Pick<DataPaths, "getSessionDir" | "getBotWorkspaceDir">;
  /** Cross-session Memory Adapter mounted for the Delegated Bot in read mode. */
  readonly memoryAdapter: Pick<MemoryAdapter, "mountSession">;
  /** Host Artifact persistence port. */
  readonly artifacts?: SQLiteArtifactStore;
  readonly env: NodeJS.ProcessEnv;
  /** Load parent session and persistent Allow Rules for a Subagent run. */
  readonly loadAllowRules?: (input: {
    sessionId?: string;
    botId: string;
    projectId?: string;
  }) => Promise<AllowRule[]>;
  /** Record one Approval Judge audit event on the child session event log. */
  readonly onJudgeEvent?: (
    sessionId: string,
    event: ApprovalJudgeEventPayload
  ) => Promise<void> | void;
}

/**
 * Create the resolver that assembles one Delegated Bot run.
 *
 * It answers the same facts the main-session resolver answers, for a different
 * Bot: directories, model, sandbox, MCP servers, skills, context files, and the
 * approval classes those servers carry. Two facts come from the parent instead
 * of the target: the Project that becomes the primary directory, and the safety
 * floors the child must not go under.
 */
export function createSubagentHostResolver(deps: SubagentHostResolverDeps) {
  return async (
    request: SubagentHostRequest
  ): Promise<SubagentHostResolution> => {
    const target = await resolveBotForRun(deps.bots, request.botId);
    const parentBot =
      request.parentBotId === undefined
        ? undefined
        : await resolveBotForRun(deps.bots, request.parentBotId);

    const projectId = request.projectId ?? target.defaultProjectId ?? undefined;
    const dirs = await deps.resolveDirectories({
      botId: target.id,
      ...(projectId === undefined ? {} : { projectId }),
    });

    const sessionDir = deps.paths.getSessionDir(request.childSessionId);
    mkdirSync(sessionDir, { recursive: true });

    const modelRef = target.defaultModel ?? request.fallbackModel;
    const configured = await deps.settings.findConfiguredModel(modelRef);
    if (!configured) {
      throw new Error(
        `model is not configured: ${modelRef.providerId}/${modelRef.modelId}`
      );
    }

    const settings = await deps.settings.getUserSettings();
    const requestedEffort = target.defaultEffort ?? request.fallbackEffort;
    const effort = acceptedEffort(configured, requestedEffort);
    const model: SessionModel = {
      ref: configured.ref,
      ...(effort === undefined ? {} : { effort }),
    };
    const configuredJudge = settings.approvalJudgeModel
      ? await deps.settings.findConfiguredModel(settings.approvalJudgeModel)
      : undefined;
    const approvalJudgeModel = configuredJudge?.ref ?? model.ref;
    const hasProject = dirs.hasProject && projectId !== undefined;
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
    // A Bot-scoped rule is offered when the parent session has no Project, even
    // if the child runs in the target Bot's default Project. The loader answers
    // with that Project's rules there, so the Bot rules go in beside them.
    const allowRules = dedupeAllowRules([
      ...loadedAllowRules,
      ...(request.projectId === undefined && hasProject ? owningBotRules : []),
    ]);

    const sandboxConfig = clampSandbox(
      parentBot?.sandbox ?? { adapter: "inherit", isolateHome: false },
      target.sandbox,
      deps.env
    );
    const sandbox = await deps.sandboxes.acquire({
      sessionId: request.childSessionId,
      projectDirs: dirs.projectDirs,
      sessionDir,
      sandbox: sandboxConfig,
      readOnlyDirs: skillReadOnlyDirs(dirs.botSkillsDir),
      env: target.env,
      ...(dirs.botIsolatedHomeDir === undefined
        ? {}
        : { homeDir: dirs.botIsolatedHomeDir }),
    });

    const effectiveMcpServers = resolveEffectiveMcpServers(
      target.mcp,
      {
        env: target.env,
        workspaceDir: resolveBotWorkspaceDir(target, deps.paths),
      },
      settings.mcpServers
    );
    const effectiveMcpServerIds = new Set(
      effectiveMcpServers.map((server) => server.id)
    );
    const compactionOverrides = target.compaction
      ? { ...settings.compaction, ...target.compaction }
      : settings.compaction;
    const timeZone = timeZoneOrHost(settings.timeZone);
    const effectiveApprovalPolicy = strictestApprovalPolicy(
      request.parentApprovalPolicy,
      target.defaultApprovalPolicy
    );
    const prefixDigest = createHash("sha256")
      .update(
        JSON.stringify({
          model: model.ref,
          effort: model.effort ?? null,
          botId: target.id,
          instructions: target.instructions ?? "",
          timeZone,
          approvalPolicy: effectiveApprovalPolicy,
          projectDirs: dirs.projectDirs,
          mcpServers: [...effectiveMcpServerIds].toSorted(),
          toolGroups: target.toolGroups,
        })
      )
      .digest("hex");
    // A Delegated Bot reads the target Bot's scopes without inheriting the
    // parent session's frozen snapshot.
    const memoryExtension = await deps.memoryAdapter.mountSession({
      sessionId: request.childSessionId,
      botId: target.id,
      ...(dirs.hasProject && projectId !== undefined ? { projectId } : {}),
      kind: "subagent",
      mode: "read",
      caller: "main",
      prefixDigest,
      enabled: settings.memoryEnabled,
    });

    const host: SessionHostConfig = {
      model,
      resolveModel: createModelTargetResolver(settings),
      projectDirs: dirs.projectDirs,
      sessionDir,
      ...(dirs.hasProject && projectId !== undefined ? { projectId } : {}),
      // The owning Bot stays the parent's one: the transcript belongs to that
      // Bot (ADR 0032), and `delegate_bot_id` names the specialist.
      ...(request.parentBotId === undefined
        ? {}
        : { botId: request.parentBotId }),
      botWorkspaceDir: dirs.botWorkspaceDir,
      enabledToolGroups: target.toolGroups,
      ...(deps.artifacts === undefined
        ? {}
        : {
            artifacts: deps.artifacts,
            blobOwnerSessionId: request.childSessionId,
          }),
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
      // The card is answered in the parent session, so its persistent scope
      // follows the parent's Project, not a Project the delegated Bot defaults to.
      persistentRuleScope: persistentAllowRuleScope(request.projectId),
      approvalJudgeModel,
      resolveMcpServerName: (toolName) =>
        mcpServerNameForTool(deps.mcpManager, toolName, effectiveMcpServerIds),
      ...(deps.onJudgeEvent
        ? {
            onJudgeEvent: (event: ApprovalJudgeEventPayload) =>
              deps.onJudgeEvent?.(request.childSessionId, event),
          }
        : {}),
      ...(target.instructions?.trim()
        ? { botInstructions: target.instructions }
        : {}),
      extensions: [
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
        ...(memoryExtension === null ? [] : [memoryExtension]),
      ],
    };

    return {
      host,
      model,
      approvalPolicy: effectiveApprovalPolicy,
      botName: target.name,
      botAvatarPath: target.avatarPath,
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
