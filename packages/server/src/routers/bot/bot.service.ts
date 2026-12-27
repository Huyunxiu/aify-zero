import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { resolve, sep } from "node:path";

import type { DelegatableBot, McpServerConfig } from "@workspace/agent";
import type {
  AllowRule,
  BotCompactionOverride,
  BotDelegationConfig,
  BotDetail,
  BotMcpConfig,
  BotPluginsConfig,
  BotRunGuardOverride,
  BotSandboxConfig,
  BotSkillsConfig,
  BotSummary,
  BotToolGroups,
} from "@workspace/agent-client";
import {
  botCompactionOverrideSchema,
  botDelegationConfigSchema,
  botEffortSchema,
  botPluginsConfigSchema,
  botRunGuardOverrideSchema,
  botSandboxConfigSchema,
  botSkillsConfigSchema,
  botToolGroupsSchema,
  CUSTOM_BOT_PLUGINS_CONFIG,
  CUSTOM_BOT_TOOL_GROUPS,
  dedupeAllowRules,
  DEFAULT_APPROVAL_POLICY,
  DEFAULT_BOT_ID,
  DEFAULT_BOT_MCP_CONFIG,
  DEFAULT_BOT_NAME,
  DEFAULT_BOT_PLUGINS_CONFIG,
  DEFAULT_BOT_SANDBOX_CONFIG,
  DEFAULT_BOT_SKILLS_CONFIG,
  DEFAULT_BOT_TOOL_GROUPS,
  parseAllowRules,
} from "@workspace/agent-client";
import { SKILL_DIRS, SkillManager } from "@workspace/agent/skill";
import type { SkillDiagnostic, SkillInfo } from "@workspace/agent/skill";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import type { BotsChangedData } from "@workspace/shared/ws-protocol";

import type { DataPaths } from "../../config";
import { ApiError } from "../../errors";
import {
  parseBotMcpConfig,
  resolveBotPrivateServers,
  resolveBotStdioServer,
} from "../../mcp/effective";
import type { McpHost } from "../../mcp/host";
import type { SessionHost } from "../../session/host";
import type { SQLiteStore } from "../../storage/sqlite-store";
import type { ProjectRepository } from "../project/project.repository";
import type { SettingsService } from "../settings/settings.service";
import {
  delegatableBotsOf,
  noneDelegation,
  normalizeDelegation,
} from "./bot-delegation";
import type { BotRecord, BotRepository } from "./bot.repository";
import type {
  CreateBotInput,
  UpdateBotGlobalMcpInput,
  UpdateBotInput,
} from "./bot.schema";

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
  allowRules: AllowRule[];
  toolGroups: BotToolGroups;
  sandbox: BotSandboxConfig;
  env: Record<string, string>;
  skills: BotSkillsConfig;
  mcp: BotMcpConfig;
  plugins: BotPluginsConfig;
  delegation: BotDelegationConfig;
  includeGlobalContext: boolean;
  compaction: BotCompactionOverride | null;
  runGuard: BotRunGuardOverride | null;
  createdAt: number;
  updatedAt: number;
}

function normalizeToolGroups(
  input: Partial<BotToolGroups> | null | undefined,
  fallback: BotToolGroups
): BotToolGroups {
  const parsed = botToolGroupsSchema.safeParse({ ...fallback, ...input });
  const groups = parsed.success ? parsed.data : { ...fallback };
  // Jobs require shell execution; disabling shell disables background jobs too.
  if (!groups.shell) {
    return { ...groups, jobs: false };
  }
  return groups;
}

/**
 * The host global skills a Bot field may name.
 *
 * One loader answers both the settings screen and the Bot management tools, so
 * a name the model sets is a name the screen shows.
 */
async function scanGlobalSkills(homeDir?: string): Promise<{
  skills: SkillInfo[];
  diagnostics: SkillDiagnostic[];
}> {
  const manager = new SkillManager({ dirs: SKILL_DIRS });
  await manager.loadSkills({
    scanProject: false,
    globalMode: "all",
    ...(homeDir === undefined ? {} : { homeDir }),
  });

  return {
    skills: manager.listUserAvailableSkills(),
    diagnostics: manager.scanDiagnostics,
  };
}

async function listGlobalSkills(homeDir?: string): Promise<SkillInfo[]> {
  const global = await scanGlobalSkills(homeDir);

  return global.skills;
}

/** Normalize a stored Bot row into a strictly typed domain object. */
export function normalizeBotRow(row: BotRecord): NormalizedBot {
  const parsedEffort = botEffortSchema.safeParse(row.defaultEffort);
  const parsedSandbox = botSandboxConfigSchema.safeParse(row.sandbox);
  const parsedSkills = botSkillsConfigSchema.safeParse(row.skills);
  const parsedPlugins = botPluginsConfigSchema.safeParse(row.plugins);
  const parsedDelegation = botDelegationConfigSchema.safeParse(row.delegation);
  const parsedCompaction = row.compaction
    ? botCompactionOverrideSchema.safeParse(row.compaction)
    : undefined;
  const parsedRunGuard = row.runGuard
    ? botRunGuardOverrideSchema.safeParse(row.runGuard)
    : undefined;

  const isDefault = row.id === DEFAULT_BOT_ID;
  const fallbackPlugins = isDefault
    ? { ...DEFAULT_BOT_PLUGINS_CONFIG }
    : { ...CUSTOM_BOT_PLUGINS_CONFIG };
  const normalizedPlugins: BotPluginsConfig = parsedPlugins.success
    ? {
        mode: parsedPlugins.data.mode,
        installIds: [...new Set(parsedPlugins.data.installIds)],
        disabledInstallIds: [...new Set(parsedPlugins.data.disabledInstallIds)],
      }
    : fallbackPlugins;

  return {
    id: row.id,
    isDefault,
    name: row.name,
    avatarPath: row.avatarPath ?? null,
    description: row.description ?? null,
    instructions: row.instructions ?? null,
    defaultModel: row.defaultModel ?? null,
    defaultEffort: parsedEffort.success ? parsedEffort.data : null,
    defaultProjectId: row.defaultProjectId ?? null,
    workspaceDirOverride: row.workspaceDir ?? null,
    defaultApprovalPolicy: row.defaultApprovalPolicy ?? DEFAULT_APPROVAL_POLICY,
    allowRules: parseAllowRules(row.allowRules),
    // A row written before Bot management has six keys: the Default Bot reads
    // them as "bots on", and every custom Bot reads them as "bots off".
    toolGroups: normalizeToolGroups(
      row.toolGroups,
      isDefault ? DEFAULT_BOT_TOOL_GROUPS : CUSTOM_BOT_TOOL_GROUPS
    ),
    sandbox: parsedSandbox.success
      ? parsedSandbox.data
      : { ...DEFAULT_BOT_SANDBOX_CONFIG },
    env: row.env && typeof row.env === "object" ? { ...row.env } : {},
    skills: parsedSkills.success
      ? parsedSkills.data
      : { ...DEFAULT_BOT_SKILLS_CONFIG },
    mcp: parseBotMcpConfig(row.mcp),
    plugins: normalizedPlugins,
    delegation: parsedDelegation.success
      ? parsedDelegation.data
      : noneDelegation(),
    includeGlobalContext: row.includeGlobalContext,
    compaction: parsedCompaction?.success ? parsedCompaction.data : null,
    runGuard: parsedRunGuard?.success ? parsedRunGuard.data : null,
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
    allowRules: bot.allowRules,
    toolGroups: bot.toolGroups,
    sandbox: bot.sandbox,
    skills: bot.skills,
    mcp: bot.mcp,
    plugins: bot.plugins,
    delegation: bot.delegation,
    includeGlobalContext: bot.includeGlobalContext,
    compaction: bot.compaction,
    runGuard: bot.runGuard,
    envKeys: Object.keys(bot.env).toSorted(),
    homeDir: paths.getBotHomeDir(bot.id),
    workspaceDir: resolveBotWorkspaceDir(bot, paths),
    skillsDir: paths.getBotSkillsDir(bot.id),
  };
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
    plugins: { ...DEFAULT_BOT_PLUGINS_CONFIG },
    delegation: noneDelegation(),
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

export interface BotServiceDeps {
  readonly bots: BotRepository;
  /** Tell open clients that a Bot changed; the runtime owns the broadcast. */
  readonly notifyBotsChanged: (data: BotsChangedData) => void;
  readonly projects: ProjectRepository;
  readonly settings: SettingsService;
  readonly store: Pick<SQLiteStore, "listSessionsByBotOrDelegateBotId">;
  readonly sessionHost: Pick<SessionHost, "isSessionBusy" | "deleteSession">;
  readonly mcpHost: McpHost;
  readonly paths: DataPaths;
  /** Override the host home directory containing global skill roots (used by tests). */
  readonly skillHomeDir?: string;
  /** Cascade hook invoked after a Bot is soft-deleted (clears Bot-scoped Plugin config/secrets). */
  readonly onBotDeleted?: (botId: string) => Promise<void> | void;
}

/**
 * The Bots one Bot may delegate to, from the stored rows.
 *
 * The Bot Delegation policy decides it. Every reader of the authority calls this:
 * the prompt catalog, the `create-subagent` check, and the send-message
 * revocation check.
 */
export async function resolveDelegatableBots(
  bots: BotRepository,
  botId: string
): Promise<DelegatableBot[]> {
  const rows = await bots.listActive();
  const activeBots = rows.map((row) => normalizeBotRow(row));
  const parent = activeBots.find((bot) => bot.id === botId);
  if (parent === undefined) {
    return [];
  }

  return delegatableBotsOf(parent, activeBots);
}

/** Create the Bot domain service with explicit runtime dependencies. */
export function createBotService(deps: BotServiceDeps) {
  /** The Bot facts that resolving a private stdio server needs. */
  const stdioContext = (bot: NormalizedBot) => ({
    env: bot.env,
    workspaceDir: resolveBotWorkspaceDir(bot, deps.paths),
  });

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

  /**
   * Minimal Bot rows for Capabilities assignment UIs.
   *
   * Omits private `mcp.servers` and `env` so Capabilities never reads or
   * round-trips Bot-private credentials when assigning global items.
   */
  const listCapabilityAssignments = async () => {
    await ensureDefaultBot(deps.bots);
    const rows = await deps.bots.listActive();
    return rows.map((row) => {
      const bot = normalizeBotRow(row);
      return {
        id: bot.id,
        name: bot.name,
        avatarPath: bot.avatarPath,
        skills: bot.skills,
        mcp: {
          globalMode: bot.mcp.globalMode,
          globalServerIds: bot.mcp.globalServerIds,
        },
        plugins: bot.plugins,
      };
    });
  };

  /** Update only a Bot's global MCP inheritance while preserving its private servers server-side. */
  const updateBotGlobalMcp = async (input: UpdateBotGlobalMcpInput) => {
    const current = await resolveBotForRun(deps.bots, input.botId);
    const updated = await updateBot({
      botId: current.id,
      mcp: {
        globalMode: input.globalMode,
        globalServerIds: [...new Set(input.globalServerIds)],
        servers: current.mcp.servers,
      },
    });
    return {
      id: updated.id,
      mcp: {
        globalMode: updated.mcp.globalMode,
        globalServerIds: updated.mcp.globalServerIds,
      },
    };
  };

  /**
   * Every active Bot with its full safe view, the Default Bot first.
   *
   * The Bot management tools read this: a summary is not enough to choose a Bot
   * by its tool groups, and one call must not create directories on disk.
   */
  const listBotDetails = async (): Promise<BotDetail[]> => {
    await ensureDefaultBot(deps.bots);
    const rows = await deps.bots.listActive();
    return rows.map((row) => toBotDetail(normalizeBotRow(row), deps.paths));
  };

  /**
   * The Bots a person may put on this Bot's Delegation list.
   *
   * Every Bot but itself, in the order the Bot list shows them. The UI reads
   * this instead of filtering the roster itself, so the exclusion rule has one
   * home.
   */
  const listDelegationCandidates = async (
    botId: string
  ): Promise<BotSummary[]> => {
    const parent = await resolveBotForRun(deps.bots, botId);
    const rows = await deps.bots.listActive();
    return rows
      .map((row) => normalizeBotRow(row))
      .filter((bot) => bot.id !== parent.id)
      .map((bot) => toBotSummary(bot));
  };

  /**
   * One active Bot's detail without a write to disk.
   *
   * The settings screen calls {@link getBot}, which also creates the directories
   * it is about to show. A reader that only inspects a Bot, such as the Bot
   * management tools, calls this one.
   */
  const readBot = async (botId: string): Promise<BotDetail> =>
    toBotDetail(await resolveBotForRun(deps.bots, botId), deps.paths);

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
    deps.mcpHost.assertUnique({
      globalServers: settings.mcpServers,
      bots: [...activeBots.map((bot) => bot.mcp), mcp],
    });

    // A custom Bot starts from the custom default; the Bot management tools are
    // the caller that forces the `bots` group off.
    const toolGroups = normalizeToolGroups(
      input.toolGroups,
      CUSTOM_BOT_TOOL_GROUPS
    );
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
      ...(input.allowRules === undefined
        ? {}
        : { allowRules: dedupeAllowRules(input.allowRules) }),
      includeGlobalContext: input.includeGlobalContext ?? false,
      skills,
      mcp,
      plugins: input.plugins
        ? {
            mode: input.plugins.mode,
            installIds: [...new Set(input.plugins.installIds)],
            disabledInstallIds: [...new Set(input.plugins.disabledInstallIds)],
          }
        : { ...CUSTOM_BOT_PLUGINS_CONFIG },
      delegation: normalizeDelegation(input.delegation, id),
      toolGroups,
      sandbox,
      compaction: input.compaction ?? null,
      runGuard: input.runGuard ?? null,
      env: input.env ?? {},
    });

    const normalized = normalizeBotRow(row);
    deps.paths.ensureBotDirs(normalized.id, {
      isolateHome: normalized.sandbox.isolateHome,
    });
    deps.notifyBotsChanged({ action: "created", botId: normalized.id });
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
      deps.mcpHost.assertUnique({
        globalServers: settings.mcpServers,
        bots: activeBots.map((bot) =>
          bot.id === current.id ? nextMcp : bot.mcp
        ),
      });
    }

    let nextEnv = current.env;
    if (input.envPatch !== undefined) {
      const envMap = new Map(Object.entries(current.env));
      for (const [key, value] of Object.entries(input.envPatch)) {
        if (value === null) {
          envMap.delete(key);
        } else {
          envMap.set(key, value);
        }
      }
      nextEnv = Object.fromEntries(envMap);
    }

    const nextToolGroups =
      input.toolGroups !== undefined
        ? normalizeToolGroups(input.toolGroups, current.toolGroups)
        : current.toolGroups;
    const nextSandbox = input.sandbox ?? current.sandbox;

    // A change to the global MCP selection does not touch the private servers,
    // so the private connections and their stored tokens stay as they are. The
    // rule is the resolved list: env values can change what a stdio server runs.
    const currentStdio = stdioContext(current);
    const previousPrivate = resolveBotPrivateServers(current.mcp, currentStdio);
    const nextPrivate = resolveBotPrivateServers(nextMcp, {
      ...currentStdio,
      env: nextEnv,
    });

    if (JSON.stringify(previousPrivate) !== JSON.stringify(nextPrivate)) {
      // Reconcile before the row is written: tokens and connections must never
      // describe the old configuration while the new one is already stored.
      await deps.mcpHost.reconcile(previousPrivate, nextPrivate);
    }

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
      ...(input.allowRules === undefined
        ? {}
        : { allowRules: dedupeAllowRules(input.allowRules) }),
      ...(input.includeGlobalContext === undefined
        ? {}
        : { includeGlobalContext: input.includeGlobalContext }),
      ...(input.skills === undefined ? {} : { skills: input.skills }),
      ...(input.mcp === undefined ? {} : { mcp: nextMcp }),
      ...(input.plugins === undefined
        ? {}
        : {
            plugins: {
              mode: input.plugins.mode,
              installIds: [...new Set(input.plugins.installIds)],
              disabledInstallIds: [
                ...new Set(input.plugins.disabledInstallIds),
              ],
            },
          }),
      ...(input.delegation === undefined
        ? {}
        : { delegation: normalizeDelegation(input.delegation, current.id) }),
      ...(input.toolGroups === undefined ? {} : { toolGroups: nextToolGroups }),
      ...(input.sandbox === undefined ? {} : { sandbox: nextSandbox }),
      ...(input.compaction === undefined
        ? {}
        : { compaction: input.compaction }),
      ...(input.runGuard === undefined ? {} : { runGuard: input.runGuard }),
      ...(input.envPatch === undefined ? {} : { env: nextEnv }),
    });

    if (!updated) {
      throw new ApiError("BOT_NOT_FOUND", { data: { botId: input.botId } });
    }

    const normalized = normalizeBotRow(updated);
    deps.paths.ensureBotDirs(normalized.id, {
      isolateHome: normalized.sandbox.isolateHome,
    });

    deps.notifyBotsChanged({ action: "updated", botId: normalized.id });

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
    const sessions = await deps.store.listSessionsByBotOrDelegateBotId(botId);
    const owned = sessions.filter((session) => session.botId === botId);

    // Reject upfront when any session is running or waiting review (ADR 0032),
    // before deleting any sibling row; `deleteSession` catches races started afterward.
    for (const session of sessions) {
      if (
        deps.sessionHost.isSessionBusy(session.id) ||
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
    // A child session that ran this Bot belongs to the parent session's Bot: only
    // the sessions this Bot owns go with it (ADR 0032, Delegated Bot history).
    const mainFirst = [
      ...owned.filter((session) => session.kind === "main"),
      ...owned.filter((session) => session.kind !== "main"),
    ];

    for (const session of mainFirst) {
      if (deletedSessionIds.has(session.id)) {
        continue;
      }

      try {
        const result = await deps.sessionHost.deleteSession(session.id);
        for (const id of result.sessionIds) {
          deletedSessionIds.add(id);
        }
      } catch (error) {
        if (error instanceof ApiError && error.code === "SESSION_BUSY") {
          throw new ApiError("BOT_BUSY", {
            data: { botId, sessionId: session.id },
          });
        }
        throw error;
      }
    }

    // Reconcile before the row is written: the Bot's private servers must be gone
    // from the stored-token table and the connection manager together.
    await deps.mcpHost.reconcile(
      resolveBotPrivateServers(bot.mcp, stdioContext(bot)),
      []
    );

    await deps.bots.softDeleteRow(botId, new Date());
    await deps.onBotDeleted?.(botId);

    if (deleteFiles === true) {
      const botsRoot = resolve(deps.paths.getBotsRootDir());
      const homeDir = resolve(deps.paths.getBotHomeDir(botId));
      if (homeDir.startsWith(`${botsRoot}${sep}`)) {
        rmSync(homeDir, { recursive: true, force: true });
      }
    }

    deps.notifyBotsChanged({ action: "deleted", botId });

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
    disabledGlobalSkills: string[];
    /** Problems the scan met that belong to no single skill. */
    diagnostics: SkillDiagnostic[];
    skillsDir: string;
    homeDir: string;
  }> => {
    const bot = await resolveBotForRun(deps.bots, botId);
    const dirs = deps.paths.ensureBotDirs(bot.id, {
      isolateHome: bot.sandbox.isolateHome,
    });

    const botManager = new SkillManager({ dirs: SKILL_DIRS });

    const [botSkills, global, settings] = await Promise.all([
      botManager
        .loadSkills({
          projectDir: dirs.workspaceDir,
          botSkillsDir: dirs.skillsDir,
          scanProject: false,
          globalMode: "none",
        })
        .then(() => botManager.listUserAvailableSkills()),
      scanGlobalSkills(deps.skillHomeDir),
      deps.settings.getUserSettings(),
    ]);

    return {
      botSkills,
      globalSkills: global.skills,
      disabledGlobalSkills: settings.disabledGlobalSkills,
      diagnostics: [...botManager.scanDiagnostics, ...global.diagnostics],
      skillsDir: dirs.skillsDir,
      homeDir: dirs.homeDir,
    };
  };

  /** Return runtime status + OAuth authorization state for global and Bot-private MCP servers. */
  const getBotMcpStatuses = async (botId: string) => {
    const bot = await resolveBotForRun(deps.bots, botId);
    const settings = await deps.settings.getUserSettings();
    const resolvedPrivate = resolveBotPrivateServers(
      bot.mcp,
      stdioContext(bot)
    );

    const [privateServers, globalServers] = await Promise.all([
      deps.mcpHost.statusesWithAuth(resolvedPrivate),
      deps.mcpHost.statusesWithAuth(settings.mcpServers),
    ]);

    return { privateServers, globalServers };
  };

  /** Test connecting a candidate private MCP server in the Bot's runtime environment. */
  const testBotMcp = async (botId: string, server: McpServerConfig) => {
    const bot = await resolveBotForRun(deps.bots, botId);
    deps.paths.ensureBotDirs(bot.id, { isolateHome: bot.sandbox.isolateHome });
    const resolved = resolveBotStdioServer(server, stdioContext(bot));
    return await deps.mcpHost.test(resolved);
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
        return resolveBotStdioServer(match, stdioContext(bot));
      }
    }
    return undefined;
  };

  /** Remove deleted Install Record ids from every active Bot's plugin bindings. */
  const removePluginsFromAllBots = async (
    installIds: readonly string[]
  ): Promise<void> => {
    if (installIds.length === 0) {
      return;
    }
    const removed = new Set(installIds);
    const rows = await deps.bots.listActive();
    for (const row of rows) {
      const bot = normalizeBotRow(row);
      const nextInstallIds = bot.plugins.installIds.filter(
        (id) => !removed.has(id)
      );
      const nextDisabledIds = bot.plugins.disabledInstallIds.filter(
        (id) => !removed.has(id)
      );
      if (
        nextInstallIds.length !== bot.plugins.installIds.length ||
        nextDisabledIds.length !== bot.plugins.disabledInstallIds.length
      ) {
        await deps.bots.updateRow(bot.id, {
          plugins: {
            mode: bot.plugins.mode,
            installIds: nextInstallIds,
            disabledInstallIds: nextDisabledIds,
          },
        });
        deps.notifyBotsChanged({ action: "updated", botId: bot.id });
      }
    }
  };

  /** Add an Install Record id directly onto targeted Bots (when `defaultForAllBots === false`). */
  const assignPluginToBots = async (
    installId: string,
    botIds: readonly string[]
  ): Promise<void> => {
    const uniqueBotIds = [...new Set(botIds)];
    for (const botId of uniqueBotIds) {
      const row = await deps.bots.findById(botId);
      if (!row) {
        continue;
      }
      const bot = normalizeBotRow(row);
      const nextInstallIds = [
        ...new Set([...bot.plugins.installIds, installId]),
      ];
      const nextDisabledIds = bot.plugins.disabledInstallIds.filter(
        (id) => id !== installId
      );
      await deps.bots.updateRow(bot.id, {
        plugins: {
          mode: bot.plugins.mode,
          installIds: nextInstallIds,
          disabledInstallIds: nextDisabledIds,
        },
      });
      deps.notifyBotsChanged({ action: "updated", botId: bot.id });
    }
  };

  return {
    ensureDefaultBot: () => ensureDefaultBot(deps.bots),
    resolveBotForRun: (botId?: string) => resolveBotForRun(deps.bots, botId),
    listBots,
    listBotDetails,
    listCapabilityAssignments,
    readBot,
    getBot,
    listDelegationCandidates,
    createBot,
    updateBot,
    updateBotGlobalMcp,
    deleteBot,
    removePluginsFromAllBots,
    assignPluginToBots,
    listBotSkills,
    listGlobalSkills: () => listGlobalSkills(deps.skillHomeDir),
    getBotMcpStatuses,
    testBotMcp,
    findActiveBotMcpServer,
  };
}

export type BotService = ReturnType<typeof createBotService>;
