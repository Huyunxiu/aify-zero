import { mkdirSync } from "node:fs";
import { join } from "node:path";

export { resolveDataDir } from "@workspace/db";

const SAFE_BOT_ID = /^[a-zA-Z0-9_-]+$/;
const SAFE_PROJECT_ID = /^[a-zA-Z0-9_-]+$/;

/** Validate a Bot identifier before deriving filesystem paths from it. */
export function assertSafeBotId(botId: string): string {
  if (!SAFE_BOT_ID.test(botId)) {
    throw new Error(`Invalid bot id: "${botId}".`);
  }
  return botId;
}

/** Validate a Project identifier before deriving filesystem paths from it. */
export function assertSafeProjectId(projectId: string): string {
  if (!SAFE_PROJECT_ID.test(projectId)) {
    throw new Error(`Invalid project id: "${projectId}".`);
  }
  return projectId;
}

export interface EnsuredBotDirs {
  homeDir: string;
  workspaceDir: string;
  skillsDir: string;
  memoryDir: string;
  isolatedHomeDir: string;
}

/** Filesystem paths derived from one explicit `dataDir`. */
export interface DataPaths {
  readonly dataDir: string;
  getSessionDir(sessionId: string): string;
  getOperatorMemoryDir(): string;
  getProjectMemoryDir(projectId: string): string;
  getBotsRootDir(): string;
  getBotHomeDir(botId: string): string;
  getBotWorkspaceDir(botId: string): string;
  getBotSkillsDir(botId: string): string;
  getBotMemoryDir(botId: string): string;
  getBotIsolatedHomeDir(botId: string): string;
  getBotAssetsDir(botId: string): string;
  getSessionAssetsDir(sessionId: string): string;
  ensureBotDirs(
    botId: string,
    options?: { isolateHome?: boolean }
  ): EnsuredBotDirs;
}

/** Create path helpers bound to an explicit `dataDir` without reading global env. */
export function createDataPaths(dataDir: string): DataPaths {
  const getSessionDir = (sessionId: string): string =>
    join(dataDir, "sessions", sessionId);

  const getOperatorMemoryDir = (): string => join(dataDir, "memory");

  const getProjectMemoryDir = (projectId: string): string =>
    join(dataDir, "projects", assertSafeProjectId(projectId), "memory");

  const getBotsRootDir = (): string => join(dataDir, "bots");

  const getBotHomeDir = (botId: string): string =>
    join(getBotsRootDir(), assertSafeBotId(botId));

  const getBotWorkspaceDir = (botId: string): string =>
    join(getBotHomeDir(botId), "workspace");

  const getBotSkillsDir = (botId: string): string =>
    join(getBotHomeDir(botId), "skills");

  const getBotMemoryDir = (botId: string): string =>
    join(getBotHomeDir(botId), "memory");

  const getBotIsolatedHomeDir = (botId: string): string =>
    join(getBotHomeDir(botId), "home");

  const getBotAssetsDir = (botId: string): string =>
    join(getBotHomeDir(botId), "assets");

  const getSessionAssetsDir = (sessionId: string): string =>
    join(getSessionDir(sessionId), "assets");

  const ensureBotDirs = (
    botId: string,
    options?: { isolateHome?: boolean }
  ): EnsuredBotDirs => {
    const homeDir = getBotHomeDir(botId);
    const workspaceDir = getBotWorkspaceDir(botId);
    const skillsDir = getBotSkillsDir(botId);
    const memoryDir = getBotMemoryDir(botId);
    const isolatedHomeDir = getBotIsolatedHomeDir(botId);

    mkdirSync(homeDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(skillsDir, { recursive: true });
    mkdirSync(memoryDir, { recursive: true });
    mkdirSync(getBotAssetsDir(botId), { recursive: true });
    if (options?.isolateHome) {
      mkdirSync(isolatedHomeDir, { recursive: true });
    }

    return { homeDir, workspaceDir, skillsDir, memoryDir, isolatedHomeDir };
  };

  return {
    dataDir,
    getSessionDir,
    getOperatorMemoryDir,
    getProjectMemoryDir,
    getBotsRootDir,
    getBotHomeDir,
    getBotWorkspaceDir,
    getBotSkillsDir,
    getBotMemoryDir,
    getBotIsolatedHomeDir,
    getBotAssetsDir,
    getSessionAssetsDir,
    ensureBotDirs,
  };
}
