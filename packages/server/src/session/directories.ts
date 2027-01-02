import {
  BuiltinSkillSource,
  FileSystemContextSource,
  FileSystemSkillSource,
  loadSkillManager,
} from "@workspace/agent";
import type { SkillSource } from "@workspace/agent";
import type { SkillManager } from "@workspace/agent/skill";
import type { Sandbox } from "@workspace/sandbox";

import type { DataPaths } from "../config";
import type { BotRepository } from "../routers/bot/bot.repository";
import {
  resolveBotForRun,
  resolveBotWorkspaceDir,
} from "../routers/bot/bot.service";
import type { NormalizedBot } from "../routers/bot/bot.service";
import type { ProjectService } from "../routers/project/project.service";

export interface SessionDirectoryResolution {
  bot: NormalizedBot;
  botHomeDir: string;
  botWorkspaceDir: string;
  botSkillsDir: string;
  botIsolatedHomeDir?: string;
  /** Primary working directory for tools, review baseline, and terminal cwd. */
  primaryDir: string;
  /** All mounted workspace roots ordered primary-first, with Bot Workspace included cleanly. */
  projectDirs: [string, ...string[]];
  /** True when a Project is attached to the session; false when running in Bot Workspace directly. */
  hasProject: boolean;
}

/** Deduplicate directories preserving the first appearance order. */
function dedupeDirs(dirs: readonly string[]): [string, ...string[]] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const dir of dirs) {
    if (!seen.has(dir)) {
      seen.add(dir);
      unique.push(dir);
    }
  }
  const [first, ...rest] = unique;
  if (first === undefined) {
    throw new Error("At least one directory is required.");
  }
  return [first, ...rest];
}

/**
 * Create the authoritative resolver for Bot and Project session directories.
 *
 * Shared by session agent assembly, workspace file routes, terminal cwd,
 * review baseline, and session resource listing.
 */
export function createSessionDirectoryResolver(deps: {
  readonly bots: BotRepository;
  readonly projects: ProjectService;
  readonly paths: DataPaths;
}) {
  return async (input: {
    botId?: string;
    projectId?: string;
  }): Promise<SessionDirectoryResolution> => {
    const bot = await resolveBotForRun(deps.bots, input.botId);
    const dirs = deps.paths.ensureBotDirs(bot.id, {
      isolateHome: bot.sandbox.isolateHome,
    });
    const botWorkspaceDir = resolveBotWorkspaceDir(bot, deps.paths);

    if (input.projectId) {
      const projectDirs = await deps.projects.getProjectDirs(input.projectId);
      const [primaryDir] = projectDirs;
      return {
        bot,
        botHomeDir: dirs.homeDir,
        botWorkspaceDir,
        botSkillsDir: dirs.skillsDir,
        ...(bot.sandbox.isolateHome
          ? { botIsolatedHomeDir: dirs.isolatedHomeDir }
          : {}),
        primaryDir,
        projectDirs: dedupeDirs([...projectDirs, botWorkspaceDir]),
        hasProject: true,
      };
    }

    return {
      bot,
      botHomeDir: dirs.homeDir,
      botWorkspaceDir,
      botSkillsDir: dirs.skillsDir,
      ...(bot.sandbox.isolateHome
        ? { botIsolatedHomeDir: dirs.isolatedHomeDir }
        : {}),
      primaryDir: botWorkspaceDir,
      projectDirs: [botWorkspaceDir],
      hasProject: false,
    };
  };
}

export type SessionDirectoryResolver = ReturnType<
  typeof createSessionDirectoryResolver
>;

export interface SessionSkillOptions {
  /** Host global skill names disabled across every Bot. */
  readonly disabledGlobalSkills?: readonly string[];
  /** Override the host home directory containing global skill roots (used by tests). */
  readonly homeDir?: string;
  /** Override whether to scan Project skill directories (defaults to `dirs.hasProject`). */
  readonly scanProject?: boolean;
}

/**
 * The Bot scope that a session's skills resolve against. Both the loader options
 * and the file system source read it here, so the mapping is stated once.
 */
function botSkillScope(
  dirs: SessionDirectoryResolution,
  options: SessionSkillOptions = {}
) {
  return {
    botSkillsDir: dirs.botSkillsDir,
    scanProject: options.scanProject ?? dirs.hasProject,
    globalMode: dirs.bot.skills.globalMode,
    globalNames: dirs.bot.skills.globalNames,
    ...(options.disabledGlobalSkills === undefined
      ? {}
      : { disabledGlobalNames: options.disabledGlobalSkills }),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  };
}

/** Create the filesystem skill source matching a Bot session's directory scope. */
export function createBotSkillSource(
  dirs: SessionDirectoryResolution,
  options?: SessionSkillOptions
): FileSystemSkillSource {
  return new FileSystemSkillSource(botSkillScope(dirs, options));
}

/** Every skill source a session reads: filesystem scopes plus Built-in Skills. */
export function createSessionSkillSources(
  dirs: SessionDirectoryResolution,
  options?: SessionSkillOptions
): readonly SkillSource[] {
  return [createBotSkillSource(dirs, options), new BuiltinSkillSource()];
}

/** Build the skill manager visible to one session, including Built-in and optional Plugin Skills. */
export async function loadSessionSkillManager(
  dirs: SessionDirectoryResolution,
  options?: SessionSkillOptions & {
    readonly extraSources?: readonly SkillSource[];
    readonly sandbox?: Sandbox;
  }
): Promise<SkillManager> {
  const sources = [
    ...createSessionSkillSources(dirs, options),
    ...(options?.extraSources ?? []),
  ];
  return await loadSkillManager(sources, {
    projectDir: dirs.primaryDir,
    ...(options?.sandbox === undefined ? {} : { sandbox: options.sandbox }),
  });
}

/** Create the filesystem context source matching a Bot session's inheritance rules. */
export function createBotContextSource(
  dirs: SessionDirectoryResolution,
  options: { readonly scanProject?: boolean } = {}
): FileSystemContextSource {
  return new FileSystemContextSource({
    globalDirs: dirs.bot.includeGlobalContext ? undefined : [],
    botHomeDir: dirs.botHomeDir,
    scanProject: options.scanProject ?? dirs.hasProject,
  });
}
