/**
 * Name the native packages and the browser this repository needs, and the command that
 * installs whatever is missing.
 *
 * A store that skipped optional platform packages makes `vp check`, `vp test` and
 * `vp run -r build` fail in files a change never touched. That failure reads as if the
 * change broke something, so this command says what is absent instead.
 *
 * Usage: `vp run doctor`.
 */
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

import { findInRepository } from "./repo-paths.js";

const scriptRequire = createRequire(import.meta.url);

interface Requirement {
  /** What the package is for, in the words of the symptom it causes. */
  readonly name: string;
  /** The directories that can hold the package, in the order to try. */
  readonly directories: readonly string[];
  /** The name prefix of one platform package inside that directory. */
  readonly prefix: string;
  /** The commands that install it, one per line. */
  readonly fix: readonly string[];
  /** A runtime check when the package exists. Returns a warning, or undefined. */
  readonly probe?: () => Promise<string | undefined>;
}

const INSTALL = ["CI=true vp install --frozen-lockfile"];

/** The per-user cache that Playwright fills when nothing sets a path. */
function defaultBrowserCache(): string {
  if (process.platform === "darwin") {
    return path.join(homedir(), "Library", "Caches", "ms-playwright");
  }
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? homedir(), "ms-playwright");
  }
  return path.join(homedir(), ".cache", "ms-playwright");
}

/**
 * The directories that can hold the browser, in the order to try.
 *
 * The repository copy comes first: `docs/testing/e2e.md` puts the browser there when a
 * Linux machine has no root, and that copy needs `LD_LIBRARY_PATH` at run time.
 */
function browserCaches(): readonly string[] {
  const override = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (override !== undefined && override.length > 0) {
    return [override];
  }
  const repository = findInRepository(path.join(".e2e", "browsers"));
  return repository === undefined
    ? [defaultBrowserCache()]
    : [repository, defaultBrowserCache()];
}

/** The browser install commands of this platform, without a root requirement. */
const BROWSER_FIX: readonly string[] =
  process.platform === "linux"
    ? [
        "PLAYWRIGHT_BROWSERS_PATH=$PWD/.e2e/browsers vp exec playwright install chromium",
        "vp exec playwright install-deps --dry-run   # lists the library packages",
        "dpkg-deb -x <package>.deb .e2e/sysroot      # one call per package",
        "then set LD_LIBRARY_PATH at run time. See docs/testing/e2e.md.",
        "With root, `vp exec playwright install --with-deps chromium` needs neither step.",
      ]
    : ["vp exec playwright install chromium"];

/** Start and stop one shell PTY to catch a sandbox that blocks the native call. */
async function probeTerminalPty(): Promise<string | undefined> {
  if (process.platform === "win32") {
    return undefined;
  }
  try {
    const { spawnShellPty } =
      await import("../packages/server/src/terminal/pty.js");
    const pty = spawnShellPty({
      args: ["-c", "true"],
      cols: 80,
      cwd: process.cwd(),
      rows: 24,
      shell: "/bin/sh",
    });
    pty.kill();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** A global vp launcher must find TypeScript through its own NODE_PATH. */
function probeGlobalVitePlus(): string | undefined {
  const nodePath = process.env.NODE_PATH;
  if (
    nodePath === undefined ||
    nodePath === "" ||
    !nodePath.includes("vite-plus")
  ) {
    return undefined;
  }

  try {
    scriptRequire.resolve("typescript", {
      paths: nodePath.split(path.delimiter),
    });
    return undefined;
  } catch {
    return "global vp cannot load TypeScript; run tasks with `pnpm exec vp` or install typescript for the global vp";
  }
}

const REQUIREMENTS: readonly Requirement[] = [
  {
    name: "sharp platform package (image decoding)",
    directories: [path.join("node_modules", "@img")],
    prefix: `sharp-${process.platform}`,
    fix: INSTALL,
  },
  {
    name: "libsql native binding (database)",
    directories: [path.join("node_modules", "@libsql")],
    prefix: `${process.platform}-`,
    fix: INSTALL,
  },
  {
    name: "node-pty platform package (terminal)",
    directories: [path.join("node_modules", "@lydell")],
    prefix: `node-pty-${process.platform}`,
    fix: INSTALL,
    probe: probeTerminalPty,
  },
  {
    name: "typescript (package builds)",
    directories: [path.join("node_modules", "typescript")],
    prefix: "package.json",
    fix: INSTALL,
  },
  {
    name: "Playwright Chromium (e2e)",
    directories: browserCaches(),
    prefix: "chromium-",
    fix: BROWSER_FIX,
  },
];

function present(requirement: Requirement): boolean {
  return requirement.directories.some(
    (directory) =>
      existsSync(directory) &&
      readdirSync(directory).some((entry) =>
        entry.startsWith(requirement.prefix)
      )
  );
}

let missing = 0;
const runtimeWarnings: string[] = [];

for (const requirement of REQUIREMENTS) {
  if (!present(requirement)) {
    missing += 1;
    console.error(`MISS  ${requirement.name}`);
    console.error(`      ${requirement.directories.join(" or ")}`);
    for (const line of requirement.fix) {
      console.error(`      fix: ${line}`);
    }
    continue;
  }

  console.log(`ok    ${requirement.name}`);
  const problem = await requirement.probe?.();
  if (problem !== undefined) {
    runtimeWarnings.push(`${requirement.name}: ${problem}`);
  }
}

const globalVitePlusProblem = probeGlobalVitePlus();

for (const warning of runtimeWarnings) {
  console.warn(`WARN  ${warning}`);
}
if (globalVitePlusProblem !== undefined) {
  console.warn(`WARN  ${globalVitePlusProblem}`);
}

if (missing === 0) {
  console.log("[doctor] every native package and the browser are in place");
  if (runtimeWarnings.length > 0) {
    console.log(
      "[doctor] the terminal PTY is blocked here; the terminal tests skip in this shell"
    );
  }
  if (globalVitePlusProblem !== undefined) {
    console.log(
      "[doctor] use the project-local vp for build tasks: `pnpm exec vp run ready`"
    );
  }
} else {
  console.error(
    `[doctor] ${missing} requirement(s) missing. See docs/development/environment.md, ` +
      "and docs/testing/e2e.md for the browser."
  );
  process.exitCode = 1;
}
