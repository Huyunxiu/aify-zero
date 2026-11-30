import { mkdirSync } from "node:fs";
import { join } from "node:path";

export { resolveDataDir } from "@workspace/db";

/**
 * The version that writes a ledger record.
 *
 * A release sets `AIFY_VERSION`; a checkout reports `dev`, which is the honest answer and
 * not a number that looks like a release.
 */
export function getAppVersion(): string {
  const override = process.env.AIFY_VERSION?.trim();
  return override !== undefined && override.length > 0 ? override : "dev";
}

const SAFE_BOT_ID = /^[a-zA-Z0-9_-]+$/;

/** Validate a Bot identifier before deriving filesystem paths from it. */
export function assertSafeBotId(botId: string): string {
  if (!SAFE_BOT_ID.test(botId)) {
    throw new Error(`Invalid bot id: "${botId}".`);
  }
  return botId;
}

export interface EnsuredBotDirs {
  homeDir: string;
  workspaceDir: string;
  skillsDir: string;
  isolatedHomeDir: string;
}

/** Filesystem paths derived from one explicit `dataDir`. */
export interface DataPaths {
  readonly dataDir: string;
  getSessionDir(sessionId: string): string;
  getBotsRootDir(): string;
  getBotHomeDir(botId: string): string;
  getBotWorkspaceDir(botId: string): string;
  getBotSkillsDir(botId: string): string;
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

  const getBotsRootDir = (): string => join(dataDir, "bots");

  const getBotHomeDir = (botId: string): string =>
    join(getBotsRootDir(), assertSafeBotId(botId));

  const getBotWorkspaceDir = (botId: string): string =>
    join(getBotHomeDir(botId), "workspace");

  const getBotSkillsDir = (botId: string): string =>
    join(getBotHomeDir(botId), "skills");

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
    const isolatedHomeDir = getBotIsolatedHomeDir(botId);

    mkdirSync(homeDir, { recursive: true });
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(skillsDir, { recursive: true });
    mkdirSync(getBotAssetsDir(botId), { recursive: true });
    if (options?.isolateHome) {
      mkdirSync(isolatedHomeDir, { recursive: true });
    }

    return { homeDir, workspaceDir, skillsDir, isolatedHomeDir };
  };

  return {
    dataDir,
    getSessionDir,
    getBotsRootDir,
    getBotHomeDir,
    getBotWorkspaceDir,
    getBotSkillsDir,
    getBotIsolatedHomeDir,
    getBotAssetsDir,
    getSessionAssetsDir,
    ensureBotDirs,
  };
}
