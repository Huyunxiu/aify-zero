/**
 * Live verification driver for Brain identity, Network Access, pairing, mDNS,
 * restart persistence, and multi-process Worker endpoint refresh.
 *
 * Starts a real standalone server with the built web root, a fresh data dir,
 * and Chromium, then writes a JSON report, logs, and screenshots under
 * `.e2e/verify/brain-access/<stamp>/` by default.
 *
 * Prerequisites: build the worker and web app first (`vp run ready` or
 * `vp run -r build`).
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/brain-access.ts [--out <dir>]
 */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import dgram from "node:dgram";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Browser, Page } from "@playwright/test";
import { buildBrainHealthChallengeMessage } from "@workspace/worker";

import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

/* oxlint-disable eslint/no-shadow, eslint/require-await, promise/no-multiple-resolved, typescript/no-dynamic-delete, unicorn/consistent-function-scoping, unicorn/no-await-expression-member */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const VP = path.join(ROOT, "node_modules", ".bin", "vp");
const WORKER_BUNDLE = path.join(ROOT, "packages/worker/dist/worker.mjs");
const WEB_INDEX = path.join(ROOT, "apps/web/dist/index.html");

configurePlaywrightEnv();

type Check = {
  readonly id: string;
  readonly ok: boolean;
  readonly detail: string;
};

const checks: Check[] = [];
function check(id: string, ok: boolean, detail: string): boolean {
  checks.push({ id, ok, detail });
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${id}: ${detail}\n`);
  return ok;
}

async function waitFor<T>(
  read: () => Promise<T | null | undefined> | T | null | undefined,
  label: string,
  timeoutMs = 30_000
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined && value !== null) {
      return value;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 100);
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null) {
    return Promise.resolve();
  }
  const kill = (signal: NodeJS.Signals): void => {
    try {
      if (child.pid !== undefined) {
        process.kill(-child.pid, signal);
      }
    } catch {
      try {
        child.kill(signal);
      } catch {
        // ignore
      }
    }
  };
  return new Promise((resolve) => {
    let settled = false;
    const done = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      kill("SIGKILL");
      done();
    }, 5000);
    child.once("exit", done);
    kill("SIGTERM");
  });
}

interface StartedServer {
  readonly child: ChildProcess;
  readonly output: () => string;
  readonly apiUrl: string;
  readonly port: number;
  readonly printedSignInUrl: string;
}

async function startServer(input: {
  readonly env: NodeJS.ProcessEnv;
  readonly logPath: string;
}): Promise<StartedServer> {
  const chunks: string[] = [];
  const child = spawn(VP, ["exec", "tsx", "apps/server/src/index.ts"], {
    cwd: ROOT,
    env: input.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const record = (chunk: Buffer): void => {
    const text = chunk.toString("utf-8");
    chunks.push(text);
    try {
      appendFileSync(input.logPath, text);
    } catch {
      // ignore
    }
  };
  child.stdout?.on("data", record);
  child.stderr?.on("data", record);
  const output = (): string => chunks.join("");
  try {
    const listening = await waitFor(
      () => /\[api\] listening on (http:\/\/[^\s]+)/u.exec(output()),
      "server listening"
    );
    const [, apiUrl] = listening;
    if (apiUrl === undefined) {
      throw new Error("Server did not print a listening URL.");
    }
    const signInLine = await waitFor(
      () => /\[auth\] sign in: (\S+)/u.exec(output()),
      "printed sign-in link"
    );
    const [, printedSignInUrl] = signInLine;
    if (printedSignInUrl === undefined) {
      throw new Error("Server did not print a sign-in link.");
    }
    const port = Number(new URL(apiUrl).port);
    return { child, output, apiUrl, port, printedSignInUrl };
  } catch (error) {
    await stopChild(child);
    throw error;
  }
}

async function redeemTicket(
  apiUrl: string,
  ticket: string,
  name: string
): Promise<string> {
  const response = await fetch(`${apiUrl}/api/auth/redeem`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${ticket}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ name }),
  });
  if (!response.ok) {
    throw new Error(
      `redeem failed: ${response.status} ${await response.text()}`
    );
  }
  const body = (await response.json()) as { token: string };
  return body.token;
}

async function rpc<T>(
  apiUrl: string,
  token: string,
  route: string,
  input: unknown = {}
): Promise<T> {
  const response = await fetch(`${apiUrl}/api/rpc/${route}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ json: input }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`RPC ${route} failed: ${response.status} ${text}`);
  }
  const body = JSON.parse(text) as { json?: T };
  return body.json as T;
}

async function queryMdns(brainId: string): Promise<{
  readonly matched: boolean;
  readonly packets: number;
  readonly hasBrainId: boolean;
  readonly hasTxtV1: boolean;
}> {
  return await new Promise((resolve) => {
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
    let packets = 0;
    let matched = false;
    let hasBrainId = false;
    let hasTxtV1 = false;
    const timer = setTimeout(() => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve({ matched, packets, hasBrainId, hasTxtV1 });
    }, 1800);
    const finish = (): void => {
      if (matched) {
        clearTimeout(timer);
        try {
          socket.close();
        } catch {
          // ignore
        }
        resolve({ matched, packets, hasBrainId, hasTxtV1 });
      }
    };
    socket.on("error", () => {
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve({ matched, packets, hasBrainId, hasTxtV1 });
    });
    socket.on("message", (msg) => {
      // Ignore the outgoing query echoed back by multicast loopback; only DNS responses count.
      if (msg.byteLength < 12 || (msg.readUInt16BE(2) & 0x80_00) === 0) {
        return;
      }
      packets += 1;
      const text = msg.toString("latin1");
      if (text.includes("_aify-brain")) {
        matched = true;
      }
      if (text.includes(brainId)) {
        hasBrainId = true;
      }
      if (text.includes("v=1")) {
        hasTxtV1 = true;
      }
      if (hasBrainId && hasTxtV1) {
        finish();
      }
    });
    socket.bind(5353, () => {
      try {
        socket.addMembership("224.0.0.251");
        socket.setMulticastTTL(255);
        socket.setMulticastLoopback(true);
      } catch {
        // ignore
      }
      // Query PTR _aify-brain._tcp.local
      const labels = ["_aify-brain", "_tcp", "local"];
      const nameParts: Buffer[] = [];
      for (const label of labels) {
        nameParts.push(Buffer.from([label.length]), Buffer.from(label));
      }
      nameParts.push(Buffer.from([0]));
      const header = Buffer.alloc(12);
      header.writeUInt16BE(1, 4);
      const tail = Buffer.alloc(4);
      tail.writeUInt16BE(12, 0);
      tail.writeUInt16BE(1, 2);
      const packet = Buffer.concat([header, ...nameParts, tail]);
      socket.send(packet, 5353, "224.0.0.251", () => undefined);
    });
  });
}

async function measureContrast(
  page: Page,
  selector: string
): Promise<{
  readonly ratio: number;
  readonly foreground: string;
  readonly background: string;
} | null> {
  const locator = page.locator(selector).first();
  if ((await locator.count()) === 0) {
    return null;
  }
  const box = await locator.boundingBox();
  if (box === null || box.width < 4 || box.height < 4) {
    return null;
  }
  const foreground = await locator.evaluate(
    (element) => getComputedStyle(element).color
  );
  const shot = await page.screenshot();
  return await page.evaluate(
    async ({
      base64,
      box,
      foreground,
    }: {
      readonly base64: string;
      readonly box: { x: number; y: number; width: number; height: number };
      readonly foreground: string;
    }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        return null;
      }
      ctx.drawImage(image, 0, 0);
      const probe = document.createElement("canvas");
      probe.width = 1;
      probe.height = 1;
      const pctx = probe.getContext("2d");
      if (!pctx) {
        return null;
      }
      const toRgb = (value: string): [number, number, number] => {
        pctx.clearRect(0, 0, 1, 1);
        pctx.fillStyle = "#000";
        pctx.fillStyle = value;
        pctx.fillRect(0, 0, 1, 1);
        const d = pctx.getImageData(0, 0, 1, 1).data;
        return [d[0]!, d[1]!, d[2]!];
      };
      const [fr, fg, fb] = toRgb(foreground);
      const x0 = Math.max(0, Math.floor(box.x));
      const y0 = Math.max(0, Math.floor(box.y));
      const x1 = Math.min(canvas.width, Math.ceil(box.x + box.width));
      const y1 = Math.min(canvas.height, Math.ceil(box.y + box.height));
      const counts = new Map<
        string,
        { count: number; r: number; g: number; b: number }
      >();
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const d = ctx.getImageData(x, y, 1, 1).data;
          const r = d[0]!;
          const g = d[1]!;
          const b = d[2]!;
          // Skip pixels close to the foreground (text anti-aliasing).
          const dist = Math.abs(r - fr) + Math.abs(g - fg) + Math.abs(b - fb);
          if (dist < 90) {
            continue;
          }
          const key = `${r},${g},${b}`;
          const entry = counts.get(key) ?? { count: 0, r, g, b };
          entry.count += 1;
          counts.set(key, entry);
        }
      }
      let best = { count: 0, r: 0, g: 0, b: 0 };
      for (const entry of counts.values()) {
        if (entry.count > best.count) {
          best = entry;
        }
      }
      const luminance = (r: number, g: number, b: number): number => {
        const channel = (value: number): number => {
          const v = value / 255;
          return v <= 0.040_45 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const fl = luminance(fr, fg, fb);
      const bl = luminance(best.r, best.g, best.b);
      const bright = Math.max(fl, bl);
      const dark = Math.min(fl, bl);
      return {
        ratio: Number(((bright + 0.05) / (dark + 0.05)).toFixed(2)),
        foreground,
        background: `rgb(${best.r}, ${best.g}, ${best.b})`,
      };
    },
    { base64: shot.toString("base64"), box, foreground }
  );
}

async function main(): Promise<void> {
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  const args = process.argv.slice(2);
  const outIndex = args.indexOf("--out");
  const explicitOut =
    outIndex !== -1 && args[outIndex + 1] !== undefined
      ? path.resolve(args[outIndex + 1] ?? "")
      : undefined;
  const workDir =
    explicitOut ?? path.join(ROOT, ".e2e", "verify", "brain-access", stamp);
  const dataDir = path.join(workDir, "data");
  const logsDir = path.join(workDir, "logs");
  const dbDir = path.join(workDir, "db");
  const homeDir = path.join(workDir, "home");
  const shotsDir = path.join(workDir, "screenshots");
  for (const dir of [dataDir, logsDir, dbDir, homeDir, shotsDir]) {
    mkdirSync(dir, { recursive: true });
  }
  if (!existsSync(WEB_INDEX)) {
    throw new Error(
      `Missing ${WEB_INDEX}. Run \`vp run -r build\` before this script.`
    );
  }
  if (!existsSync(WORKER_BUNDLE)) {
    throw new Error(
      `Missing ${WORKER_BUNDLE}. Run \`vp run @workspace/worker#build\` before this script.`
    );
  }
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT,
    encoding: "utf-8",
  }).trim();

  const excludedEnvKeys = new Set([
    "AIFY_API_PORT",
    "AIFY_API_HOST",
    "AIFY_PUBLIC_ORIGIN",
    "AIFY_WEB_ORIGIN",
    "AIFY_WEB_ROOT",
    "AIFY_DATA_DIR",
    "DATABASE_URL",
    "AIFY_DISABLE_MDNS",
  ]);
  const baseEnv: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !excludedEnvKeys.has(key))
  );
  const serverEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    HOME: homeDir,
    AIFY_DATA_DIR: dataDir,
    DATABASE_URL: `file:${path.join(dbDir, "app.db")}`,
    AIFY_SANDBOX_ADAPTER: "host",
    AIFY_EPHEMERAL_WHEN_LOOPBACK: "1",
  };

  let server: StartedServer | undefined;
  let browser: Browser | undefined;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const report: Record<string, unknown> = { commit, workDir };
  try {
    const firstRun = await startServer({
      env: serverEnv,
      logPath: path.join(logsDir, "api-1.log"),
    });
    server = firstRun;
    const { apiUrl } = firstRun;
    check(
      "server.firstStart.loopback",
      new URL(apiUrl).hostname === "127.0.0.1" && firstRun.port > 0,
      `listening at ${apiUrl}`
    );

    const ticket = new URL(firstRun.printedSignInUrl).searchParams.get(
      "ticket"
    )!;
    const token = await redeemTicket(apiUrl, ticket, "acceptance");
    const minted = await fetch(`${apiUrl}/api/openapi/auth/tickets`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "acceptance browser" }),
    });
    const mintedBody = (await minted.json()) as { url: string };
    const loginUrl = mintedBody.url;
    check(
      "signInLink.loopback.origin",
      new URL(loginUrl).origin === apiUrl,
      `printed mint link origin ${new URL(loginUrl).origin}`
    );

    const health1 = (await (await fetch(`${apiUrl}/health`)).json()) as {
      ok: boolean;
      brainId: string;
      protocolVersion: number;
    };
    const identityPath = path.join(dataDir, "brain-identity.json");
    const identityRaw = readFileSync(identityPath, "utf-8");
    const identity = JSON.parse(identityRaw) as {
      brainId: string;
      ed25519: { publicKey: string; privateKey: string };
      x25519: { publicKey: string; privateKey: string };
    };
    const identityMode = statSync(identityPath).mode & 0o777;
    check(
      "health.loopback",

      health1.ok &&
        health1.brainId === identity.brainId &&
        health1.brainId.startsWith("aify_br_") &&
        health1.protocolVersion === 1,
      JSON.stringify(health1)
    );
    check(
      "brainIdentity.file",
      identityMode === 0o600 &&
        identity.ed25519.publicKey.length > 0 &&
        identity.x25519.privateKey.length > 0 &&
        identityRaw.includes("brainId"),
      `mode=${identityMode.toString(8)} brainId=${identity.brainId}`
    );

    const challenge = "challenge_0123456789abcdef";
    const signedHealth = (await (
      await fetch(`${apiUrl}/health?challenge=${challenge}`)
    ).json()) as {
      ok: boolean;
      brainId: string;
      challenge?: string;
      signature?: string;
    };
    const healthKey = createPublicKey({
      key: Buffer.from(identity.ed25519.publicKey, "base64url"),
      format: "der",
      type: "spki",
    });
    const signedHealthValid =
      signedHealth.ok &&
      signedHealth.brainId === identity.brainId &&
      signedHealth.challenge === challenge &&
      signedHealth.signature !== undefined &&
      verify(
        null,
        Buffer.from(
          buildBrainHealthChallengeMessage(identity.brainId, challenge),
          "utf-8"
        ),
        healthKey,
        Buffer.from(signedHealth.signature, "base64url")
      );
    check(
      "health.signedChallenge",
      signedHealthValid,
      `challenge=${challenge} brainId=${signedHealth.brainId} signed=${signedHealth.signature !== undefined}`
    );

    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: "en-US",
    });
    const page = await context.newPage();
    await page.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });

    const openComputers = async (): Promise<void> => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page
        .getByRole("button", { name: "Computers", exact: true })
        .click();
      await page
        .getByRole("heading", { name: "Computers", exact: true })
        .waitFor();
    };
    const readAccess = async (baseUrl: string = apiUrl) =>
      await rpc<{
        brainId: string;
        accessMode: string;
        listenHost: string;
        listenPort: number;
        lanAccessEnabled: boolean;
        fixedPort: number | null;
        mdnsEnabled: boolean;
        mdnsActive: boolean;
        endpoints: readonly {
          id: string;
          kind: string;
          url: string;
          reachable: boolean;
          unavailableReason?: string;
        }[];
        recommendedEndpoint: { url: string; kind: string } | null;
        hasExternalReachableEndpoint: boolean;
      }>(baseUrl, token, "network/getAccess");

    // Seed the user settings row before the page loads several RPCs concurrently.
    await rpc(apiUrl, token, "setting/get", {});
    await page.goto(loginUrl);
    await page
      .getByRole("button", { name: "New Session", exact: true })
      .waitFor();
    await openComputers();

    const initialAccess = await readAccess();
    const bodyText = (await page.locator("body").textContent()) ?? "";
    const brainIdShown = await page
      .locator("code", { hasText: /^aify_br_/u })
      .first()
      .textContent();
    const warningShown = await page
      .getByText(
        "This Brain only listens on localhost (127.0.0.1). Other computers cannot reach it yet."
      )
      .isVisible();
    check(
      "ui.default.localOnly",
      bodyText.includes("Local only") &&
        brainIdShown?.trim() === identity.brainId &&
        warningShown &&
        initialAccess.accessMode === "loopback_only" &&
        !initialAccess.lanAccessEnabled &&
        !initialAccess.hasExternalReachableEndpoint &&
        initialAccess.recommendedEndpoint === null &&
        initialAccess.endpoints.some(
          (ep) =>
            ep.kind === "lan" &&
            !ep.reachable &&
            ep.unavailableReason === "loopback_only"
        ),
      `mode=${initialAccess.accessMode} lanEndpoints=${JSON.stringify(initialAccess.endpoints.filter((e) => e.kind === "lan"))}`
    );
    check(
      "ui.default.enableButton",
      await page
        .getByRole("button", { name: "Enable LAN Access", exact: true })
        .isVisible(),
      "Enable LAN Access visible in top banner"
    );
    await page.screenshot({
      path: path.join(shotsDir, "01-default-loopback.png"),
      fullPage: true,
    });

    // Open Pair Computer while loopback-only: banner inside dialog + one mint.
    const mintRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/rpc/computer/createPairingCode")) {
        mintRequests.push(request.url());
      }
    });
    await page
      .getByRole("button", { name: "Pair Computer", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Pair Remote Computer" });
    await dialog.waitFor();
    const dialogWarningVisible = await dialog
      .getByText(
        "This Brain only listens on localhost (127.0.0.1). Other computers cannot reach it yet."
      )
      .isVisible();
    const dialogEnable = dialog.getByRole("button", {
      name: "Enable LAN Access",
      exact: true,
    });
    check(
      "dialog.loopbackBanner",
      dialogWarningVisible && (await dialogEnable.isVisible()),
      "dialog shows honest loopback banner and one-click enable"
    );
    await dialog
      .getByRole("textbox", { name: "Computer name" })
      .fill("Acceptance Box");
    await dialog
      .getByRole("button", { name: "Generate Pairing Code", exact: true })
      .click();
    const codeLocator = dialog.locator("code", { hasText: /^aify-pair-/u });
    await codeLocator.waitFor();
    const pairingCode = (await codeLocator.textContent())?.trim() ?? "";
    check(
      "dialog.pairingCode.mintedOnce",
      pairingCode.startsWith("aify-pair-") && mintRequests.length === 1,
      `code=${pairingCode} mintRequests=${mintRequests.length}`
    );

    const commandInput = dialog.locator('input[aria-label="Worker command"]');
    await commandInput.waitFor();
    const initialCommand = await commandInput.inputValue();
    check(
      "dialog.initialCommand.loopback",
      initialCommand.includes(`http://127.0.0.1:${firstRun.port}`) &&
        initialCommand.includes(pairingCode),
      initialCommand
    );

    // Enable LAN from inside the dialog; code stays, commands update.
    await dialogEnable.click();
    const accessAfterLan = await waitFor(async () => {
      const snap = await readAccess();
      return snap.lanAccessEnabled && snap.recommendedEndpoint
        ? snap
        : undefined;
    }, "LAN enabled snapshot");
    const lanOrigin = accessAfterLan.recommendedEndpoint!.url;
    await waitFor(async () => {
      const value = await commandInput.inputValue();
      return value.includes(lanOrigin) ? true : undefined;
    }, "command update to LAN origin");
    const lanCommand = await commandInput.inputValue();
    const codeAfterLan = (await codeLocator.textContent())?.trim() ?? "";
    const dialogBannerGone =
      (await dialog
        .getByRole("button", { name: "Enable LAN Access", exact: true })
        .count()) === 0;
    const networkConfigPath = path.join(dataDir, "network-access.json");
    const networkConfig = JSON.parse(
      readFileSync(networkConfigPath, "utf-8")
    ) as {
      lanAccessEnabled: boolean;
      fixedPort: number | null;
      mdnsEnabled: boolean;
    };
    const networkConfigMode = statSync(networkConfigPath).mode & 0o777;
    const { fixedPort } = accessAfterLan;
    check(
      "ui.lanEnabled.locksPortAndClearsWarning",
      accessAfterLan.accessMode === "lan" &&
        accessAfterLan.lanAccessEnabled &&
        typeof fixedPort === "number" &&
        lanOrigin.endsWith(`:${String(fixedPort)}`) &&
        networkConfig.lanAccessEnabled &&
        networkConfig.fixedPort === fixedPort &&
        networkConfigMode === 0o600 &&
        (await page.getByText("Local only", { exact: true }).count()) === 0,
      `fixedPort=${String(fixedPort)} origin=${lanOrigin} configMode=${networkConfigMode.toString(8)}`
    );
    check(
      "dialog.lanEnable.keepsCodeAndBannerGone",
      codeAfterLan === pairingCode &&
        mintRequests.length === 1 &&
        lanCommand.includes(lanOrigin) &&
        lanCommand.includes(pairingCode) &&
        dialogBannerGone,
      `codeSame=${codeAfterLan === pairingCode} mintRequests=${mintRequests.length} command=${lanCommand}`
    );

    const lanHealth = (await (await fetch(`${lanOrigin}/health`)).json()) as {
      ok: boolean;
      brainId: string;
    };
    check(
      "lanEndpoint.healthMatchesBrain",

      lanHealth.ok && lanHealth.brainId === identity.brainId,
      `lanHealth=${JSON.stringify(lanHealth)}`
    );

    // mDNS state + actual multicast query.
    const { mdnsActive } = accessAfterLan;
    const mdns = mdnsActive
      ? await queryMdns(identity.brainId)
      : { matched: false, packets: 0, hasBrainId: false, hasTxtV1: false };
    check(
      "mdns.activeAndAdvertisesBrain",
      mdnsActive && mdns.hasBrainId && mdns.hasTxtV1,
      `mdnsActive=${String(mdnsActive)} query=${JSON.stringify(mdns)}`
    );

    // Unified authoritative origin: pairing origin === Sign-in Link origin === recommended endpoint.
    const pairingAfterLan = await rpc<{ brainOrigin: string; code: string }>(
      apiUrl,
      token,
      "computer/createPairingCode",
      { name: "Origin Check" }
    );
    const signInAfterLan = await rpc<{ url: string }>(
      apiUrl,
      token,
      "auth/mintTicket",
      {
        name: "Origin Check Device",
      }
    );
    check(
      "origin.unifiedPairingAndSignIn",
      pairingAfterLan.brainOrigin === lanOrigin &&
        new URL(signInAfterLan.url).origin === lanOrigin,
      `pairing=${pairingAfterLan.brainOrigin} signIn=${new URL(signInAfterLan.url).origin} recommended=${lanOrigin}`
    );
    const signInPageResponse = await fetch(signInAfterLan.url);
    const signInPageHtml = await signInPageResponse.text();
    check(
      "signInLink.lanServesWebApp",
      signInPageResponse.ok && signInPageHtml.includes('<div id="root">'),
      `status=${signInPageResponse.status} bytes=${signInPageHtml.length}`
    );

    // Switch candidate endpoints in the dialog without re-minting.
    const selectTrigger = dialog.locator('button[aria-label="Brain address"]');
    const chooseEndpoint = async (matchText: string): Promise<boolean> => {
      await selectTrigger.click();
      const option = page
        .locator('[role="option"]')
        .filter({ hasText: matchText })
        .first();
      await option.waitFor();
      await option.click();
      return true;
    };
    const loopbackAccess = accessAfterLan.endpoints.find(
      (ep) => ep.kind === "loopback"
    );
    const localLabel =
      loopbackAccess !== undefined ? loopbackAccess.url : "127.0.0.1";
    await chooseEndpoint("[Local]");
    await page.waitForTimeout(300);
    const afterLocalSelectCommand = await commandInput.inputValue();
    const triggerTextAfterLocal = (await selectTrigger.textContent()) ?? "";
    check(
      "dialog.switchToLocalEndpoint.sticks",
      afterLocalSelectCommand.includes(localLabel) &&
        afterLocalSelectCommand.includes(pairingCode) &&
        triggerTextAfterLocal.includes("[Local]"),
      `trigger="${triggerTextAfterLocal}" command="${afterLocalSelectCommand}" expectedLocal=${localLabel}`
    );

    // Switch back to LAN candidate.
    await chooseEndpoint("[LAN]");
    await page.waitForTimeout(300);
    const afterLanSelectCommand = await commandInput.inputValue();
    check(
      "dialog.switchBackToLan",
      afterLanSelectCommand.includes(lanOrigin) &&
        afterLanSelectCommand.includes(pairingCode) &&
        mintRequests.length === 1,
      `command="${afterLanSelectCommand}" mintRequests=${mintRequests.length}`
    );

    // Custom address: invalid inline alert, no crash, then valid live update across tabs + QR.
    await chooseEndpoint("Custom address");
    const customInput = dialog.locator(
      'input[aria-label="Custom Brain address"]'
    );
    await customInput.waitFor();
    await customInput.fill("h");
    const alert = dialog.locator('[role="alert"]');
    await alert.waitFor();
    const alertText = (await alert.textContent()) ?? "";
    const commandsHiddenWhileInvalid =
      (await dialog.locator('input[aria-label="Worker command"]').count()) ===
      0;
    check(
      "dialog.customInvalid.showsInlineAlertAndStaysAlive",
      alertText.includes("Enter a valid http:// or https:// address.") &&
        commandsHiddenWhileInvalid &&
        pageErrors.length === 0,
      `alert="${alertText}" pageErrors=${pageErrors.length}`
    );
    await customInput.fill("https://custom.brain.example.com/");
    await waitFor(async () => {
      const count = await dialog
        .locator('input[aria-label="Worker command"]')
        .count();
      if (count === 0) {
        return;
      }
      const value = await dialog
        .locator('input[aria-label="Worker command"]')
        .inputValue();
      return value.includes("https://custom.brain.example.com")
        ? true
        : undefined;
    }, "custom origin command update");
    const customSh = await dialog
      .locator('input[aria-label="Worker command"]')
      .inputValue();

    await dialog.getByText("Windows PowerShell", { exact: true }).click();
    const customPs1 = await dialog
      .locator('input[aria-label="Worker command"]')
      .inputValue();
    await dialog.getByText("CLI", { exact: true }).click();
    const customCli = await dialog
      .locator('input[aria-label="Worker command"]')
      .inputValue();
    await dialog.getByText("QR Code", { exact: true }).click();
    const deepLinkInput = dialog.locator(
      'input[aria-label="Pairing deep link"]'
    );
    await deepLinkInput.waitFor();
    const deepLink = await deepLinkInput.inputValue();
    const qrSvg = dialog.locator('svg[aria-label="Pairing QR code"]');
    const qrInfo = await qrSvg.evaluate((svg) => {
      const viewBox = svg.getAttribute("viewBox") ?? "";
      const parts = viewBox.split(" ").map(Number);
      const total = parts[2] ?? 0;
      const rect = svg.querySelector("rect");
      const path = svg.querySelector("path");
      const bounds = svg.getBoundingClientRect();
      return {
        viewBox,
        total,
        rectFill: rect?.getAttribute("fill") ?? "",
        pathFill: path?.getAttribute("fill") ?? "",
        rectSize: rect?.getAttribute("width") ?? "",
        width: bounds.width,
        height: bounds.height,
      };
    });
    check(
      "dialog.customValid.updatesAllCommandsAndQr",
      customSh.includes("https://custom.brain.example.com") &&
        customSh.includes(pairingCode) &&
        customPs1.startsWith("irm 'https://custom.brain.example.com") &&
        customPs1.includes(pairingCode) &&
        customCli.includes(
          "aify worker join 'https://custom.brain.example.com'"
        ) &&
        customCli.includes(pairingCode) &&
        deepLink.startsWith("aify://pair?") &&
        deepLink.includes(
          encodeURIComponent("https://custom.brain.example.com")
        ) &&
        deepLink.includes(pairingCode) &&
        deepLink.includes(encodeURIComponent(identity.brainId)) &&
        qrInfo.rectFill.toLowerCase() === "#ffffff" &&
        qrInfo.pathFill.toLowerCase() === "#111111" &&
        mintRequests.length === 1,
      `sh="${customSh}" ps1="${customPs1}" cli="${customCli}" deepLink="${deepLink}" qr=${JSON.stringify(qrInfo)} mintRequests=${mintRequests.length}`
    );

    // QR 4-module quiet zone check: viewBox = matrix size + 8; corners white; dark modules exist.
    const qrSvgShot = await qrSvg.screenshot();
    const qrPixels = await page.evaluate(
      async ({ base64 }: { readonly base64: string }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        const sample = (
          x: number,
          y: number
        ): readonly [number, number, number] => {
          const d = ctx.getImageData(x, y, 1, 1).data;
          return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
        };
        let dark = 0;
        let light = 0;
        for (let y = 0; y < canvas.height; y += 2) {
          for (let x = 0; x < canvas.width; x += 2) {
            const [r, g, b] = sample(x, y);
            if (r < 80 && g < 80 && b < 80) {
              dark += 1;
            }
            if (r > 200 && g > 200 && b > 200) {
              light += 1;
            }
          }
        }
        return {
          width: canvas.width,
          height: canvas.height,
          cornerTopLeft: sample(1, 1),
          cornerTopRight: sample(canvas.width - 2, 1),
          cornerBottomLeft: sample(1, canvas.height - 2),
          cornerBottomRight: sample(canvas.width - 2, canvas.height - 2),
          dark,
          light,
        };
      },
      { base64: qrSvgShot.toString("base64") }
    );
    const quietSize =
      qrInfo.total > 0
        ? Math.round(((qrInfo.total - 8) / qrInfo.total) * qrInfo.width)
        : 0;
    check(
      "qr.fourModuleQuietZoneReadable",
      qrInfo.total >= 21 &&
        Number.isInteger(qrInfo.total) &&
        qrPixels.cornerTopLeft.every((c) => c > 220) &&
        qrPixels.cornerTopRight.every((c) => c > 220) &&
        qrPixels.cornerBottomLeft.every((c) => c > 220) &&
        qrPixels.cornerBottomRight.every((c) => c > 220) &&
        qrPixels.dark > 50 &&
        quietSize > 0,
      `viewBox=${qrInfo.viewBox} size=${qrInfo.width}x${qrInfo.height} quietZoneApproxPx=${quietSize} pixels=${JSON.stringify(qrPixels)}`
    );
    await page.screenshot({
      path: path.join(shotsDir, "02-pair-dialog-light-qr.png"),
      fullPage: true,
    });
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });

    // Visual matrix: light/dark × Transparency off/on for Computers settings, dialog and QR.
    const visualResults: Record<string, unknown>[] = [];
    for (const transparency of [false, true]) {
      for (const mode of ["light", "dark"]) {
        await page.evaluate(
          ({ transparencyOn, modeValue }) => {
            localStorage.setItem("theme", modeValue);
            localStorage.setItem("ui-theme", "system");
            localStorage.setItem("transparency", String(transparencyOn));
          },
          { transparencyOn: transparency, modeValue: mode }
        );
        await page.goto(apiUrl);
        await page
          .getByRole("button", { name: "New Session", exact: true })
          .waitFor();
        await openComputers();
        await page.waitForTimeout(200);
        const key = `${transparency ? "transparency-on" : "transparency-off"}-${mode}`;
        const rootState = await page.evaluate(() => {
          const root = document.documentElement;
          const group = document.querySelector('[data-part="setting-group"]');
          const groupStyle = group ? getComputedStyle(group) : null;
          return {
            classes: root.className,
            theme: root.dataset.theme ?? null,
            transparency: Object.hasOwn(root.dataset, "transparency"),
            settingGroupBackground: groupStyle?.backgroundColor ?? null,
            settingGroupBackdrop: groupStyle?.backdropFilter ?? null,
            settingGroupBorder: groupStyle?.borderColor ?? null,
          };
        });
        const warningVisible = await page
          .getByText(
            "This Brain only listens on localhost (127.0.0.1). Other computers cannot reach it yet."
          )
          .count();
        const brainIdContrast = await measureContrast(page, "code");
        const settingsShot = path.join(shotsDir, `computers-${key}.png`);
        await page.screenshot({ path: settingsShot, fullPage: true });

        await page
          .getByRole("button", { name: "Pair Computer", exact: true })
          .click();
        const themeDialog = page.getByRole("dialog", {
          name: "Pair Remote Computer",
        });
        await themeDialog.waitFor();
        await themeDialog
          .getByRole("button", { name: "Generate Pairing Code", exact: true })
          .click();
        await themeDialog.getByText("QR Code", { exact: true }).click();
        await themeDialog
          .locator('svg[aria-label="Pairing QR code"]')
          .waitFor();
        const customInputNotPresent =
          (await themeDialog
            .locator('input[aria-label="Custom Brain address"]')
            .count()) === 0;
        const dialogContrast = await measureContrast(page, '[role="dialog"]');
        const dialogTitleContrast = await measureContrast(
          page,
          '[data-slot="dialog-title"]'
        );
        const deepLinkContrast = await measureContrast(
          page,
          'input[aria-label="Pairing deep link"]'
        );
        const qrThemeShot = await themeDialog
          .locator('svg[aria-label="Pairing QR code"]')
          .screenshot();
        const qrCorners = await page.evaluate(
          async ({ base64 }: { readonly base64: string }) => {
            const image = new Image();
            image.src = `data:image/png;base64,${base64}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(image, 0, 0);
            const pixel = (x: number, y: number) => {
              const d = ctx.getImageData(x, y, 1, 1).data;
              return [d[0]!, d[1]!, d[2]!];
            };
            return {
              corner: pixel(1, 1),
              corner2: pixel(canvas.width - 2, canvas.height - 2),
            };
          },
          { base64: qrThemeShot.toString("base64") }
        );
        await page.screenshot({
          path: path.join(shotsDir, `pair-dialog-${key}.png`),
          fullPage: true,
        });
        visualResults.push({
          key,
          rootState,
          warningVisible,
          brainIdContrast,
          dialogContrast,
          dialogTitleContrast,
          deepLinkContrast,
          qrCorners,
          customInputNotPresent,
          screenshot: settingsShot,
        });
        await themeDialog
          .getByRole("button", { name: "Done", exact: true })
          .click();
        await themeDialog.waitFor({ state: "hidden" });
      }
    }
    report.visualMatrix = visualResults;
    for (const entry of visualResults as {
      key: string;
      rootState: {
        classes: string;
        transparency: boolean;
        settingGroupBackground: string;
      };
      brainIdContrast: { ratio: number } | null;
      dialogContrast: { ratio: number } | null;
      dialogTitleContrast: { ratio: number } | null;
      deepLinkContrast: { ratio: number } | null;
      qrCorners: { corner: number[]; corner2: number[] };
      customInputNotPresent: boolean;
    }[]) {
      const expectedDark = entry.key.endsWith("-dark");
      const expectedTransparency = entry.key.startsWith("transparency-on");
      check(
        `visual.${entry.key}.mode`,
        entry.rootState.classes.includes(expectedDark ? "dark" : "light") &&
          entry.rootState.transparency === expectedTransparency &&
          entry.customInputNotPresent,
        JSON.stringify(entry.rootState)
      );
      const ratios = [
        entry.brainIdContrast?.ratio ?? 0,
        entry.dialogContrast?.ratio ?? 0,
        entry.dialogTitleContrast?.ratio ?? 0,
        entry.deepLinkContrast?.ratio ?? 0,
      ];
      check(
        `visual.${entry.key}.contrast`,
        ratios.every((ratio) => ratio >= 4.5),
        `ratios=${JSON.stringify(ratios)} details=${JSON.stringify({
          brainId: entry.brainIdContrast,
          dialog: entry.dialogContrast,
          title: entry.dialogTitleContrast,
          deepLink: entry.deepLinkContrast,
        })}`
      );
      check(
        `visual.${entry.key}.qrQuietZone`,
        entry.qrCorners.corner.every((c) => c > 220) &&
          entry.qrCorners.corner2.every((c) => c > 220),
        JSON.stringify(entry.qrCorners)
      );
    }

    // Keep theme back to default light, transparency off for cleanup.
    await page.close();
    await context.close();
    await browser.close();
    browser = undefined;

    check(
      "browser.noPageErrors",
      pageErrors.length === 0,
      `pageErrors=${JSON.stringify(pageErrors)}`
    );
    check(
      "browser.noConsoleErrors",
      consoleErrors.length === 0,
      `consoleErrors=${JSON.stringify(consoleErrors)}`
    );

    // Restart on the same data dir: fixed port + brainId + network-access persist.
    const firstPort = firstRun.port;
    await stopChild(server.child);
    server = undefined;
    const restarted = await startServer({
      env: serverEnv,
      logPath: path.join(logsDir, "api-2.log"),
    });
    server = restarted;
    const restartedHealth = (await (
      await fetch(`${restarted.apiUrl}/health`)
    ).json()) as {
      ok: boolean;
      brainId: string;
      protocolVersion: number;
    };
    const restartedAccess = await readAccess(restarted.apiUrl);
    const restartedSignInUrl = restarted.printedSignInUrl;
    const networkConfigAfter = JSON.parse(
      readFileSync(networkConfigPath, "utf-8")
    ) as {
      lanAccessEnabled: boolean;
      fixedPort: number | null;
    };
    check(
      "restart.keepsFixedPortAndBrainId",
      restarted.port === fixedPort &&
        restarted.port === networkConfigAfter.fixedPort &&
        restartedHealth.brainId === identity.brainId &&
        restartedHealth.protocolVersion === 1 &&
        restartedAccess.lanAccessEnabled &&
        restartedAccess.fixedPort === fixedPort &&
        restartedAccess.accessMode === "lan" &&
        restartedAccess.mdnsActive &&
        new URL(restartedSignInUrl).port === String(fixedPort) &&
        new URL(restartedSignInUrl).hostname !== "127.0.0.1",
      `firstPort=${firstPort} restartedPort=${restarted.port} fixedPort=${String(fixedPort)} health=${JSON.stringify(restartedHealth)} signInOrigin=${new URL(restartedSignInUrl).origin} accessMode=${restartedAccess.accessMode}`
    );
    const restartedLanHealth = (await (
      await fetch(`${lanOrigin}/health`)
    ).json()) as {
      ok: boolean;
      brainId: string;
    };
    check(
      "restart.lanEndpointAnswers",

      restartedLanHealth.ok && restartedLanHealth.brainId === identity.brainId,
      JSON.stringify(restartedLanHealth)
    );

    // Multi-process worker.mjs live pairing + config.json v2 + route failover via endpoint push.
    // Use the running Brain (LAN origin) and a real standalone worker.mjs child.
    const workerDir = mkdtempSync(path.join(tmpdir(), "aify-accept-worker-"));
    try {
      if (!existsSync(WORKER_BUNDLE)) {
        throw new Error(`Worker bundle missing at ${WORKER_BUNDLE}`);
      }
      // Pair via API then launch worker.mjs start with config dir env.
      const pairCode = await rpc<{
        code: string;
        brainOrigin: string;
        endpoints: readonly { url: string }[];
      }>(restarted.apiUrl, token, "computer/createPairingCode", {
        name: "Acceptance Worker",
      });
      check(
        "workerPairing.returnsMultiRoutePayload",
        pairCode.brainOrigin === lanOrigin &&
          pairCode.endpoints.some((ep) => ep.url === lanOrigin),
        `origin=${pairCode.brainOrigin} endpoints=${JSON.stringify(pairCode.endpoints)}`
      );
      const workerLogs: string[] = [];
      const worker = spawn(
        process.execPath,
        [
          WORKER_BUNDLE,
          "worker",
          "join",
          lanOrigin,
          pairCode.code,
          "--name",
          "Acceptance Worker",
          "--config-dir",
          workerDir,
        ],
        {
          cwd: workDir,
          env: { ...process.env },
          stdio: ["ignore", "pipe", "pipe"],
        }
      );
      worker.stdout?.on("data", (chunk: Buffer) =>
        workerLogs.push(chunk.toString("utf-8"))
      );
      worker.stderr?.on("data", (chunk: Buffer) =>
        workerLogs.push(chunk.toString("utf-8"))
      );
      try {
        await waitFor(
          () =>
            workerLogs.join("").includes(`[worker] connected to ${lanOrigin}`)
              ? true
              : undefined,
          "worker join connected",
          20_000
        );
        const cfgPath = path.join(workerDir, "config.json");
        const cfg = JSON.parse(readFileSync(cfgPath, "utf-8")) as {
          version: number;
          brainId: string;
          endpoints: readonly { url: string; kind: string }[];
        };
        const cfgMode = statSync(cfgPath).mode & 0o777;
        check(
          "worker.configV2.atomicPermissions",
          cfg.version === 2 &&
            cfg.brainId === identity.brainId &&
            cfgMode === 0o600 &&
            cfg.endpoints.some((ep) => ep.url === lanOrigin) &&
            readFileSync(cfgPath, "utf-8").endsWith("\n"),
          `mode=${cfgMode.toString(8)} cfg=${JSON.stringify({ version: cfg.version, brainId: cfg.brainId, endpoints: cfg.endpoints })}`
        );
        // Wait until worker.hello completes and the Computer is online before pushing endpoints.
        await waitFor(
          async () => {
            const list = await rpc<{
              computers: { name: string; status: string }[];
            }>(restarted.apiUrl, token, "computer/list", {});
            const target = list.computers.find(
              (computer) => computer.name === "Acceptance Worker"
            );
            return target?.status === "online" ? target : undefined;
          },
          "worker hello online",
          15_000
        );
        // Live endpoint refresh push: add a distinct custom public origin; the connected
        // Worker receives `brain.endpointsUpdated` and atomically rewrites config.json.
        const pushedOrigin = `http://localhost:${String(fixedPort)}`;
        await rpc(restarted.apiUrl, token, "network/updateAccess", {
          customPublicOrigin: pushedOrigin,
        });
        await waitFor(
          async () => {
            const nowCfg = JSON.parse(readFileSync(cfgPath, "utf-8")) as {
              version: number;
              endpoints: { url: string; kind: string }[];
            };
            return nowCfg.endpoints.some((ep) => ep.url === pushedOrigin)
              ? nowCfg
              : undefined;
          },
          "worker config rewrite on endpoint push",
          15_000
        );
        const pushedCfg = JSON.parse(readFileSync(cfgPath, "utf-8")) as {
          version: number;
          brainId: string;
          endpoints: { url: string; kind: string }[];
        };
        check(
          "worker.endpointPushRewritesConfig",
          pushedCfg.version === 2 &&
            pushedCfg.brainId === identity.brainId &&
            pushedCfg.endpoints.some(
              (ep) => ep.url === pushedOrigin && ep.kind === "public"
            ) &&
            (statSync(cfgPath).mode & 0o777) === 0o600,
          `pushedOrigin=${pushedOrigin} endpoints=${JSON.stringify(pushedCfg.endpoints)}`
        );
      } finally {
        try {
          worker.kill("SIGTERM");
        } catch {
          // ignore
        }
        await new Promise<void>((resolve) => {
          if (worker.exitCode !== null) {
            resolve();
            return;
          }
          const t = setTimeout(() => {
            try {
              worker.kill("SIGKILL");
            } catch {
              // ignore
            }
            resolve();
          }, 4000);
          worker.once("exit", () => {
            clearTimeout(t);
            resolve();
          });
        });
      }
    } finally {
      rmSync(workerDir, { recursive: true, force: true });
    }
  } catch (error) {
    check(
      "probe.crashed",
      false,
      error instanceof Error ? (error.stack ?? error.message) : String(error)
    );
  } finally {
    if (browser !== undefined) {
      await browser.close().catch(() => undefined);
    }
    await stopChild(server?.child);
    const failed = checks.filter((entry) => !entry.ok);
    report.checks = checks;
    report.summary = {
      total: checks.length,
      passed: checks.length - failed.length,
      failed: failed.length,
      failedIds: failed.map((entry) => entry.id),
    };
    const reportPath = path.join(workDir, "report.json");
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    process.stdout.write(`\nReport: ${reportPath}\n`);
    process.stdout.write(`${JSON.stringify(report.summary)}\n`);
    process.exit(failed.length > 0 ? 1 : 0);
  }
}

void main();
