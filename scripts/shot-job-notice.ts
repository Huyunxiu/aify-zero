/**
 * Capture the completion notice in a real session.
 *
 * The stack is the one the job-notice end-to-end case uses: real API, real
 * runner, host sandbox, job registry, inbox, and fake provider. The script
 * opens the notice, proves the keyboard path, and saves the light and dark
 * dialog.
 *
 * Usage: `tsx scripts/shot-job-notice.ts`. The files go to
 * `.e2e/job-notice-shots/`, which Git ignores.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, expect } from "@playwright/test";

import { PROJECT_NAME, startStack } from "../e2e/harness";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT_DIR = join(REPO_ROOT, ".e2e", "job-notice-shots");

const COMPOSER_NAME = "What would you like to know?";
const MESSAGE = "Run a command in the background";
const FIRST_ANSWER = "It is now running in the background.";
const NOTICE_MARKER = "Job finished";

const main = async (): Promise<void> => {
  rmSync(OUT_DIR, { force: true, recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });

  const stack = await startStack({ scenario: "job-notice" });
  const browser = await chromium.launch();

  try {
    const context = await browser.newContext({
      deviceScaleFactor: 2,
      viewport: { height: 900, width: 1280 },
    });
    const page = await context.newPage();

    await page.goto(stack.loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "New project" }).click();
    await page.getByPlaceholder("My project").fill(PROJECT_NAME);
    await page
      .getByPlaceholder("/Users/me/code/my-project")
      .fill(stack.projectDir);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText(PROJECT_NAME)).toBeVisible();

    await page.getByText(PROJECT_NAME).first().hover();
    await page
      .getByRole("button", { name: "New session in this project" })
      .click();

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type(MESSAGE);
    const send = page.getByRole("button", { name: "Send" });
    await expect(send).toBeEnabled();
    await send.click();

    await expect(page.getByText(FIRST_ANSWER)).toBeVisible();

    const notice = page.getByRole("button", { name: NOTICE_MARKER });
    await expect(notice).toBeVisible({ timeout: 90_000 });
    await notice.scrollIntoViewIfNeeded();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    await page.screenshot({
      path: join(OUT_DIR, "real-session-light-page.png"),
    });
    await notice.screenshot({
      path: join(OUT_DIR, "real-session-light-notice.png"),
    });

    // Enter opens the dialog. Escape closes it and puts focus back on the row.
    await notice.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(
      page.getByRole("heading", { name: NOTICE_MARKER })
    ).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(OUT_DIR, "real-session-light-dialog.png"),
    });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(notice).toBeFocused();

    // The same record in the dark theme.
    await page.evaluate(() => {
      localStorage.setItem("theme", "dark");
    });
    await page.reload();
    const darkNotice = page.getByRole("button", { name: NOTICE_MARKER });
    await expect(darkNotice).toBeVisible({ timeout: 90_000 });
    await darkNotice.scrollIntoViewIfNeeded();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    await page.screenshot({
      path: join(OUT_DIR, "real-session-dark-page.png"),
    });
    await darkNotice.screenshot({
      path: join(OUT_DIR, "real-session-dark-notice.png"),
    });
    await darkNotice.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({
      path: join(OUT_DIR, "real-session-dark-dialog.png"),
    });

    console.log(`Saved screenshots in ${OUT_DIR}`);
  } finally {
    await browser.close();
    await stack.stop();
  }
};

await main();
