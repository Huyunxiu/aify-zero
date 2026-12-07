/**
 * Shortcuts act from the keyboard, and the Shortcuts Settings Section changes
 * what acts.
 *
 * The runner is Linux, so the primary modifier is Control: the default
 * `Mod+N` and `Mod+,` are `Ctrl N` and `Ctrl ,` here. The macOS side of the
 * matrix is covered by the shared unit tests, because one runner cannot press
 * Command and Control at once.
 */
import { expect, test } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

/** The Composer takes its accessible name from its own placeholder. */
const COMPOSER_NAME = "What would you like to know?";

test("Shortcuts act, pause, and can be recorded", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "slow-answer" });
    await page.goto(stack.loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const settingsSection = /\/settings\/general$/u;

    // The badge names the keys that act on this platform.
    const newSessionButton = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });
    await newSessionButton.hover();
    await expect(newSessionButton.getByText("Ctrl N")).toBeVisible();

    // New Session: the address changes and the Composer takes the caret.
    await page.keyboard.press("Control+n");
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await expect(composer).toBeFocused();

    // A modal dialog pauses the Shortcuts. The address must not move at all.
    await page.getByRole("button", { name: "New project" }).click();
    const beforeModal = page.url();
    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(beforeModal);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Create project" })
    ).toHaveCount(0);
    await expect(page).toHaveURL(beforeModal);

    // A Shortcut still acts while the reader types in the Composer.
    await composer.click();
    await page.keyboard.type("a draft");
    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(settingsSection);

    const settings = page.locator('[data-slot="dialog-content"]');
    await expect(
      settings.getByRole("button", { name: "Back to app" })
    ).toBeVisible();

    // A second press leaves Settings open.
    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(settingsSection);

    // The Shortcuts section sits after Appearance.
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);

    // Record a new binding for New Session.
    const recorders = settings.getByRole("button", {
      name: "Record Shortcut",
    });
    await recorders.first().click();
    await expect(
      settings.getByRole("button", { name: "Press keys…" })
    ).toBeVisible();
    await page.keyboard.press("Alt+k");
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();

    // A reserved combination is refused, and recording continues.
    await recorders.first().click();
    await page.keyboard.press("Control+c");
    await expect(
      settings.getByText("This key combination is reserved.")
    ).toBeVisible();

    // Escape cancels the recording, and Settings stays open.
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();

    // A binding already in use is refused, and the message names the owner.
    await recorders.nth(1).click();
    await page.keyboard.press("Alt+k");
    await expect(
      settings.getByText("This key combination is used by New Session.")
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // The custom binding survives a reload, because it lives in user settings.
    await page.reload();
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();

    // The new binding acts, and it closes Settings.
    await page.keyboard.press("Alt+k");
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    await expect(composer).toBeFocused();

    // The sidebar hint follows the saved binding.
    await newSessionButton.hover();
    await expect(newSessionButton.getByText("Alt K")).toBeVisible();

    // Settings opens again from the sidebar, and the old binding is gone.
    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await page.keyboard.press("Control+n");
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);

    // Clearing a Shortcut removes it from the sidebar.
    await recorders.nth(1).click();
    await page.keyboard.press("Backspace");
    await expect(settings.getByText("Not set", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    const settingsButton = page.getByRole("button", { name: "Settings" });
    await settingsButton.hover();
    await expect(settingsButton.getByText("Ctrl ,")).toHaveCount(0);

    // The cleared Shortcut does nothing.
    const afterClear = page.url();
    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(afterClear);

    // Reset all puts the defaults back.
    await settingsButton.click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await settings.getByRole("button", { name: "Reset all" }).click();
    await expect(settings.getByText("Ctrl N", { exact: true })).toBeVisible();
    await expect(settings.getByText("Ctrl ,", { exact: true })).toBeVisible();

    // One Shortcut goes back to its default on its own.
    await recorders.first().click();
    await page.keyboard.press("Alt+k");
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(settings.getByText("Ctrl N", { exact: true })).toBeVisible();
    await expect(
      settings.getByRole("button", { name: "Reset all" })
    ).toHaveCount(0);

    // The default New Session binding acts again.
    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    const before = page.url();
    await page.keyboard.press("Control+n");
    await expect(page).not.toHaveURL(before);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});
