import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  readUpdatePreferences,
  writeUpdatePreferences,
} from "../src/updater/preferences";

const tempDirs: string[] = [];

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "aify-updater-prefs-"));
  tempDirs.push(dir);
  return dir;
};

describe("updater preferences", () => {
  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
    );
  });

  it("falls back to automatic mode and version-derived channel when missing or corrupt", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "update-preferences.json");

    await expect(
      readUpdatePreferences(filePath, "0.0.1-beta.1")
    ).resolves.toStrictEqual({
      mode: "automatic",
      channel: "beta",
    });
    await expect(
      readUpdatePreferences(filePath, "0.0.1")
    ).resolves.toStrictEqual({
      mode: "automatic",
      channel: "stable",
    });

    await writeFile(filePath, "{bad json", "utf-8");
    await expect(
      readUpdatePreferences(filePath, "0.0.1")
    ).resolves.toStrictEqual({
      mode: "automatic",
      channel: "stable",
    });
  });

  it("persists valid preferences atomically", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "nested", "update-preferences.json");

    await writeUpdatePreferences(filePath, {
      mode: "manual",
      channel: "stable",
    });

    const raw = JSON.parse(await readFile(filePath, "utf-8")) as unknown;
    expect(raw).toStrictEqual({ mode: "manual", channel: "stable" });
    await expect(
      readUpdatePreferences(filePath, "0.0.1-beta.1")
    ).resolves.toStrictEqual({
      mode: "manual",
      channel: "stable",
    });
  });
});
