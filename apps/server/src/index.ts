/**
 * Standalone API server process entrypoint.
 *
 * `vp run dev:server` / `vp run dev:api` start from here; Electron uses Forge's
 * `server-entry.js`, and both delegate to `runServerProcess()`.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { resolveDevelopmentDatabaseUrl } from "@workspace/db/paths";
import { runServerProcess } from "@workspace/server/serve";
import { RIPGREP_PATH_ENV } from "@workspace/shared/constants";
import { HOST_VERSION_ENV } from "@workspace/shared/plugin";
import dotenv from "dotenv";

declare const __AIFY_HOST_VERSION__: string | undefined;

const sourceDirectory = import.meta.dirname;
// Both `src/` and built `dist/` sit directly inside `apps/server/`.
const appDirectory = resolve(sourceDirectory, "..");
const workspaceRoot = resolve(appDirectory, "../..");

dotenv.config({
  path: [resolve(appDirectory, ".env"), resolve(workspaceRoot, ".env")],
  quiet: true,
});

// Packaged builds stage `rg` in `dist/bin/` beside `dist/index.js`. Point the
// agent's search tools at it explicitly so deployed servers never depend on
// host PATH. Development (`src/index.ts`) has no staged binary and lets
// `@workspace/agent` resolve `@vscode/ripgrep` or `PATH`.
const bundledRipgrep = resolve(
  sourceDirectory,
  "bin",
  process.platform === "win32" ? "rg.exe" : "rg"
);

if (
  existsSync(bundledRipgrep) &&
  (process.env[RIPGREP_PATH_ENV] === undefined ||
    process.env[RIPGREP_PATH_ENV] === "")
) {
  process.env[RIPGREP_PATH_ENV] = bundledRipgrep;
}

// Pin the Development Database to this checkout root so git worktrees do not collide on `~/.aify-zero`.
process.env.DATABASE_URL = resolveDevelopmentDatabaseUrl(workspaceRoot);

function resolveHostVersion(): string | undefined {
  const configured = process.env[HOST_VERSION_ENV]?.trim();
  if (configured !== undefined && configured !== "") {
    return undefined;
  }
  if (
    typeof __AIFY_HOST_VERSION__ === "string" &&
    __AIFY_HOST_VERSION__ !== ""
  ) {
    return __AIFY_HOST_VERSION__;
  }
  try {
    const desktopPackage = JSON.parse(
      readFileSync(resolve(appDirectory, "../desktop/package.json"), "utf-8")
    ) as { version?: unknown };
    return typeof desktopPackage.version === "string"
      ? desktopPackage.version
      : undefined;
  } catch {
    return undefined;
  }
}

const hostVersion = resolveHostVersion();
await runServerProcess(hostVersion === undefined ? {} : { hostVersion });
