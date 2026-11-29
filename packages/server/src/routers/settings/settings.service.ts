import { timeZoneOrHost } from "@workspace/agent";
import type z from "zod";

import type { McpRuntime } from "../../mcp/registry";
import {
  assertUniqueMcpAcrossGlobalAndBots,
  parseBotMcpConfig,
} from "../../mcp/validate";
import type { BotRepository } from "../bot/bot.repository";
import type { DictRepository } from "../dict/dict.repository";
import { providerKey } from "./provider-key";
import { normalizeUserSettings } from "./settings.normalize";
import { USER_SETTINGS_DEFAULTS } from "./settings.schema";
import type {
  ConfiguredModel,
  ModelRef,
  UserSettings,
  updateUserSettingsSchema,
} from "./settings.schema";

const USER_SETTINGS_CODE = "user.settings";
const USER_SETTINGS_NAME = "User Settings";

export type UpdateUserSettingsInput = z.infer<typeof updateUserSettingsSchema>;

/** Create a user settings service bound to explicit repositories and MCP runtime. */
export function createSettingsService(deps: {
  readonly dict: DictRepository;
  readonly bots: BotRepository;
  readonly mcp: McpRuntime;
}) {
  /**
   * Ensure the user.settings dict entry exists, creating it with defaults if not.
   *
   * Stored settings always pass through the schema so newly added defaults are
   * populated in one place.
   */
  const ensureUserSettings = async (): Promise<UserSettings> => {
    const existing = await deps.dict.findByCode(USER_SETTINGS_CODE);
    if (existing) {
      return normalizeUserSettings(existing.content, USER_SETTINGS_DEFAULTS);
    }

    await deps.dict.create({
      code: USER_SETTINGS_CODE,
      name: USER_SETTINGS_NAME,
      content: USER_SETTINGS_DEFAULTS,
    });
    return USER_SETTINGS_DEFAULTS;
  };

  /** Persist updated settings back to the dict store. */
  const saveUserSettings = async (
    settings: UserSettings
  ): Promise<UserSettings> => {
    const parsed = normalizeUserSettings(settings, USER_SETTINGS_DEFAULTS);
    await deps.dict.update(USER_SETTINGS_CODE, { content: parsed });
    return parsed;
  };

  const getUserSettings = async (): Promise<UserSettings> =>
    await ensureUserSettings();

  const updateUserSettings = async (
    input: UpdateUserSettingsInput
  ): Promise<UserSettings> => {
    const current = await ensureUserSettings();
    // Ignore explicit undefined fields so partial patches never clear saved values.
    const patch = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined)
    );
    const merged = { ...current, ...patch };

    const touchedMcp = input.mcpServers !== undefined;
    if (touchedMcp) {
      // Check uniqueness across globals and every active Bot when global MCP servers change.
      const activeRows = await deps.bots.listActive();
      const bots = activeRows.map((row) => ({
        id: row.id,
        mcp: parseBotMcpConfig(row.mcp),
      }));
      assertUniqueMcpAcrossGlobalAndBots({
        globalServers: merged.mcpServers,
        bots,
      });
    }

    const saved = await saveUserSettings(merged);

    if (touchedMcp) {
      // Drop credentials for MCP Servers whose URL or auth mode changed.
      await deps.mcp.pruneStaleCredentials(
        current.mcpServers,
        saved.mcpServers
      );

      // Mark connections invalid; active turns finish with the old snapshot and reconnect next turn.
      deps.mcp.manager.invalidate();
    }

    return saved;
  };

  /** Resolve the effective IANA Time Zone: configured setting first, otherwise host time zone. */
  const resolveTimeZone = async (): Promise<string> => {
    const settings = await ensureUserSettings();
    return timeZoneOrHost(settings.timeZone);
  };

  /** Find an active configured Model together with its active Provider. */
  const findConfiguredModel = async (
    ref: ModelRef
  ): Promise<ConfiguredModel | undefined> => {
    const settings = await ensureUserSettings();
    const provider = settings.providers.find(
      (entry) => entry.id === ref.providerId
    );
    const model = provider?.models.find((entry) => entry.id === ref.modelId);
    if (!provider?.active || !model?.active) {
      return undefined;
    }
    // Validate that the Provider Key resolves now so missing env vars fail before queueing a run.
    void providerKey(provider);
    return { ref, provider, model };
  };

  return {
    getUserSettings,
    updateUserSettings,
    resolveTimeZone,
    findConfiguredModel,
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;
