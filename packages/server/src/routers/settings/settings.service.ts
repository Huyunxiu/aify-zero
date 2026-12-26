import { timeZoneOrHost } from "@workspace/agent";
import type { BotMcpConfig } from "@workspace/agent-client";
import type z from "zod";

import type { McpHost } from "../../mcp/host";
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

/** Create a user settings service bound to explicit repositories and the MCP host. */
export function createSettingsService(deps: {
  readonly dict: DictRepository;
  readonly listBotMcpScopes: () => Promise<readonly BotMcpConfig[]>;
  readonly mcpHost: McpHost;
  readonly onDirectExposureChanged?: () => Promise<void>;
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

  // Serialize read-modify-write updates so concurrent patches never lose edits.
  let writeChain: Promise<unknown> = Promise.resolve();
  const serializeWrite = <T>(work: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(work, work);
    writeChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const getUserSettings = async (): Promise<UserSettings> =>
    await ensureUserSettings();

  const applyUserSettingsPatch = async (
    input: UpdateUserSettingsInput,
    options?: { readonly skipDirectExposureCallback?: boolean }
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
      deps.mcpHost.assertUnique({
        globalServers: merged.mcpServers,
        bots: await deps.listBotMcpScopes(),
      });

      // Reconcile before the save: stored tokens and connections must never describe
      // the old configuration while the new one is already persisted.
      await deps.mcpHost.reconcile(current.mcpServers, merged.mcpServers);
    }

    const saved = await saveUserSettings(merged);
    if (
      input.directExposureMcpIds !== undefined &&
      !options?.skipDirectExposureCallback
    ) {
      await deps.onDirectExposureChanged?.();
    }
    return saved;
  };

  const updateUserSettings = (
    input: UpdateUserSettingsInput
  ): Promise<UserSettings> =>
    serializeWrite(async () => await applyUserSettingsPatch(input));

  const mutateUserSettings = (
    updater: (
      current: UserSettings
    ) => UpdateUserSettingsInput | Promise<UpdateUserSettingsInput>,
    options?: { readonly skipDirectExposureCallback?: boolean }
  ): Promise<UserSettings> =>
    serializeWrite(async () => {
      const current = await ensureUserSettings();
      const patch = await updater(current);
      return await applyUserSettingsPatch(patch, options);
    });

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
    mutateUserSettings,
    resolveTimeZone,
    findConfiguredModel,
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;
