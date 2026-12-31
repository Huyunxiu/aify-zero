/**
 * The desktop shell gives Alt+Cmd+N and Alt+Cmd+, to the page.
 *
 * The desktop shell loads the same renderer as the browser, so this case gives
 * the page the desktop bridge before its scripts run. The shell keeps these
 * combinations: the reader can clear them, record them again, and use them
 * after a reload.
 *
 * The real Electron window is the authority. This case holds the shared
 * renderer to the same rule.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

const MOD = "Meta";
const MOD_ALT_N = "⌥⌘N";
const MOD_ALT_COMMA = "⌥⌘,";

/** Report a macOS desktop shell before the page scripts run. */
async function useDesktopShell(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      get: () => "MacIntel",
    });
    Object.defineProperty(window, "aifyDesktop", {
      configurable: true,
      value: {
        getServerStatus: () => ({ state: "ready" }),
        offServerStatus: () => false,
        onServerStatus: () => 1,
        platform: "darwin",
        setLanguage: () => false,
      },
    });
  });
}

test("The desktop shell records and keeps Alt+Cmd+N and Alt+Cmd+,", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    await useDesktopShell(page);
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    const settings = page.locator('[data-slot="dialog-content"]');
    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();

    const row = (action: string) =>
      settings.locator('[data-slot="item"]').filter({ hasText: action });
    const recorder = (action: string) =>
      row(action).getByRole("button", { name: "Record Shortcut" });

    // Clear both, so the recorded keys are the only source of each binding.
    await row("New Session")
      .getByRole("button", { name: "Clear Shortcut", exact: true })
      .click();
    await row("Open Settings")
      .getByRole("button", { name: "Clear Shortcut", exact: true })
      .click();
    await expect(row("New Session").getByText("Not set")).toBeVisible();
    await expect(row("Open Settings").getByText("Not set")).toBeVisible();

    await recorder("New Session").click();
    await page.keyboard.press(`${MOD}+Alt+n`);
    await expect(recorder("New Session")).toHaveText(MOD_ALT_N);

    await recorder("Open Settings").click();
    await page.keyboard.press(`${MOD}+Alt+,`);
    await expect(recorder("Open Settings")).toHaveText(MOD_ALT_COMMA);

    // Both survive a reload.
    await page.reload();
    await expect(recorder("New Session")).toHaveText(MOD_ALT_N);
    await expect(recorder("Open Settings")).toHaveText(MOD_ALT_COMMA);

    // Both act from the app. Loading the root returns to the session list; a
    // reload that starts at a Settings section has a section behind it.
    await page.goto(new URL("/", page.url()).href);
    await expect(page).toHaveURL(/\/sessions$/u);

    await page.keyboard.press(`${MOD}+Alt+n`);
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    await page.keyboard.press(`${MOD}+Alt+,`);
    await expect(page).toHaveURL(/\/settings/u);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});
