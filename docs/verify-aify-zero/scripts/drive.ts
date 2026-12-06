/**
 * Drive one mapped feature against the recorded scene and save proof.
 *
 * The scene must already run (`scene.ts start`). This script mints its own
 * Sign-in Link, opens it in a headless Chromium, walks the feature path, writes one
 * screenshot per state into `.e2e/verify/evidence/<stamp>/`, and checks the
 * persisted side effect through the API. A ticket buys one exchange and expires in
 * ten minutes, so the recorded link goes stale during a long pass.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/drive.ts --feature session-lifecycle
 *
 * The scene's fake provider script must match the feature. Choose the scenario in
 * `scene.ts start`; this script names the one it needs and stops with the exact
 * command when the scene runs another one.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const STATE_PATH = join(REPO_ROOT, ".e2e", "verify", "current.json");

/** The composer takes its accessible name from its placeholder text. */
const COMPOSER_NAME = "What would you like to know?";

type SceneState = {
  readonly scenario: string;
  readonly pid: number;
  readonly loginUrl: string;
  readonly apiUrl: string;
  readonly token: string;
};

type DriveContext = {
  readonly page: Page;
  readonly state: SceneState;
  readonly evidenceDir: string;
};

/** A failed step. The message names the step that broke. */
class DriveFailedError extends Error {
  readonly name = "DriveFailedError";
}

const argv = process.argv.slice(2);
const valueOf = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
};

/** Every recorded line, saved as `drive.log` when the pass ends. */
const log: string[] = [];

/** Where this pass saves proof; set before the first step. */
let evidenceDir: string | undefined;

const record = (line: string): void => {
  log.push(line);
  console.log(line);
};

const flush = (): void => {
  if (evidenceDir !== undefined) {
    writeFileSync(join(evidenceDir, "drive.log"), `${log.join("\n")}\n`);
  }
};

const readState = (): SceneState => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(STATE_PATH, "utf-8"));
  } catch {
    throw new DriveFailedError(
      `no scene at ${STATE_PATH}; run scene.ts start first`
    );
  }
  return parsed as SceneState;
};

/**
 * Mint a fresh Sign-in Link for this pass.
 *
 * A ticket buys one exchange and expires after ten minutes, so a pass must not
 * depend on the link the scene recorded.
 */
const mintLoginUrl = async (state: SceneState): Promise<string> => {
  const response = await fetch(`${state.apiUrl}/api/openapi/auth/tickets`, {
    body: JSON.stringify({ name: "verify drive" }),
    headers: {
      authorization: `Bearer ${state.token}`,
      "content-type": "application/json",
    },
    method: "POST",
  });

  if (!response.ok) {
    throw new DriveFailedError(
      `the API refused to mint a Sign-in Link: ${response.status} ${await response.text()}`
    );
  }

  const { url } = (await response.json()) as { url: string };

  return url;
};

/** Call one oRPC RPC route with the scene's machine token. */
const callRpc = async (
  state: SceneState,
  route: string,
  body: unknown
): Promise<{ status: number; json: unknown }> => {
  const response = await fetch(`${state.apiUrl}/api/rpc/${route}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${state.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ json: body }),
  });
  return { status: response.status, json: await response.json() };
};

/** One user turn, in the shape the transport expects. */
const userTurn = (id: string, text: string) => ({
  id,
  type: "user",
  createdAt: 0,
  status: "done",
  content: [
    {
      id: `${id}-step`,
      type: "user",
      createdAt: 0,
      status: "done",
      content: [{ type: "text", text, createdAt: 0 }],
    },
  ],
});

const screenshot = async (
  context: DriveContext,
  name: string
): Promise<void> => {
  const path = join(context.evidenceDir, `${name}.png`);
  await context.page.screenshot({ path });
  record(`shot ${name}.png`);
};

/**
 * Session lifecycle: create, settle one turn, delete, then prove the session is
 * absent in the list, after a reload, and through the API.
 *
 * Needs the `session-delete` scenario: it titles the first session `Session one`.
 */
const driveSessionLifecycle = async (context: DriveContext): Promise<void> => {
  const { page, state } = context;

  if (state.scenario !== "session-delete") {
    throw new DriveFailedError(
      `scene runs scenario "${state.scenario}"; run scene.ts stop, then scene.ts --scenario session-delete`
    );
  }

  // A scene serves one pass: a failed pass leaves its session behind, and the
  // next run would then delete the wrong row and never reach the empty state.
  const before = await callRpc(state, "session/listSessions", {
    direction: "desc",
  });
  const leftover =
    (before.json as { json?: { sessions?: unknown[] } }).json?.sessions ?? [];
  if (leftover.length > 0) {
    throw new DriveFailedError(
      `the scene holds ${leftover.length} session(s); a pass needs a fresh scene: scene.ts stop, then scene.ts --scenario session-delete`
    );
  }

  await page.goto(await mintLoginUrl(state));
  const newSession = page.getByText("New Session", { exact: true });
  await expect(newSession).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "01-home");

  await newSession.click();
  const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
  await expect(composer).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "02-new-session");

  await composer.click();
  await page.keyboard.type("First message");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const settled = page.locator(
    '[data-slot="assistant-message"][data-turn-status="done"]'
  );
  await expect(settled).toHaveCount(1, { timeout: 60_000 });
  const row = page.getByRole("button", { name: /Session one/u });
  await expect(row).toBeVisible({ timeout: 20_000 });
  await screenshot(context, "03-settled");

  // The API names the session id; the UI only shows the title.
  const listed = await callRpc(state, "session/listSessions", {
    direction: "desc",
  });
  const sessions = (
    listed.json as { json?: { sessions?: { id: string; title: string }[] } }
  ).json?.sessions;
  const target = sessions?.find((item) => item.title === "Session one");
  if (target === undefined) {
    throw new DriveFailedError(
      `the API list has no "Session one" row: ${JSON.stringify(listed.json)}`
    );
  }
  record(`session ${target.id}`);

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByText("Delete session", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await screenshot(context, "04-confirm");

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Start a session", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("Session one", { exact: true })).toHaveCount(0);
  await screenshot(context, "05-deleted");

  await page.reload();
  await expect(newSession).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("Session one", { exact: true })).toHaveCount(0, {
    timeout: 20_000,
  });
  await screenshot(context, "06-after-reload");

  // Persisted side effect: the API refuses a new Inbox Item for the deleted id.
  const refused = await callRpc(state, "session/enqueueInboxItem", {
    sessionId: target.id,
    dedupeKey: "verify-after-delete",
    mode: "followup",
    turn: userTurn("verify-turn", "after delete"),
    model: { providerId: "fake", modelId: "fake-fast" },
  });
  const code = (refused.json as { json?: { code?: string } }).json?.code;
  if (refused.status !== 404 || code !== "SESSION_NOT_FOUND") {
    throw new DriveFailedError(
      `enqueue after delete returned ${refused.status} ${code ?? "no code"}; expected 404 SESSION_NOT_FOUND`
    );
  }
  record(
    "API refuses an Inbox Item for the deleted session (404 SESSION_NOT_FOUND)"
  );

  const after = await callRpc(state, "session/listSessions", {
    direction: "desc",
  });
  const afterSessions = (
    after.json as { json?: { sessions?: { id: string }[] } }
  ).json?.sessions;
  if (afterSessions?.some((item) => item.id === target.id) === true) {
    throw new DriveFailedError(`the API list still holds ${target.id}`);
  }
  record("API list does not hold the deleted session");
};

const FEATURES: Record<
  string,
  { scenario: string; drive: (context: DriveContext) => Promise<void> }
> = {
  "session-lifecycle": {
    scenario: "session-delete",
    drive: driveSessionLifecycle,
  },
};

const main = async (): Promise<void> => {
  const feature = valueOf("feature") ?? "session-lifecycle";
  const entry = FEATURES[feature];
  if (entry === undefined) {
    throw new DriveFailedError(
      `unknown feature "${feature}"; known features: ${Object.keys(FEATURES).join(", ")}`
    );
  }

  const state = readState();
  if (state.scenario !== entry.scenario) {
    throw new DriveFailedError(
      `scene runs scenario "${state.scenario}"; run scene.ts stop, then scene.ts --scenario ${entry.scenario}`
    );
  }

  const startedAt = new Date().toISOString().replace(/[:.]/gu, "-");
  const dir = join(REPO_ROOT, ".e2e", "verify", "evidence", startedAt);
  evidenceDir = dir;
  mkdirSync(dir, { recursive: true });

  record(`[drive] feature=${feature} scenario=${state.scenario}`);
  record(`[drive] evidence=${dir}`);

  const browser = await chromium.launch();
  try {
    const browserContext = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1280, height: 900 },
    });
    const page = await browserContext.newPage();
    const driveContext: DriveContext = {
      page,
      state,
      evidenceDir: dir,
    };

    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => {
      consoleErrors.push(String(error));
    });

    try {
      await entry.drive(driveContext);
    } catch (error) {
      await screenshot(driveContext, "99-failure").catch(
        (shotError: unknown) => {
          record(`the failure screenshot did not save: ${String(shotError)}`);
        }
      );
      throw new DriveFailedError(
        error instanceof Error ? error.message : String(error)
      );
    }

    writeFileSync(
      join(dir, "console.log"),
      consoleErrors.length === 0
        ? "no console errors\n"
        : `${consoleErrors.join("\n")}\n`
    );
    record(
      consoleErrors.length === 0
        ? "no console errors"
        : `WARN ${consoleErrors.length} console error(s); see console.log`
    );

    await browserContext.close();
  } finally {
    await browser.close();
  }

  record(`PASS ${feature}`);
  record(`[drive] evidence=${dir}`);
  flush();
};

try {
  await main();
} catch (error) {
  const message =
    error instanceof DriveFailedError ? error.message : String(error);
  record(`FAIL ${message}`);
  flush();
  console.error(`[drive] FAIL ${message}`);
  process.exit(1);
}
