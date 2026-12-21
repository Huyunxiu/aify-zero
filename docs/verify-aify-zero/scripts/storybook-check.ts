/**
 * Live proof for the extension cards in the Storybook workbench.
 *
 * The workbench draws one row per step view from plain values, so it reaches
 * the cards without a server. This helper checks the facts the fixture holds:
 * the fallback card of an unregistered extension, a failed tool row next to a
 * completed one, the chain that opens and closes, and the two toolbar modes.
 *
 * It does not claim to prove that a silent part draws nothing: the fixture has
 * no silent part, and `extension-protocol.ts` proves that fact in the running
 * app instead.
 *
 * Usage:
 *   vp run storybook
 *   vp exec tsx docs/verify-aify-zero/scripts/storybook-check.ts \
 *     --base http://localhost:6006
 *
 * Evidence: .e2e/verify/evidence/<stamp>/storybook/.
 * Exit: 0 when every check passes, 1 when one fails.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";

import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

configurePlaywrightEnv();
// Configure the browser paths before `@playwright/test` loads.
const { chromium, expect } = await import("@playwright/test");

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const argv = process.argv.slice(2);
const valueOf = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
};

const base = valueOf("base") ?? "http://localhost:6006";
const stamp =
  valueOf("stamp") ?? new Date().toISOString().replace(/[:.]/gu, "-");
const outDir = resolvePath(
  valueOf("out") ??
    join(REPO_ROOT, ".e2e", "verify", "evidence", stamp, "storybook")
);
mkdirSync(outDir, { recursive: true });

type Status = "PASS" | "FAIL";
type Check = { id: string; status: Status; detail: string };

const checks: Check[] = [];
const consoleErrors: string[] = [];

const record = (id: string, ok: boolean, detail: string): void => {
  const status: Status = ok ? "PASS" : "FAIL";
  checks.push({ id, status, detail });
  console.log(`[${status}] ${id} :: ${detail}`);
};

const storyUrl = (id: string, mode: "dark" | "light"): string => {
  const query = new URLSearchParams({
    id,
    viewMode: "story",
    globals: `language:en-US;mode:${mode}`,
  });
  return `${base}/iframe.html?${query.toString()}`;
};

const rowOf = (page: Page, text: string) =>
  page
    .locator('[data-slot="agent-step-row"]')
    .filter({ hasText: text })
    .first();

const shot = async (page: Page, name: string): Promise<void> => {
  const path = join(outDir, name);
  await page.screenshot({ path, fullPage: true });
  console.log(`[shot] ${path}`);
};

const main = async (): Promise<void> => {
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    consoleErrors.push(`pageerror: ${error.message}`);
  });

  try {
    // 1. The fallback card of an extension that registers no view.
    await page.goto(storyUrl("blocks-assistantmessage--every-step", "dark"));
    await expect(
      page.locator('[data-slot="agent-step-row"]').first()
    ).toBeVisible({ timeout: 60_000 });

    const card = rowOf(page, "PR Review");
    record(
      "fallback.card-row",
      (await card.count()) > 0,
      "the fallback card draws a row"
    );
    record(
      "fallback.summary",
      (await page.getByText("1 finding in auth.ts", { exact: true }).count()) >
        0,
      "the row carries the fallback text"
    );
    await card.click();
    try {
      await page
        .getByText("acme.pr-review", { exact: true })
        .first()
        .waitFor({ timeout: 10_000 });
    } catch {
      // The check below names the miss instead of hiding it.
    }
    record(
      "fallback.plugin-id",
      (await page.getByText("acme.pr-review", { exact: true }).count()) > 0,
      "the opened card names the owning plugin"
    );

    // 2. A failed row beside a completed one, in the same chain.
    const failedRows = await page
      .locator('[data-slot="agent-step-row"][data-status="failed"]')
      .count();
    const completeRows = await page
      .locator('[data-slot="agent-step-row"][data-status="complete"]')
      .count();
    record(
      "chain.statuses-differ",
      failedRows > 0 && completeRows > 0,
      `failed rows: ${failedRows}; complete rows: ${completeRows}`
    );
    // `StepLabel` draws the action and the detail as two spans with a margin,
    // so their textContent has no space between them.
    const grepStatus = await rowOf(page, "Grep").getAttribute("data-status");
    const extensionStatus = await rowOf(page, "PR Review").getAttribute(
      "data-status"
    );
    record(
      "chain.failed-vs-complete",
      grepStatus === "failed" && extensionStatus === "complete",
      `Grep row: ${String(grepStatus)}; extension row: ${String(extensionStatus)}`
    );
    await shot(page, "01-fallback-card-dark.png");

    // 3. The toolbar switches the mode: the two palettes must not paint the
    // same page background.
    const darkBackground = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor
    );
    await page.goto(storyUrl("blocks-assistantmessage--every-step", "light"));
    await expect(
      page.locator('[data-slot="agent-step-row"]').first()
    ).toBeVisible({ timeout: 60_000 });
    const lightBackground = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor
    );
    record(
      "toolbar.mode-switch",
      darkBackground !== lightBackground,
      `body background dark=${darkBackground} light=${lightBackground}`
    );
    record(
      "fallback.card-light",
      (await rowOf(page, "PR Review").count()) > 0,
      "the fallback card draws in the light palette"
    );
    await shot(page, "02-fallback-card-light.png");

    // 4. A settled turn opens and closes its chain.
    await page.goto(
      storyUrl("blocks-assistantmessage--done-with-answer", "dark")
    );
    const header = page.getByRole("button", { name: /^Worked for / }).first();
    await header.waitFor({ timeout: 60_000 });
    const before = await header.getAttribute("aria-expanded");
    await header.click();
    const opened = await header.getAttribute("aria-expanded");
    await header.click();
    const closed = await header.getAttribute("aria-expanded");
    record(
      "chain.toggle",
      before !== opened && closed === before,
      `aria-expanded ${String(before)} -> ${String(opened)} -> ${String(closed)}`
    );
    await shot(page, "03-chain.png");
  } finally {
    await browser.close();
  }

  const failed = checks.filter((check) => check.status === "FAIL");
  writeFileSync(
    join(outDir, "storybook-check.json"),
    `${JSON.stringify({ checks, consoleErrors }, undefined, 2)}\n`
  );
  console.log(
    `[summary] ${checks.length - failed.length}/${checks.length} passed; console errors: ${consoleErrors.length}`
  );
  process.exit(failed.length === 0 ? 0 : 1);
};

void main();
