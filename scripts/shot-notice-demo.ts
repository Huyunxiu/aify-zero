/**
 * Capture the three completion-notice demos in a real browser.
 *
 * The script starts the real Vite dev server, opens `?noticeDemo=1|2|3`, and saves
 * the light and dark page and dialog for each variant. It also proves the keyboard
 * path: Enter opens, Escape closes, and focus returns to the marker. A short notice
 * must have no button.
 *
 * Usage: `tsx scripts/shot-notice-demo.ts`. The files go to
 * `.e2e/notice-demo-shots/`, which Git ignores.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { NOTICE_VARIANTS } from "../apps/web/src/demo/notice-variants";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const VP_BIN = join(REPO_ROOT, "node_modules", ".bin", "vp");
const OUT_DIR = join(REPO_ROOT, ".e2e", "notice-demo-shots");

const THEMES = ["light", "dark"] as const;

type Theme = (typeof THEMES)[number];

/** Let the system pick a free port. */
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

/** Poll until the dev server answers. */
const waitForServer = async (url: string): Promise<void> => {
  const deadline = Date.now() + 60_000;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return;
      }
    } catch {
      // The server is not listening yet.
    }

    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
  }

  throw new Error(`The dev server did not answer at ${url}`);
};

/** Stop the child and the process group Vite starts. */
const stopChild = async (child: ChildProcess): Promise<void> => {
  const { pid } = child;
  if (pid === undefined || child.exitCode !== null) {
    return;
  }

  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve();
    };

    const timer = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      finish();
    }, 5000);

    child.once("exit", () => {
      clearTimeout(timer);
      finish();
    });
  });
};

/** The product's own notice label, in the default language. */
const NOTICE_DIALOG_TITLE = "Job finished";

/** Set the theme before the first paint, which is how the app reads it. */
const openVariant = async (
  page: Page,
  baseUrl: string,
  param: string,
  theme: Theme
): Promise<void> => {
  await page.addInitScript((nextTheme) => {
    localStorage.setItem("theme", nextTheme);
  }, theme);
  await page.goto(`${baseUrl}/?noticeDemo=${param}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
};

/** Prove the keyboard path and return focus to the marker. */
const proveKeyboard = async (page: Page, trigger: Locator): Promise<void> => {
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: NOTICE_DIALOG_TITLE })
  ).toBeVisible();
  const animation = await page
    .locator('[data-slot="dialog-content"]')
    .evaluate((element) => getComputedStyle(element).animationName);
  expect(animation).toBe("none");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(trigger).toBeFocused();
};

/** A short notice must not offer a dialog. */
const proveShortIsStatic = async (page: Page): Promise<void> => {
  await expect(page.getByRole("button", { name: /pnpm test/u })).toHaveCount(0);
  await expect(page.getByRole("note")).toHaveCount(3);
};

const capture = async (page: Page, name: string): Promise<string> => {
  const path = join(OUT_DIR, name);
  await page.screenshot({ path });
  return path;
};

/** Capture one element, which gives the short row a proof of its own. */
const captureLocator = async (
  locator: Locator,
  name: string
): Promise<string> => {
  const path = join(OUT_DIR, name);
  await locator.screenshot({ path });
  return path;
};

const main = async (): Promise<void> => {
  rmSync(OUT_DIR, { force: true, recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });

  const [apiPort, webPort] = await Promise.all([freePort(), freePort()]);
  const baseUrl = `http://127.0.0.1:${String(webPort)}`;
  const logPath = join(OUT_DIR, "web.log");
  const child = spawn(VP_BIN, ["run", "web#dev"], {
    cwd: REPO_ROOT,
    detached: true,
    env: {
      ...process.env,
      AIFY_API_ORIGIN: "",
      AIFY_API_PORT: String(apiPort),
      AIFY_WEB_PORT: String(webPort),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    writeFileSync(logPath, chunk.toString("utf-8"), { flag: "a" });
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    writeFileSync(logPath, chunk.toString("utf-8"), { flag: "a" });
  });

  const browser = await chromium.launch();

  try {
    await waitForServer(baseUrl);

    const shots: string[] = [];

    for (const variant of NOTICE_VARIANTS) {
      for (const theme of THEMES) {
        const context = await browser.newContext({
          deviceScaleFactor: 2,
          viewport: { height: 900, width: 1280 },
        });
        const page = await context.newPage();
        const errors: string[] = [];
        page.on("pageerror", (error) => {
          errors.push(error.message);
        });

        await openVariant(page, baseUrl, variant.param, theme);
        await proveShortIsStatic(page);
        shots.push(
          await captureLocator(
            page.getByRole("note").first(),
            `variant-${variant.param}-${variant.key}-${theme}-short.png`
          )
        );

        const trigger = page.getByRole("button", { name: /pnpm build/u });
        await proveKeyboard(page, trigger);
        // The proof leaves the trigger focused. The resting page does not need
        // the focus ring in its screenshot.
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        });

        shots.push(
          await capture(
            page,
            `variant-${variant.param}-${variant.key}-${theme}-page.png`
          )
        );

        await trigger.click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await expect(
          page.getByRole("heading", { name: NOTICE_DIALOG_TITLE })
        ).toBeVisible();
        // Wait for the entrance, then keep the dialog in its resting state.
        await page.waitForTimeout(300);
        shots.push(
          await capture(
            page,
            `variant-${variant.param}-${variant.key}-${theme}-dialog.png`
          )
        );

        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toBeHidden();
        await expect(trigger).toBeFocused();

        if (errors.length > 0) {
          throw new Error(`${variant.key} ${theme}: ${errors.join("; ")}`);
        }

        await context.close();
      }
    }

    // With reduced motion, a pointer open must not animate either the popup or
    // the backdrop. Check the demo dialog and the production one.
    for (const param of ["1", "3"] as const) {
      const reducedContext = await browser.newContext({
        reducedMotion: "reduce",
        viewport: { height: 900, width: 1280 },
      });
      const reducedPage = await reducedContext.newPage();
      await openVariant(reducedPage, baseUrl, param, "light");
      await reducedPage.getByRole("button", { name: /pnpm build/u }).click();
      await expect(reducedPage.getByRole("dialog")).toBeVisible();
      const contentAnimation = await reducedPage
        .locator('[data-slot="dialog-content"]')
        .evaluate((element) => getComputedStyle(element).animationName);
      const overlayAnimation = await reducedPage
        .locator('[data-slot="dialog-overlay"]')
        .evaluate((element) => getComputedStyle(element).animationName);
      await reducedContext.close();

      if (contentAnimation !== "none" || overlayAnimation !== "none") {
        throw new Error(
          `Variant ${param} still animates with reduced motion: content ${contentAnimation}, overlay ${overlayAnimation}`
        );
      }
    }

    console.log(`Saved ${String(shots.length)} screenshots in ${OUT_DIR}`);
    for (const path of shots) {
      console.log(path);
    }
  } finally {
    await browser.close();
    await stopChild(child);
  }
};

await main();
