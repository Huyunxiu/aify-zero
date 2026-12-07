import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { closeDb, createDb, migrateDb } from "@workspace/db";
import type { Database } from "@workspace/db";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { createMcpHost } from "../src/mcp/host";
import type { McpHost } from "../src/mcp/host";
import { createDictRepository } from "../src/routers/dict/dict.repository";
import { normalizeUserSettings } from "../src/routers/settings/settings.normalize";
import {
  updateUserSettingsSchema,
  USER_SETTINGS_DEFAULTS,
} from "../src/routers/settings/settings.schema";
import { createSettingsService } from "../src/routers/settings/settings.service";
import type { SettingsService } from "../src/routers/settings/settings.service";

const provider = {
  active: true,
  apiKey: "sk-test",
  baseURL: "https://api.example.com",
  id: "openai",
  models: [{ id: "gpt-5", name: "GPT-5" }],
  name: "OpenAI",
  protocol: "openai-responses" as const,
};

describe("settings Shortcuts", () => {
  let directory: string;
  let db: Database;
  let host: McpHost;
  let settings: SettingsService;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "aify-settings-shortcuts-"));
    db = createDb({ url: `file:${path.join(directory, "test.db")}` });
    await migrateDb(db);
    host = createMcpHost({ db });
    settings = createSettingsService({
      dict: createDictRepository(db),
      listBotMcpScopes: () => Promise.resolve([]),
      mcpHost: host,
    });
  });

  afterEach(async () => {
    await host.close();
    closeDb(db);
    await rm(directory, { recursive: true, force: true });
  });

  test("a fresh settings row starts with no customizations", async () => {
    const stored = await settings.getUserSettings();

    expect(stored.shortcuts).toStrictEqual({});
  });

  test("a customized binding survives a read and keeps the other settings", async () => {
    await settings.updateUserSettings(
      updateUserSettingsSchema.parse({ providers: [provider] })
    );

    const patch = updateUserSettingsSchema.parse({
      shortcuts: { "new-session": { key: "KeyK", modifiers: ["alt"] } },
    });
    await settings.updateUserSettings(patch);

    const stored = await settings.getUserSettings();
    expect(stored.shortcuts).toStrictEqual({
      "new-session": { key: "KeyK", modifiers: ["alt"] },
    });
    expect(stored.providers).toHaveLength(1);
    expect(stored.mcpServers).toStrictEqual([]);
  });

  test("a cleared binding survives a read", async () => {
    await settings.updateUserSettings(
      updateUserSettingsSchema.parse({
        shortcuts: { "new-session": null },
      })
    );

    await expect(settings.getUserSettings()).resolves.toMatchObject({
      shortcuts: { "new-session": null },
    });
  });

  test("a stored row without shortcuts reads as the default", () => {
    const stored = normalizeUserSettings(
      { theme: "dark" },
      USER_SETTINGS_DEFAULTS
    );

    expect(stored.shortcuts).toStrictEqual({});
  });

  test("read normalization drops unknown ids and malformed entries", () => {
    const stored = normalizeUserSettings(
      {
        shortcuts: {
          "new-session": { key: 7, modifiers: ["mod"] },
          "open-settings": null,
          "unknown-action": { key: "KeyN", modifiers: ["mod"] },
        },
      },
      USER_SETTINGS_DEFAULTS
    );

    expect(stored.shortcuts).toStrictEqual({ "open-settings": null });
  });

  test("a shortcuts patch replaces the whole map, as the client sends it", async () => {
    await settings.updateUserSettings(
      updateUserSettingsSchema.parse({
        shortcuts: { "new-session": { key: "KeyK", modifiers: ["alt"] } },
      })
    );
    await settings.updateUserSettings(
      updateUserSettingsSchema.parse({
        shortcuts: { "open-settings": { key: "KeyP", modifiers: ["alt"] } },
      })
    );

    const stored = await settings.getUserSettings();
    expect(stored.shortcuts).toStrictEqual({
      "open-settings": { key: "KeyP", modifiers: ["alt"] },
    });
  });

  test("a cleared Shortcut frees its keys for another Shortcut", async () => {
    await settings.updateUserSettings(
      updateUserSettingsSchema.parse({
        shortcuts: {
          "new-session": { key: "Comma", modifiers: ["mod", "alt"] },
          "open-settings": null,
        },
      })
    );

    const stored = await settings.getUserSettings();
    expect(stored.shortcuts).toStrictEqual({
      "new-session": { key: "Comma", modifiers: ["mod", "alt"] },
      "open-settings": null,
    });
  });

  test("a stored conflicting map drops the later Shortcut", async () => {
    const dict = createDictRepository(db);
    await dict.create({
      code: "user.settings",
      name: "User Settings",
      content: {
        ...USER_SETTINGS_DEFAULTS,
        shortcuts: {
          "new-session": { key: "KeyJ", modifiers: ["mod", "shift"] },
          "open-settings": { key: "KeyJ", modifiers: ["mod", "shift"] },
        },
      },
    });

    const stored = await settings.getUserSettings();
    expect(stored.shortcuts).toStrictEqual({
      "new-session": { key: "KeyJ", modifiers: ["mod", "shift"] },
    });
  });

  test("the API refuses a reserved combination", () => {
    expect(() =>
      updateUserSettingsSchema.parse({
        shortcuts: { "new-session": { key: "KeyC", modifiers: ["mod"] } },
      })
    ).toThrow(/reserved/u);
  });

  test("the API refuses a combination that another Shortcut uses", () => {
    expect(() =>
      updateUserSettingsSchema.parse({
        shortcuts: {
          "open-settings": { key: "KeyN", modifiers: ["ctrl", "alt"] },
        },
      })
    ).toThrow(/is used by another Shortcut/u);
  });

  test("the API refuses a binding without Mod, Alt, or Ctrl", () => {
    expect(() =>
      updateUserSettingsSchema.parse({
        shortcuts: { "new-session": { key: "KeyN", modifiers: ["shift"] } },
      })
    ).toThrow(/needs Mod, Alt, or Ctrl/u);
  });
});
