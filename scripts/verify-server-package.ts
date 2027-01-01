/**
 * Boot the staged standalone server and prove its baked-in host version reaches
 * Plugin `minHostVersion` checks.
 *
 * Copies `apps/server/dist` to a temporary directory with no desktop package
 * beside it, so the server must use the version Vite embedded at build time.
 * Accepts the current desktop version and rejects one patch higher through the
 * public `plugin/linkLocal` RPC.
 *
 * Usage:
 *   vp run @workspace/server-app#build
 *   vp run verify:server-package
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { HOST_VERSION_ENV } from "@workspace/shared/plugin";

import {
  BUNDLED_BUILTIN_PLUGINS,
  FORBIDDEN_STDIO_BUNDLE_SYMBOLS,
} from "./builtin-plugin-catalog";

const ROOT = path.resolve(import.meta.dirname, "..");
const SERVER_DIST = path.join(ROOT, "apps", "server", "dist");
const DESKTOP_PACKAGE = path.join(ROOT, "apps", "desktop", "package.json");

const readDesktopVersion = (): string => {
  const parsed = JSON.parse(readFileSync(DESKTOP_PACKAGE, "utf-8")) as {
    version?: unknown;
  };
  if (typeof parsed.version !== "string" || parsed.version.trim() === "") {
    throw new Error("apps/desktop/package.json has no version");
  }
  return parsed.version.trim();
};

/** The next SemVer after `version`: drop a prerelease, else raise the patch. */
const nextVersion = (version: string): string => {
  const match =
    /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.exec(
      version
    );
  if (match === null) {
    throw new Error(`desktop version is not SemVer: ${version}`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return version.includes("-")
    ? `${major}.${minor}.${patch}`
    : `${major}.${minor}.${patch + 1}`;
};

const writeSkill = (directory: string): void => {
  mkdirSync(path.join(directory, "skills", "alpha"), { recursive: true });
  writeFileSync(
    path.join(directory, "skills", "alpha", "SKILL.md"),
    "---\nname: alpha\ndescription: Packaged server smoke\n---\nBody"
  );
};

const writePlugin = (
  directory: string,
  name: string,
  minHostVersion: string
) => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, "aify-plugin.json"),
    `${JSON.stringify({
      manifestVersion: 1,
      name,
      version: "1.0.0",
      minHostVersion,
    })}\n`
  );
  writeSkill(directory);
};

const waitForLine = async (
  child: ChildProcess,
  output: () => string,
  pattern: RegExp,
  label: string,
  timeoutMs = 60_000
): Promise<RegExpExecArray> => {
  const deadline = Date.now() + timeoutMs;
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  while (Date.now() < deadline) {
    const match = pattern.exec(output());
    if (match !== null) {
      return match;
    }
    if (exited) {
      throw new Error(`the server exited before ${label}\n${output()}`);
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  throw new Error(`timed out waiting for ${label}\n${output()}`);
};

const postRpc = async (
  apiUrl: string,
  token: string,
  route: string,
  body: unknown
): Promise<{ status: number; text: string }> => {
  const response = await fetch(`${apiUrl}/api/rpc/${route}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ json: body }),
  });
  return { status: response.status, text: await response.text() };
};

const childEnv = (directory: string): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  Reflect.deleteProperty(env, HOST_VERSION_ENV);
  return {
    ...env,
    HOME: path.join(directory, "home"),
    AIFY_DATA_DIR: path.join(directory, "data"),
    DATABASE_URL: `file:${path.join(directory, "app.db")}`,
    AIFY_API_HOST: "127.0.0.1",
    AIFY_API_PORT: "0",
    AIFY_WEB_ORIGIN: "http://127.0.0.1:1",
  };
};

const main = async (): Promise<void> => {
  if (!existsSync(path.join(SERVER_DIST, "index.js"))) {
    throw new Error(
      "apps/server/dist/index.js is missing; run `vp run @workspace/server-app#build` first"
    );
  }
  const builtinPluginsDir = path.join(SERVER_DIST, "builtin-plugins");
  for (const plugin of BUNDLED_BUILTIN_PLUGINS) {
    const pluginDir = path.join(builtinPluginsDir, plugin.dirName);
    const manifestPath = path.join(pluginDir, "aify-plugin.json");
    if (!existsSync(manifestPath)) {
      throw new Error(
        `apps/server/dist/builtin-plugins/${plugin.dirName}/aify-plugin.json is missing`
      );
    }
    for (const skillName of plugin.skillNames) {
      for (const skillFile of ["SKILL.md", "SKILL.zh.md"]) {
        const skillPath = path.join(pluginDir, "skills", skillName, skillFile);
        if (!existsSync(skillPath)) {
          throw new Error(
            `apps/server/dist/builtin-plugins/${plugin.dirName}/skills/${skillName}/${skillFile} is missing`
          );
        }
      }
    }
  }
  const serverBundle = readFileSync(
    path.join(SERVER_DIST, "index.js"),
    "utf-8"
  );
  for (const symbol of FORBIDDEN_STDIO_BUNDLE_SYMBOLS) {
    if (serverBundle.includes(symbol)) {
      throw new Error(
        `apps/server/dist/index.js must not contain stdio CLI symbol "${symbol}"`
      );
    }
  }
  const desktopVersion = readDesktopVersion();
  const higherVersion = nextVersion(desktopVersion);
  const dir = mkdtempSync(path.join(tmpdir(), "aify-server-package-"));
  mkdirSync(path.join(dir, "home"), { recursive: true });

  try {
    const staged = path.join(dir, "apps", "server", "dist");
    cpSync(SERVER_DIST, staged, { recursive: true });

    let log = "";
    const child = spawn(process.execPath, [path.join(staged, "index.js")], {
      cwd: dir,
      env: childEnv(dir),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk: Buffer) => {
      log += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      log += chunk.toString();
    });

    try {
      const listening = await waitForLine(
        child,
        () => log,
        /\[api\] listening on (http:\/\/127\.0\.0\.1:\d+)/u,
        "the staged API server to listen"
      );
      const apiUrl = listening[1]!;
      const signIn = await waitForLine(
        child,
        () => log,
        /\[auth\] sign in: (\S+)/u,
        "the staged API server Sign-in Link"
      );
      const ticket = new URL(signIn[1]!).searchParams.get("ticket");
      if (ticket === null || ticket === "") {
        throw new Error(`the Sign-in Link carries no ticket: ${signIn[1]}`);
      }

      const redeemed = await fetch(`${apiUrl}/api/auth/redeem`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ticket}`,
          "content-type": "application/json",
        },
        body: "{}",
      });
      if (!redeemed.ok) {
        throw new Error(
          `the server refused the Sign-in Ticket: ${redeemed.status}`
        );
      }
      const { token } = (await redeemed.json()) as { token: string };

      const accepted = path.join(dir, "plugin-accepted");
      const rejected = path.join(dir, "plugin-rejected");
      writePlugin(accepted, "packaged-accept", desktopVersion);
      writePlugin(rejected, "packaged-reject", higherVersion);

      const acceptedRes = await postRpc(apiUrl, token, "plugin/linkLocal", {
        path: accepted,
      });
      if (acceptedRes.status !== 200) {
        throw new Error(
          `the packaged server refused host version ${desktopVersion}: ${acceptedRes.status} ${acceptedRes.text}`
        );
      }
      const rejectedRes = await postRpc(apiUrl, token, "plugin/linkLocal", {
        path: rejected,
      });
      if (
        rejectedRes.status !== 400 ||
        !rejectedRes.text.includes("PLUGIN_UNSUPPORTED_VERSION")
      ) {
        throw new Error(
          `the packaged server did not reject host requirement ${higherVersion}: ${rejectedRes.status} ${rejectedRes.text}`
        );
      }

      const runtimeManifestRes = await fetch(
        `${apiUrl}/api/plugin-sandbox/builtin-assets/@aify/artifacts/manifest.json`
      );
      if (!runtimeManifestRes.ok) {
        throw new Error(
          `the packaged server failed to serve @aify/artifacts runtime manifest: ${runtimeManifestRes.status}`
        );
      }
      const runtimeManifest = (await runtimeManifestRes.json()) as {
        reactRuntimeVersion?: string;
      };
      if (runtimeManifest.reactRuntimeVersion !== "react-v1") {
        throw new Error(
          `unexpected @aify/artifacts runtime manifest: ${JSON.stringify(runtimeManifest)}`
        );
      }

      const deepSeekConfigRes = await postRpc(
        apiUrl,
        token,
        "plugin/getConfig",
        {
          installId: "builtin:@aify/deepseek-tools",
          scope: "operator",
        }
      );
      if (
        deepSeekConfigRes.status !== 200 ||
        !deepSeekConfigRes.text.includes("@aify/deepseek-tools") ||
        !deepSeekConfigRes.text.includes("apiKey")
      ) {
        throw new Error(
          `the packaged server did not register @aify/deepseek-tools: ${deepSeekConfigRes.status} ${deepSeekConfigRes.text}`
        );
      }

      console.log(
        `[verify:server-package] PASS hostVersion=${desktopVersion}; rejected ${higherVersion}; artifacts runtime=react-v1; deepseek-tools=registered`
      );
    } finally {
      child.kill("SIGTERM");
      if (child.exitCode === null && child.signalCode === null) {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
        }, 5000);
        await once(child, "exit");
        clearTimeout(timer);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

await main();
