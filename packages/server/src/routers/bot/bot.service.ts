import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { resolve, sep } from "node:path";

import { AgentRunnerError } from "@workspace/agent";
import type { AgentRunner, McpServerConfig } from "@workspace/agent";
import type {
  BotCompactionOverride,
  BotDetail,
  BotMcpConfig,
  BotSandboxConfig,
  BotSkillsConfig,
  BotSummary,
  BotToolGroups,
} from "@workspace/agent-client";
import {
  botCompactionOverrideSchema,
  botEffortSchema,
  botSandboxConfigSchema,
  botSkillsConfigSchema,
  botToolGroupsSchema,
  DEFAULT_APPROVAL_POLICY,
  DEFAULT_BOT_ID,
  DEFAULT_BOT_MCP_CONFIG,
  DEFAULT_BOT_NAME,
  DEFAULT_BOT_SANDBOX_CONFIG,
  DEFAULT_BOT_SKILLS_CONFIG,
  DEFAULT_BOT_TOOL_GROUPS,
} from "@workspace/agent-client";
import { SKILL_DIRS, SkillManager } from "@workspace/agent/skill";
import type { SkillInfo } from "@workspace/agent/skill";
import type { BotModel } from "@workspace/db";
import type { ModelEffort } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";

import type { DataPaths } from "../../config";
import { ApiError } from "../../errors";
import type { McpRuntime } from "../../mcp/registry";
import {
  assertUniqueMcpAcrossGlobalAndBots,
  parseBotMcpConfig,
  selectInheritedGlobalMcpServers,
} from "../../mcp/validate";
import type { SandboxRegistry } from "../../sandbox/registry";
import type { SQLiteStore } from "../../storage/sqlite-store";
import type { ProjectRepository } from "../project/project.repository";
import type { SettingsService } from "../settings/settings.service";
import type { BotRepository } from "./bot.repository";
import type { CreateBotInput, UpdateBotInput } from "./bot.schema";

export interface NormalizedBot {
  id: string;
  isDefault: boolean;
  name: string;
  avatarPath: string | null;
  description: string | null;
  instructions: string | null;
  defaultModel: ModelRef | null;
  defaultEffort: ModelEffort | null;
  defaultProjectId: string | null;
  workspaceDirOverride: string | null;
  defaultApprovalPolicy: BotDetail["defaultApprovalPolicy"];
  toolGroups: BotToolGroups;
  sandbox: BotSandboxConfig;
  env: Record<string, string>;
  skills: BotSkillsConfig;
  mcp: BotMcpConfig;
  includeGlobalContext: boolean;
  compaction: BotCompactionOverride | null;
  createdAt: number;
  updatedAt: number;
}

function normalizeToolGroups(
  input: Partial<BotToolGroups> | null | undefined
): BotToolGroups {
  const parsed = botToolGroupsSchema.safeParse({
    ...DEFAULT_BOT_TOOL_GROUPS,
    ...input,
  });
  const groups = parsed.success ? parsed.data : { ...DEFAULT_BOT_TOOL_GROUPS };
  // Jobs require shell execution; disabling shell disables background jobs too.
  if (!groups.shell) {
    return { ...groups, jobs: false };
  }
  return groups;
}

/** Normalize a stored Bot row into a strictly typed domain object. */
export function normalizeBotRow(row: BotModel): NormalizedBot {
  const parsedEffort = botEffortSchema.safeParse(row.defaultEffort);
  const parsedSandbox = botSandboxConfigSchema.safeParse(row.sandbox);
  const parsedSkills = botSkillsConfigSchema.safeParse(row.skills);
  const parsedCompaction = row.compaction
    ? botCompactionOverrideSchema.safeParse(row.compaction)
    : undefined;

  return {
    id: row.id,
    isDefault: row.id === DEFAULT_BOT_ID,
    name: row.name,
    avatarPath: row.avatarPath ?? null,
    description: row.description ?? null,
    instructions: row.instructions ?? null,
    defaultModel: row.defaultModel ?? null,
    defaultEffort: parsedEffort.success ? parsedEffort.data : null,
    defaultProjectId: row.defaultProjectId ?? null,
    workspaceDirOverride: row.workspaceDir ?? null,
    defaultApprovalPolicy: row.defaultApprovalPolicy ?? DEFAULT_APPROVAL_POLICY,
    toolGroups: normalizeToolGroups(row.toolGroups),
    sandbox: parsedSandbox.success
      ? parsedSandbox.data
      : { ...DEFAULT_BOT_SANDBOX_CONFIG },
    env: row.env && typeof row.env === "object" ? { ...row.env } : {},
    skills: parsedSkills.success
      ? parsedSkills.data
      : { ...DEFAULT_BOT_SKILLS_CONFIG },
    mcp: parseBotMcpConfig(row.mcp),
    includeGlobalContext: row.includeGlobalContext,
    compaction: parsedCompaction?.success ? parsedCompaction.data : null,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

/** Resolve the Bot Workspace directory, respecting any reserved host override column. */
export function resolveBotWorkspaceDir(
  bot: {
    id: string;
    workspaceDirOverride?: string | null;
  },
  paths: Pick<DataPaths, "getBotWorkspaceDir">
): string {
  const override = bot.workspaceDirOverride?.trim();
  return override !== undefined && override.length > 0
    ? override
    : paths.getBotWorkspaceDir(bot.id);
}

/** Map a normalized Bot to its compact list representation. */
export function toBotSummary(bot: NormalizedBot): BotSummary {
  return {
    id: bot.id,
    isDefault: bot.isDefault,
    name: bot.name,
    avatarPath: bot.avatarPath,
    description: bot.description,
    defaultModel: bot.defaultModel,
    defaultEffort: bot.defaultEffort,
    defaultProjectId: bot.defaultProjectId,
    defaultApprovalPolicy: bot.defaultApprovalPolicy,
    createdAt: bot.createdAt,
    updatedAt: bot.updatedAt,
  };
}

/** Map a normalized Bot to its safe API detail view (plaintext `env` masked to `envKeys`). */
export function toBotDetail(bot: NormalizedBot, paths: DataPaths): BotDetail {
  return {
    ...toBotSummary(bot),
    instructions: bot.instructions,
    toolGroups: bot.toolGroups,
    sandbox: bot.sandbox,
    skills: bot.skills,
    mcp: bot.mcp,
    includeGlobalContext: bot.includeGlobalContext,
    compaction: bot.compaction,
    envKeys: Object.keys(bot.env).toSorted(),
    homeDir: paths.getBotHomeDir(bot.id),
    workspaceDir: resolveBotWorkspaceDir(bot, paths),
    skillsDir: paths.getBotSkillsDir(bot.id),
  };
}

/**
 * Resolve a Bot-private stdio MCP server with default Bot workspace cwd and
 * merged Bot environment variables (server-specific env takes precedence).
 */
export function resolveBotStdioServer(
  server: McpServerConfig,
  bot: NormalizedBot,
  paths: Pick<DataPaths, "getBotWorkspaceDir">
): McpServerConfig {
  if (server.transport.type !== "stdio") {
    return server;
  }

  return {
    ...server,
    transport: {
      ...server.transport,
      cwd: server.transport.cwd ?? resolveBotWorkspaceDir(bot, paths),
      env: { ...bot.env, ...server.transport.env },
    },
  };
}

/** Compute the effective MCP server list for a Bot (inherited globals + resolved private servers). */
export function resolveEffectiveMcpServers(
  bot: NormalizedBot,
  globalServers: readonly McpServerConfig[],
  paths: Pick<DataPaths, "getBotWorkspaceDir">
): McpServerConfig[] {
  const inherited = selectInheritedGlobalMcpServers(bot.mcp, globalServers);

  const privates = bot.mcp.servers.map((server) =>
    resolveBotStdioServer(server, bot, paths)
  );
  return [...inherited, ...privates];
}

/** Ensure the built-in Default Bot row exists in the database and return it. */
export async function ensureDefaultBot(
  bots: BotRepository
): Promise<NormalizedBot> {
  const existing = await bots.findById(DEFAULT_BOT_ID);
  if (existing) {
    return normalizeBotRow(existing);
  }

  const inserted = await bots.insert({
    id: DEFAULT_BOT_ID,
    name: DEFAULT_BOT_NAME,
    defaultApprovalPolicy: DEFAULT_APPROVAL_POLICY,
    toolGroups: { ...DEFAULT_BOT_TOOL_GROUPS },
    sandbox: { ...DEFAULT_BOT_SANDBOX_CONFIG },
    env: {},
    skills: { globalMode: "all", globalNames: [] },
    mcp: { globalMode: "all", globalServerIds: [], servers: [] },
    includeGlobalContext: true,
  });

  return normalizeBotRow(inserted);
}

/** Load an active Bot for session assembly or execution, ensuring Default Bot exists. */
export async function resolveBotForRun(
  bots: BotRepository,
  botId: string = DEFAULT_BOT_ID
): Promise<NormalizedBot> {
  if (botId === DEFAULT_BOT_ID) {
    return await ensureDefaultBot(bots);
  }

  const row = await bots.findById(botId);
  if (!row) {
    throw new ApiError("BOT_NOT_FOUND", { data: { botId } });
  }
  return normalizeBotRow(row);
}

function emptyToNull(
  value: string | null | undefined
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function mcpServersDiffer(a: McpServerConfig, b: McpServerConfig): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

export interface BotServiceDeps {
  readonly bots: BotRepository;
  readonly projects: ProjectRepository;
  readonly settings: SettingsService;
  readonly store: Pick<SQLiteStore, "listSessionsByBotId">;
  readonly agentRunner: Pick<AgentRunner, "isSessionBusy" | "delete">;
  readonly sandboxes: SandboxRegistry;
  readonly mcp: McpRuntime;
  readonly paths: DataPaths;
}

/** Create the Bot domain service with explicit runtime dependencies. */
export function createBotService(deps: BotServiceDeps) {
  const assertProjectExistsIfSet = async (
    projectId: string | null | undefined
  ): Promise<void> => {
    if (typeof projectId !== "string" || projectId.length === 0) {
      return;
    }
    const project = await deps.projects.findById(projectId);
    if (!project) {
      throw new ApiError("PROJECT_NOT_FOUND", { data: { projectId } });
    }
  };

  const listBots = async (): Promise<BotSummary[]> => {
    await ensureDefaultBot(deps.bots);
    const rows = await deps.bots.listActive();
    return rows.map((row) => toBotSummary(normalizeBotRow(row)));
  };

  const getBot = async (botId: string): Promise<BotDetail> => {
    const bot = await resolveBotForRun(deps.bots, botId);
    deps.paths.ensureBotDirs(bot.id, { isolateHome: bot.sandbox.isolateHome });
    return toBotDetail(bot, deps.paths);
  };

  const createBot = async (input: CreateBotInput): Promise<BotDetail> => {
    await assertProjectExistsIfSet(input.defaultProjectId);

    const settings = await deps.settings.getUserSettings();
    const activeRows = await deps.bots.listActive();
    const activeBots = activeRows.map(normalizeBotRow);

    const mcp = input.mcp ?? { ...DEFAULT_BOT_MCP_CONFIG };
    assertUniqueMcpAcrossGlobalAndBots({
      globalServers: settings.mcpServers,
      bots: [...activeBots, { id: "new-bot", mcp }],
    });

    const toolGroups = normalizeToolGroups(input.toolGroups);
    const sandbox = input.sandbox ?? { ...DEFAULT_BOT_SANDBOX_CONFIG };
    const skills = input.skills ?? { ...DEFAULT_BOT_SKILLS_CONFIG };
    const id = randomUUID();

    const row = await deps.bots.insert({
      id,
      name: input.name.trim(),
      avatarPath: null,
      description: emptyToNull(input.description) ?? null,
      instructions: emptyToNull(input.instructions) ?? null,
      defaultModel: input.defaultModel ?? null,
      defaultEffort: input.defaultEffort ?? null,
      defaultProjectId: input.defaultProjectId ?? null,
      defaultApprovalPolicy:
        input.defaultApprovalPolicy ?? DEFAULT_APPROVAL_POLICY,
      includeGlobalContext: input.includeGlobalContext ?? false,
      skills,
      mcp,
      toolGroups,
      sandbox,
      compaction: input.compaction ?? null,
      env: input.env ?? {},
    });

    const normalized = normalizeBotRow(row);
    deps.paths.ensureBotDirs(normalized.id, {
      isolateHome: normalized.sandbox.isolateHome,
    });
    return toBotDetail(normalized, deps.paths);
  };

  const updateBot = async (input: UpdateBotInput): Promise<BotDetail> => {
    const current = await resolveBotForRun(deps.bots, input.botId);

    if (input.defaultProjectId !== undefined) {
      await assertProjectExistsIfSet(input.defaultProjectId);
    }

    let nextMcp = current.mcp;
    if (input.mcp !== undefined) {
      const settings = await deps.settings.getUserSettings();
      const activeRows = await deps.bots.listActive();
      const activeBots = activeRows.map(normalizeBotRow);
      nextMcp = input.mcp;
      assertUniqueMcpAcrossGlobalAndBots({
        globalServers: settings.mcpServers,
        bots: activeBots.map((bot) =>
          bot.id === current.id ? { id: bot.id, mcp: nextMcp } : bot
        ),
      });
    }

    let nextEnv = current.env;
    let envChanged = false;
    if (input.envPatch !== undefined) {
      const envMap = new Map(Object.entries(current.env));
      for (const [key, value] of Object.entries(input.envPatch)) {
        if (value === null) {
          if (envMap.delete(key)) {
            envChanged = true;
          }
        } else if (envMap.get(key) !== value) {
          envMap.set(key, value);
          envChanged = true;
        }
      }
      nextEnv = Object.fromEntries(envMap);
    }

    const nextToolGroups =
      input.toolGroups !== undefined
        ? normalizeToolGroups(input.toolGroups)
        : current.toolGroups;
    const nextSandbox = input.sandbox ?? current.sandbox;

    const updated = await deps.bots.updateRow(current.id, {
      ...(input.name === undefined ? {} : { name: input.name.trim() }),
      ...(input.description === undefined
        ? {}
        : { description: emptyToNull(input.description) ?? null }),
      ...(input.instructions === undefined
        ? {}
        : { instructions: emptyToNull(input.instructions) ?? null }),
      ...(input.defaultModel === undefined
        ? {}
        : { defaultModel: input.defaultModel }),
      ...(input.defaultEffort === undefined
        ? {}
        : { defaultEffort: input.defaultEffort }),
      ...(input.defaultProjectId === undefined
        ? {}
        : { defaultProjectId: input.defaultProjectId }),
      ...(input.defaultApprovalPolicy === undefined
        ? {}
        : { defaultApprovalPolicy: input.defaultApprovalPolicy }),
      ...(input.includeGlobalContext === undefined
        ? {}
        : { includeGlobalContext: input.includeGlobalContext }),
      ...(input.skills === undefined ? {} : { skills: input.skills }),
      ...(input.mcp === undefined ? {} : { mcp: nextMcp }),
      ...(input.toolGroups === undefined ? {} : { toolGroups: nextToolGroups }),
      ...(input.sandbox === undefined ? {} : { sandbox: nextSandbox }),
      ...(input.compaction === undefined
        ? {}
        : { compaction: input.compaction }),
      ...(input.envPatch === undefined ? {} : { env: nextEnv }),
    });

    if (!updated) {
      throw new ApiError("BOT_NOT_FOUND", { data: { botId: input.botId } });
    }

    const normalized = normalizeBotRow(updated);
    deps.paths.ensureBotDirs(normalized.id, {
      isolateHome: normalized.sandbox.isolateHome,
    });

    if (input.mcp !== undefined) {
      await deps.mcp.pruneStaleCredentials(
        current.mcp.servers,
        normalized.mcp.servers
      );

      const nextById = new Map(
        normalized.mcp.servers.map((server) => [server.id, server])
      );
      for (const prev of current.mcp.servers) {
        const nextServer = nextById.get(prev.id);
        if (!nextServer) {
          await deps.mcp.manager.removeServer(prev.id);
        } else if (mcpServersDiffer(prev, nextServer)) {
          deps.mcp.manager.invalidateServer(prev.id);
        }
      }
    }

    if (envChanged) {
      for (const server of normalized.mcp.servers) {
        if (server.transport.type === "stdio") {
          deps.mcp.manager.invalidateServer(server.id);
        }
      }
    }

    return toBotDetail(normalized, deps.paths);
  };

  /** Delete a custom Bot after verifying none of its non-deleted sessions are busy. */
  const deleteBot = async (input: {
    botId: string;
    deleteFiles?: boolean;
  }): Promise<{
    botId: string;
    deleted: boolean;
    deletedSessionIds: string[];
  }> => {
    const { botId, deleteFiles } = input;
    if (botId === DEFAULT_BOT_ID) {
      throw new ApiError("CANNOT_DELETE_DEFAULT_BOT", { data: { botId } });
    }

    const row = await deps.bots.findById(botId);
    if (!row) {
      throw new ApiError("BOT_NOT_FOUND", { data: { botId } });
    }

    const bot = normalizeBotRow(row);
    const sessions = await deps.store.listSessionsByBotId(botId);

    for (const session of sessions) {
      if (
        deps.agentRunner.isSessionBusy(session.id) ||
        session.activeStreamId !== null ||
        session.status === "running" ||
        session.status === "wait_review"
      ) {
        throw new ApiError("BOT_BUSY", {
          data: { botId, sessionId: session.id },
        });
      }
    }

    const deletedSessionIds = new Set<string>();
    const mainFirst = [
      ...sessions.filter((session) => session.kind === "main"),
      ...sessions.filter((session) => session.kind !== "main"),
    ];

    for (const session of mainFirst) {
      if (deletedSessionIds.has(session.id)) {
        continue;
      }

      try {
        const result = await deps.agentRunner.delete(session.id);
        for (const id of result.sessionIds) {
          deletedSessionIds.add(id);
          await deps.sandboxes.release(id).catch((error: unknown) => {
            logger.warn("[bot] failed to release session sandbox", error);
          });
        }
      } catch (error) {
        if (
          error instanceof AgentRunnerError &&
          error.code === "SESSION_BUSY"
        ) {
          throw new ApiError("BOT_BUSY", {
            data: { botId, sessionId: session.id },
          });
        }
        throw error;
      }
    }

    await deps.bots.softDeleteRow(botId, new Date());

    for (const server of bot.mcp.servers) {
      await deps.mcp.credentials.deleteAll(server.id);
      deps.mcp.flows.forget(server.id);
      await deps.mcp.manager.removeServer(server.id);
    }

    if (deleteFiles === true) {
      const botsRoot = resolve(deps.paths.getBotsRootDir());
      const homeDir = resolve(deps.paths.getBotHomeDir(botId));
      if (homeDir.startsWith(`${botsRoot}${sep}`)) {
        rmSync(homeDir, { recursive: true, force: true });
      }
    }

    return {
      botId,
      deleted: true,
      deletedSessionIds: [...deletedSessionIds],
    };
  };

  /** List private Bot skills and host global skills for the Bot configuration screen. */
  const listBotSkills = async (
    botId: string
  ): Promise<{
    botSkills: SkillInfo[];
    globalSkills: SkillInfo[];
    skillsDir: string;
    homeDir: string;
  }> => {
    const bot = await resolveBotForRun(deps.bots, botId);
    const dirs = deps.paths.ensureBotDirs(bot.id, {
      isolateHome: bot.sandbox.isolateHome,
    });

    const botManager = new SkillManager({ dirs: SKILL_DIRS });
    const globalManager = new SkillManager({ dirs: SKILL_DIRS });

    await Promise.all([
      botManager.loadSkills({
        projectDir: dirs.workspaceDir,
        botSkillsDir: dirs.skillsDir,
        scanProject: false,
        globalMode: "none",
      }),
      globalManager.loadSkills({
        projectDir: dirs.workspaceDir,
        scanProject: false,
        globalMode: "all",
      }),
    ]);

    return {
      botSkills: botManager.listUserAvailableSkills(),
      globalSkills: globalManager.listUserAvailableSkills(),
      skillsDir: dirs.skillsDir,
      homeDir: dirs.homeDir,
    };
  };

  /** Return runtime status + OAuth authorization state for global and Bot-private MCP servers. */
  const getBotMcpStatuses = async (botId: string) => {
    const bot = await resolveBotForRun(deps.bots, botId);
    const settings = await deps.settings.getUserSettings();
    const resolvedPrivate = bot.mcp.servers.map((server) =>
      resolveBotStdioServer(server, bot, deps.paths)
    );

    const [privateServers, globalServers] = await Promise.all([
      deps.mcp.statusesWithAuth(resolvedPrivate),
      deps.mcp.statusesWithAuth(settings.mcpServers),
    ]);

    return { privateServers, globalServers };
  };

  /** Test connecting a candidate private MCP server in the Bot's runtime environment. */
  const testBotMcp = async (botId: string, server: McpServerConfig) => {
    const bot = await resolveBotForRun(deps.bots, botId);
    deps.paths.ensureBotDirs(bot.id, { isolateHome: bot.sandbox.isolateHome });
    const resolved = resolveBotStdioServer(server, bot, deps.paths);
    return await deps.mcp.manager.test(resolved);
  };

  /** Find a Bot-private MCP server by ID across all active Bots (used by `mcp.authorize`/`revoke`). */
  const findActiveBotMcpServer = async (
    serverId: string
  ): Promise<McpServerConfig | undefined> => {
    const rows = await deps.bots.listActive();
    for (const row of rows) {
      const bot = normalizeBotRow(row);
      const match = bot.mcp.servers.find((server) => server.id === serverId);
      if (match) {
        return resolveBotStdioServer(match, bot, deps.paths);
      }
    }
    return undefined;
  };

  return {
    ensureDefaultBot: () => ensureDefaultBot(deps.bots),
    resolveBotForRun: (botId?: string) => resolveBotForRun(deps.bots, botId),
    listBots,
    getBot,
    createBot,
    updateBot,
    deleteBot,
    listBotSkills,
    getBotMcpStatuses,
    testBotMcp,
    findActiveBotMcpServer,
  };
}

export type BotService = ReturnType<typeof createBotService>;
