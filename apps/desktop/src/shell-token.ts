/**
 * The Access Token of the desktop shell itself.
 *
 * The shell is a device: it subscribes to the outbox even while the window is
 * hidden, so it needs a credential of its own. It takes the token the server mints
 * on the first run, keeps it in the user data directory, and presents it from then
 * on. A later run mints nothing, so this file is the shell's only copy.
 *
 * The file is 0600. A token that a copy of the file reveals is no different from a
 * token the database reveals: both need read access as the same user.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { app } from "electron";

const TOKEN_FILE = "access-token";

const tokenPath = (): string => path.join(app.getPath("userData"), TOKEN_FILE);

/** The stored token, or `undefined` when this is a fresh install. */
export const readShellToken = (): string | undefined => {
  try {
    const value = readFileSync(tokenPath(), "utf-8").trim();

    return value === "" ? undefined : value;
  } catch {
    return undefined;
  }
};

/**
 * Store the token, unless one is already stored.
 *
 * The first run wins: a token minted later belongs to another device and must not
 * replace this one.
 *
 * @param token - The token the server minted for this run.
 */
export const rememberShellToken = (token: string): void => {
  if (readShellToken() !== undefined) {
    return;
  }

  const file = tokenPath();

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${token}\n`, { encoding: "utf-8", mode: 0o600 });
};
