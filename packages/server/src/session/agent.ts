import { mkdirSync } from "node:fs";

import {
  classifyTool,
  ContextExtension,
  createMcpToolApprovalPattern,
  mcpApprovalClass,
  McpExtension,
  SkillExtension,
  timeZoneOrHost,
} from "@workspace/agent";
import type {
  ApprovalClassResolver,
  McpManager,
  ResolveHostInput,
  SessionHostConfig,
} from "@workspace/agent";

import { getSessionDir } from "../config";
import { getMcpManager } from "../mcp/registry";
import { resolveEffectiveMcpServers } from "../routers/bot/bot.service";
import {
  findConfiguredModel,
  getUserSettings,
} from "../routers/settings/settings.service";
import { acquireSessionSandbox } from "../sandbox/registry";
import {
  createBotContextSource,
  createBotSkillSource,
  resolveSessionDirectories,
} from "./directories";
import { acceptedEffort } from "./model-rules";
import {
  createModelTargetResolver,
  modelContextWindows,
} from "./model-targets";

/**
 * Resolve host-owned environment facts for one session run: model target,
 * Bot & Project directories, sandbox, extensions, and MCP approval rules.
 *
 * Shared by active turns and manual compaction runs; runtime-owned objects stay
 * inside `AgentRunner`.
 */
export async function resolveSessionHost({
  sessionId,
  model,
  effort,
  botId,
  projectId,
}: ResolveHostInput): Promise<SessionHostConfig> {
  const configured = await findConfiguredModel(model);
  if (!configured) {
    throw new Error(
      `model is not configured: ${model.providerId}/${model.modelId}`
    );
  }

  const sessionDir = getSessionDir(sessionId);
  mkdirSync(sessionDir, { recursive: true });

  const dirs = await resolveSessionDirectories({ botId, projectId });
  const { bot } = dirs;

  const [sandbox, settings] = await Promise.all([
    acquireSessionSandbox({
      sessionId,
      projectDirs: dirs.projectDirs,
      sessionDir,
      sandbox: bot.sandbox,
      readOnlyDirs: [dirs.botSkillsDir],
      env: bot.env,
      homeDir: dirs.botIsolatedHomeDir,
    }),
    getUserSettings(),
  ]);
  const timeZone = timeZoneOrHost(settings.timeZone);
  const mcpManager = getMcpManager();
  const effectiveMcpServers = resolveEffectiveMcpServers(
    bot,
    settings.mcpServers
  );
  const effectiveMcpServerIds = new Set(
    effectiveMcpServers.map((server) => server.id)
  );
  const compactionOverrides = bot.compaction
    ? { ...settings.compaction, ...bot.compaction }
    : settings.compaction;
  const resolvedEffort = acceptedEffort(configured, effort);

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
    compactionOverrides,
    modelContextWindows: modelContextWindows(settings),
    timeZone,
    sandbox,
    toolApprovalPattern: createMcpToolApprovalPattern(
      mcpManager,
      effectiveMcpServerIds
    ),
    resolveApprovalClass: resolveApprovalClass(
      mcpManager,
      effectiveMcpServerIds
    ),
    instructions: bot.instructions?.trim() ? bot.instructions : undefined,
    extensions: [
      new McpExtension({
        id: "mcp",
        manager: mcpManager,
        servers: effectiveMcpServers,
      }),
      new SkillExtension({
        id: "filesystem-skills",
        sources: [createBotSkillSource(dirs)],
      }),
      new ContextExtension({
        id: "filesystem-context",
        sources: [createBotContextSource(dirs)],
      }),
    ],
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
