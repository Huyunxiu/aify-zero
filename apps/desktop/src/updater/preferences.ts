import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { UpdatePreferencesSchema } from "@workspace/shared/desktop-update";
import type { UpdatePreferences } from "@workspace/shared/desktop-update";

import { defaultChannelForVersion } from "./semver";

/** File name for desktop update preferences inside `app.getPath("userData")`. */
export const UPDATE_PREFERENCES_FILENAME = "update-preferences.json";

/** Build default preferences for a machine with no saved file. */
export function defaultUpdatePreferences(
  currentVersion: string
): UpdatePreferences {
  return {
    mode: "automatic",
    channel: defaultChannelForVersion(currentVersion),
  };
}

/** Read and validate persisted update preferences, falling back to defaults. */
export async function readUpdatePreferences(
  filePath: string,
  currentVersion: string
): Promise<UpdatePreferences> {
  try {
    const raw = await readFile(filePath, "utf-8");
    const parsed = UpdatePreferencesSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // Missing or unreadable preferences fall back to defaults.
  }

  return defaultUpdatePreferences(currentVersion);
}

/** Atomically write validated update preferences to disk. */
export async function writeUpdatePreferences(
  filePath: string,
  preferences: UpdatePreferences
): Promise<void> {
  const validated = UpdatePreferencesSchema.parse(preferences);
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true });

  const tempPath = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(
      tempPath,
      `${JSON.stringify(validated, null, 2)}\n`,
      "utf-8"
    );
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
