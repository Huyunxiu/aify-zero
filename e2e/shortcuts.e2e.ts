/**
 * Shortcuts act from the keyboard, and the Shortcuts Settings Section changes
 * what acts.
 *
 * The runner is Linux, so `Mod` is Control: the defaults are `Ctrl+Alt+N` and
 * `Ctrl+Alt+,`. The macOS side is covered by the shared unit tests.
 */
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

/** The Composer takes its accessible name from its own placeholder. */
const COMPOSER_NAME = "What would you like to know?";

/** Open the Shortcuts Settings Section from wherever the app is. */
async function openShortcuts(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.locator('[data-slot="dialog-content"]');
  await settings.getByRole("button", { name: "Shortcuts" }).click();
  return settings;
}

test("Shortcuts start a Session, open Settings, and follow the recorded binding", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "slow-answer" });
    await page.goto(stack.loginUrl);
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const settingsGeneral = /\/settings\/general$/u;

    const newSessionButton = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });
    const settings = page.locator('[data-slot="dialog-content"]');

    // The default presses Mod and Alt, so the browser does not keep it.
    await newSessionButton.hover();
    await expect(newSessionButton.locator("kbd")).toHaveText("Ctrl+Alt+N");

    await page.keyboard.press("Control+Alt+n");
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await expect(composer).toBeFocused();

    await openSidebarSection(page, "Projects");
    await page.getByRole("button", { name: "New project" }).click();
    const beforeModal = page.url();
    await page.keyboard.press("Control+Alt+,");
    await expect(page).toHaveURL(beforeModal);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Create project" })
    ).toHaveCount(0);
    await expect(page).toHaveURL(beforeModal);

    await composer.click();
    await page.keyboard.type("a draft");
    await page.keyboard.press("Control+Alt+,");
    await expect(page).toHaveURL(settingsGeneral);

    await expect(
      settings.getByRole("button", { name: "Back to app" })
    ).toBeVisible();

    await page.keyboard.press("Control+Alt+,");
    await expect(page).toHaveURL(settingsGeneral);

    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);

    const recorders = settings.getByRole("button", {
      name: "Record Shortcut",
    });
    await recorders.first().click();
    await expect(
      settings.getByRole("button", { name: "Press keys…" })
    ).toBeVisible();
    await page.keyboard.press("Alt+k");
    await expect(settings.getByText("Alt+K", { exact: true })).toBeVisible();

    await recorders.first().click();
    await page.keyboard.press("Control+c");
    await expect(
      settings.getByText("This key combination is reserved.")
    ).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);
    await expect(settings.getByText("Alt+K", { exact: true })).toBeVisible();

    await recorders.nth(1).click();
    await page.keyboard.press("Alt+k");
    await expect(
      settings.getByText("This key combination is used by New Session.")
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.reload();
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);
    await expect(settings.getByText("Alt+K", { exact: true })).toBeVisible();

    await page.keyboard.press("Alt+k");
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    await expect(composer).toBeFocused();

    await newSessionButton.hover();
    await expect(newSessionButton.getByText("Alt+K")).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await page.keyboard.press("Control+Alt+n");
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);

    await recorders.nth(1).click();
    await page.keyboard.press("Backspace");
    await expect(settings.getByText("Not set", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    const settingsButton = page.getByRole("button", { name: "Settings" });
    await settingsButton.hover();
    await expect(page.getByRole("tooltip").getByText("Ctrl+Alt+,")).toHaveCount(
      0
    );

    const afterClear = page.url();
    await page.keyboard.press("Control+Alt+,");
    await expect(page).toHaveURL(afterClear);

    await settingsButton.click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await settings.getByRole("button", { name: "Reset all" }).click();
    await expect(
      settings.getByText("Ctrl+Alt+N", { exact: true })
    ).toBeVisible();
    await expect(
      settings.getByText("Ctrl+Alt+,", { exact: true })
    ).toBeVisible();

    await recorders.first().click();
    await page.keyboard.press("Alt+k");
    await expect(settings.getByText("Alt+K", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(
      settings.getByText("Ctrl+Alt+N", { exact: true })
    ).toBeVisible();
    await expect(
      settings.getByRole("button", { name: "Reset all" })
    ).toHaveCount(0);

    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    const before = page.url();
    await page.keyboard.press("Control+Alt+n");
    await expect(page).not.toHaveURL(before);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});

test("A cleared Shortcut frees its keys, a reset that would take them is refused, and Reset all clears the refusal", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const settings = await openShortcuts(page);
    /** One Shortcut row, named by its action. */
    const row = (action: string) =>
      settings.locator('[data-slot="item"]').filter({ hasText: action });

    await row("Open Settings")
      .getByRole("button", { name: "Clear Shortcut", exact: true })
      .click();
    await expect(
      row("Open Settings").getByText("Not set", { exact: true })
    ).toBeVisible();

    await settings
      .getByRole("button", { name: "Record Shortcut" })
      .first()
      .click();
    await page.keyboard.press("Control+Alt+,");
    await expect(
      settings.getByText("Ctrl+Alt+,", { exact: true })
    ).toBeVisible();

    await page.reload();
    await expect(
      settings.getByText("Ctrl+Alt+,", { exact: true })
    ).toBeVisible();

    // The reload landed on the settings route, and a modal pauses every Shortcut
    // (`useGlobalShortcuts`), so open the app itself before pressing the key. A
    // settings page that was reloaded also steps back one section rather than out
    // (its close counts from the entry it saw when it mounted), so this is not a
    // click away.
    await page.goto(new URL("/", page.url()).toString());
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    await page.keyboard.press("Control+Alt+,");
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    await openShortcuts(page);
    await row("Open Settings")
      .getByRole("button", { name: "Reset", exact: true })
      .click();
    await expect(
      settings.getByText("Reset would take the keys of New Session.", {
        exact: true,
      })
    ).toBeVisible();
    await expect(
      row("Open Settings").getByText("Not set", { exact: true })
    ).toBeVisible();

    await settings.getByRole("button", { name: "Reset all" }).click();
    await expect(
      settings.getByText("Ctrl+Alt+N", { exact: true })
    ).toBeVisible();
    await expect(
      settings.getByText("Ctrl+Alt+,", { exact: true })
    ).toBeVisible();
    await expect(
      settings.getByText("Reset would take the keys of New Session.", {
        exact: true,
      })
    ).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});
