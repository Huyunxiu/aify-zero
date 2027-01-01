/**
 * Launch the real Electron desktop shell against an isolated verification stack.
 *
 * The helper starts a fresh stack through `e2e/harness.ts` (temporary HOME and
 * database, fake provider, real API, Vite web), seeds the shell token files,
 * starts `electron-forge start` attached to the stack, and connects over the
 * Chrome DevTools Protocol and the main-process Node inspector.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/desktop-scene.ts --scenario edit-then-answer --smoke
 *
 * With `--smoke` it checks the trusted document, the desktop bridge, and one
 * directory discovery, writes `smoke.json`, then stops. Without `--smoke` it
 * holds the scene until SIGINT or SIGTERM. Feature drivers can import
 * `startDesktopScene` directly.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve as resolvePath } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { Browser, Page } from "@playwright/test";
import WebSocket from "ws";

import { startStack, waitFor } from "../../../e2e/harness";
import type { Stack } from "../../../e2e/harness";
import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

const ROOT = resolvePath(fileURLToPath(new URL("../../../", import.meta.url)));
const VP_BIN = join(ROOT, "node_modules", ".bin", "vp");
const TRUSTED_URL = "aify-app://app/";

export type DesktopMainInspector = {
  readonly evaluate: <T>(expression: string) => Promise<T>;
  readonly close: () => void;
};

export type DesktopSceneOptions = {
  readonly scenario?: string;
  readonly evidenceDir: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly startupTimeoutMs?: number;
};

export type DesktopScene = {
  readonly browser: Browser;
  readonly page: Page;
  readonly stack: Stack;
  readonly inspector: DesktopMainInspector;
  readonly evalMain: <T>(body: string) => Promise<T>;
  readonly runDir: string;
  readonly profileDir: string;
  readonly electronLogPath: string;
  readonly cdpPort: number;
  readonly inspectPort: number;
  readonly stop: (options?: { readonly keepStack?: boolean }) => Promise<void>;
};

const freePort = async (): Promise<number> =>
  await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });

const connectInspector = async (
  port: number
): Promise<DesktopMainInspector> => {
  const target = await waitFor(
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (!response.ok) {
          return;
        }
        const rows = (await response.json()) as {
          webSocketDebuggerUrl?: string;
        }[];
        return rows.find((row) => row.webSocketDebuggerUrl !== undefined);
      } catch {
        // The inspector is not ready yet.
      }
    },
    "the Electron main-process inspector",
    120_000
  );
  const socket = new WebSocket(target.webSocketDebuggerUrl ?? "");
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  let nextId = 0;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  socket.on("message", (data) => {
    const text = Array.isArray(data)
      ? Buffer.concat(data).toString("utf-8")
      : Buffer.isBuffer(data)
        ? data.toString("utf-8")
        : Buffer.from(data).toString("utf-8");
    const message = JSON.parse(text) as {
      id?: number;
      result?: unknown;
      error?: { message?: string };
    };
    if (message.id === undefined) {
      return;
    }
    const waiter = pending.get(message.id);
    if (waiter === undefined) {
      return;
    }
    pending.delete(message.id);
    if (message.error) {
      waiter.reject(new Error(message.error.message ?? "inspector error"));
    } else {
      waiter.resolve(message.result);
    }
  });
  const send = async (
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> =>
    await new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, {
        reject,
        resolve: resolve as (value: unknown) => void,
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  return {
    close: () => {
      socket.close();
    },
    evaluate: async <T>(expression: string): Promise<T> => {
      const response = await send("Runtime.evaluate", {
        awaitPromise: true,
        expression,
        returnByValue: true,
      });
      const details = response as {
        exceptionDetails?: {
          text?: string;
          exception?: { description?: string };
        };
        result?: { value?: T; description?: string; subtype?: string };
      };
      if (details.exceptionDetails) {
        throw new Error(
          details.exceptionDetails.exception?.description ??
            details.exceptionDetails.text ??
            "main inspector evaluation failed"
        );
      }
      if (details.result?.subtype === "error") {
        throw new Error(
          details.result.description ?? "main inspector evaluation failed"
        );
      }
      return details.result?.value as T;
    },
  };
};

const mainExpression = (body: string): string => `(() => {
  const electron = process.getBuiltinModule("module").createRequire(process.cwd() + "/desktop-scene-check.cjs")("electron");
  ${body}
})()`;

/** Start one isolated stack and attach the real Electron desktop shell to it. */
export const startDesktopScene = async (
  options: DesktopSceneOptions
): Promise<DesktopScene> => {
  const { evidenceDir } = options;
  mkdirSync(evidenceDir, { recursive: true });
  configurePlaywrightEnv();
  const { chromium } = await import("@playwright/test");
  const stack = await startStack({
    scenario: options.scenario ?? "edit-then-answer",
  });
  const runDir = dirname(stack.projectDir);
  const profileDir = join(runDir, "electron-profile");
  mkdirSync(profileDir, { recursive: true });
  const tokenTargets = [
    join(profileDir, "access-token"),
    ...["Aify Zero", "desktop", "Electron"].map((name) =>
      join(
        runDir,
        "home",
        "Library",
        "Application Support",
        name,
        "access-token"
      )
    ),
  ];
  for (const target of tokenTargets) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${stack.token}\n`, {
      encoding: "utf-8",
      mode: 0o600,
    });
    chmodSync(target, 0o600);
  }

  const [cdpPort, inspectPort, forgeWebPort] = await Promise.all([
    freePort(),
    freePort(),
    freePort(),
  ]);
  const env: NodeJS.ProcessEnv = { ...process.env, ...options.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.AIFY_API_PORT;
  delete env.AIFY_WEB_PORT;
  delete env.AIFY_API_ORIGIN;
  delete env.AIFY_SERVER_MODE;
  delete env.AIFY_APP_PROTOCOL;
  delete env.AIFY_WEB_DEV_URL;
  delete env.AIFY_OPEN_DEVTOOLS;
  Object.assign(env, {
    AIFY_OPEN_DEVTOOLS: "0",
    AIFY_SERVER_MODE: "attach",
    AIFY_API_ORIGIN: stack.apiUrl,
    AIFY_WEB_PORT: String(forgeWebPort),
    ELECTRON_ENABLE_LOGGING: "1",
    HOME: join(runDir, "home"),
  });

  const electronArgs = [
    "exec",
    "electron-forge",
    "start",
    "--enable-logging",
    "--",
    `--inspect=127.0.0.1:${inspectPort}`,
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    "--lang=en-US",
  ];
  const electronLogPath = join(evidenceDir, "electron.log");
  let forge: ChildProcess | undefined;
  let inspector: DesktopMainInspector | undefined;
  let browser: Browser | undefined;
  let stopPromise: Promise<void> | undefined;

  const stop = async (
    stopOptions: { readonly keepStack?: boolean } = {}
  ): Promise<void> => {
    if (stopPromise !== undefined) {
      return await stopPromise;
    }
    stopPromise = (async () => {
      try {
        if (inspector !== undefined) {
          await inspector.evaluate(
            mainExpression("electron.app.quit(); return true;")
          );
          await delay(1200);
        }
      } catch {
        // The app may have exited already.
      }
      if (forge?.pid !== undefined) {
        try {
          process.kill(-forge.pid, "SIGTERM");
        } catch {
          // The process group already exited.
        }
        await delay(1200);
        try {
          process.kill(-forge.pid, "SIGKILL");
        } catch {
          // The process group already exited.
        }
      }
      inspector?.close();
      if (browser !== undefined) {
        await browser.close().catch(() => undefined);
      }
      await stack
        .stop({ keep: stopOptions.keepStack === true })
        .catch(() => undefined);
    })();
    return await stopPromise;
  };

  try {
    forge = spawn(VP_BIN, electronArgs, {
      cwd: join(ROOT, "apps", "desktop"),
      detached: true,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    forge.stdout?.on("data", (chunk: Buffer) => {
      appendFileSync(electronLogPath, chunk);
    });
    forge.stderr?.on("data", (chunk: Buffer) => {
      appendFileSync(electronLogPath, chunk);
    });

    const startupTimeoutMs = options.startupTimeoutMs ?? 240_000;
    await waitFor(
      async () => {
        if (forge?.exitCode !== null && forge?.exitCode !== undefined) {
          throw new Error(
            `Electron Forge exited early with ${String(forge.exitCode)}`
          );
        }
        try {
          const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
          if (!response.ok) {
            return;
          }
          const targets = (await response.json()) as {
            type: string;
            url: string;
          }[];
          return targets.find(
            (target) =>
              target.type === "page" && target.url.startsWith(TRUSTED_URL)
          );
        } catch {
          // The debugging endpoint is not ready yet.
        }
      },
      "the Electron window",
      startupTimeoutMs
    );

    inspector = await connectInspector(inspectPort);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
    const [context] = browser.contexts();
    if (context === undefined) {
      throw new Error("No Electron browser context was attached.");
    }
    const page = await waitFor(
      () =>
        context
          .pages()
          .find((candidate) => candidate.url().startsWith(TRUSTED_URL)),
      "the Electron main page",
      30_000
    );
    await waitFor(
      async () => {
        try {
          const visible = await page
            .getByRole("button", { name: "Settings" })
            .isVisible();
          return visible ? true : undefined;
        } catch {
          // The renderer is still loading.
        }
      },
      "the authenticated Electron shell",
      startupTimeoutMs
    );
    await page
      .evaluate("globalThis.__name = (fn) => fn;")
      .catch(() => undefined);

    const activeInspector = inspector;
    const activeBrowser = browser;
    const evalMain = async <T>(body: string): Promise<T> =>
      await activeInspector.evaluate<T>(mainExpression(body));

    return {
      browser: activeBrowser,
      cdpPort,
      electronLogPath,
      evalMain,
      inspectPort,
      inspector: activeInspector,
      page,
      profileDir,
      runDir,
      stack,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
};

const parseArgument = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
};

const main = async (): Promise<void> => {
  const scenario = parseArgument("scenario") ?? "edit-then-answer";
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  const evidenceDir =
    parseArgument("evidence") ??
    join(ROOT, ".e2e", "verify", "evidence", `desktop-${stamp}`);
  const smoke = process.argv.includes("--smoke");
  const scene = await startDesktopScene({ scenario, evidenceDir });
  console.log("[verify-desktop] ready");
  console.log(`[verify-desktop] scenario=${scenario}`);
  console.log(`[verify-desktop] api=${scene.stack.apiUrl}`);
  console.log(`[verify-desktop] runDir=${scene.runDir}`);
  console.log(`[verify-desktop] profileDir=${scene.profileDir}`);
  console.log(`[verify-desktop] cdp=${scene.cdpPort}`);
  console.log(`[verify-desktop] inspect=${scene.inspectPort}`);
  console.log(`[verify-desktop] evidence=${evidenceDir}`);

  if (!smoke) {
    await new Promise<void>((resolve) => {
      process.once("SIGINT", () => resolve());
      process.once("SIGTERM", () => resolve());
    });
    await scene.stop();
    return;
  }

  try {
    const info = await scene.page.evaluate(() => {
      const bridge = (
        window as unknown as {
          aifyDesktop?: {
            listOpenApps?: unknown;
            openPathWithApp?: unknown;
            showItemInFolder?: unknown;
            platform?: string;
          };
        }
      ).aifyDesktop;
      return {
        hasList: typeof bridge?.listOpenApps === "function",
        hasOpen: typeof bridge?.openPathWithApp === "function",
        hasReveal: typeof bridge?.showItemInFolder === "function",
        href: window.location.href,
        platform: bridge?.platform ?? null,
      };
    });
    const listed = await scene.page.evaluate(async () => {
      const bridge = (
        window as unknown as {
          aifyDesktop?: {
            listOpenApps?: (query: {
              kind: "directory";
              filename: string;
            }) => Promise<{ apps: unknown[]; preferenceKey: string }>;
          };
        }
      ).aifyDesktop;
      return await bridge?.listOpenApps?.({
        filename: "project",
        kind: "directory",
      });
    });
    const result = { evidenceDir, info, listed };
    writeFileSync(
      join(evidenceDir, "smoke.json"),
      `${JSON.stringify(result, null, 2)}\n`
    );
    console.log(
      `[verify-desktop] smoke=${JSON.stringify({
        apps: listed?.apps.length ?? null,
        hasList: info.hasList,
        hasOpen: info.hasOpen,
        hasReveal: info.hasReveal,
        href: info.href,
        platform: info.platform,
        preferenceKey: listed?.preferenceKey ?? null,
      })}`
    );
    if (
      !info.href.startsWith(TRUSTED_URL) ||
      info.platform !== "darwin" ||
      !info.hasList ||
      !info.hasOpen ||
      !info.hasReveal ||
      listed === undefined
    ) {
      throw new Error("desktop smoke check failed");
    }
    if (process.platform === "darwin" && listed.apps.length === 0) {
      throw new Error("desktop smoke discovered no directory apps on macOS");
    }
  } finally {
    await scene.stop();
  }
};

const isMain =
  process.argv[1] !== undefined &&
  pathToFileURL(resolvePath(process.argv[1])).href === import.meta.url;

if (isMain) {
  void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
