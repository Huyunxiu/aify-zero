/**
 * Shortcuts act from the keyboard, and the Shortcuts Settings Section changes
 * what acts.
 *
 * The runner is Linux, so `Mod` is Control: the defaults are `Ctrl N` and
 * `Ctrl ,`. The macOS side is covered by the shared unit tests.
 */
import { expect, test } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

/** The Composer takes its accessible name from its own placeholder. */
const COMPOSER_NAME = "What would you like to know?";

test("Shortcuts start a Session, open Settings, and follow the recorded binding", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "slow-answer" });
    await page.goto(stack.loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const settingsGeneral = /\/settings\/general$/u;

    const newSessionButton = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });
    const settings = page.locator('[data-slot="dialog-content"]');

    // A browser keeps Ctrl N for a new window, so the default offers no keys.
    await newSessionButton.hover();
    await expect(newSessionButton.locator("kbd")).toHaveCount(0);

    // A combination that the browser gives to the page acts.
    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(settingsGeneral);
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);
    await settings
      .getByRole("button", { name: "Record Shortcut" })
      .first()
      .click();
    await page.keyboard.press("Alt+k");
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/sessions$/u);

    await newSessionButton.hover();
    await expect(newSessionButton.getByText("Alt K")).toBeVisible();

    await page.keyboard.press("Alt+k");
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await expect(composer).toBeFocused();

    await page.getByRole("button", { name: "New project" }).click();
    const beforeModal = page.url();
    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(beforeModal);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Create project" })
    ).toHaveCount(0);
    await expect(page).toHaveURL(beforeModal);

    await composer.click();
    await page.keyboard.type("a draft");
    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(settingsGeneral);

    await expect(
      settings.getByRole("button", { name: "Back to app" })
    ).toBeVisible();

    await page.keyboard.press("Control+,");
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
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();

    await recorders.first().click();
    await page.keyboard.press("Control+c");
    await expect(
      settings.getByText("This key combination is reserved.")
    ).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();

    await recorders.nth(1).click();
    await page.keyboard.press("Alt+k");
    await expect(
      settings.getByText("This key combination is used by New Session.")
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.reload();
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();

    await page.keyboard.press("Alt+k");
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    await expect(composer).toBeFocused();

    await newSessionButton.hover();
    await expect(newSessionButton.getByText("Alt K")).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await page.keyboard.press("Control+n");
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);

    await recorders.nth(1).click();
    await page.keyboard.press("Backspace");
    await expect(settings.getByText("Not set", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    const settingsButton = page.getByRole("button", { name: "Settings" });
    await settingsButton.hover();
    await expect(settingsButton.getByText("Ctrl ,")).toHaveCount(0);

    const afterClear = page.url();
    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(afterClear);

    await settingsButton.click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await settings.getByRole("button", { name: "Reset all" }).click();
    // A browser keeps Ctrl N, so the default has no keys here.
    await expect(settings.getByText("Not set", { exact: true })).toBeVisible();
    await expect(settings.getByText("Ctrl ,", { exact: true })).toBeVisible();

    await recorders.first().click();
    await page.keyboard.press("Alt+k");
    await expect(settings.getByText("Alt K", { exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(settings.getByText("Not set", { exact: true })).toBeVisible();
    await expect(
      settings.getByRole("button", { name: "Reset all" })
    ).toHaveCount(0);

    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    const before = page.url();
    await page.keyboard.press("Control+n");
    await expect(page).toHaveURL(before);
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
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const settings = page.locator('[data-slot="dialog-content"]');
    /** One Shortcut row, named by its action. */
    const row = (action: string) =>
      settings.locator('[data-slot="item"]').filter({ hasText: action });
    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();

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
    await page.keyboard.press("Control+,");
    await expect(settings.getByText("Ctrl ,", { exact: true })).toBeVisible();

    await page.reload();
    await expect(settings.getByText("Ctrl ,", { exact: true })).toBeVisible();

    await page.keyboard.press("Control+,");
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await row("Open Settings")
      .getByRole("button", { name: "Reset", exact: true })
      .click();
    await expect(
      settings.getByText("This key combination is used by New Session.", {
        exact: true,
      })
    ).toBeVisible();
    await expect(
      row("Open Settings").getByText("Not set", { exact: true })
    ).toBeVisible();

    await settings.getByRole("button", { name: "Reset all" }).click();
    // A browser keeps Ctrl N, so the default has no keys here.
    await expect(settings.getByText("Not set", { exact: true })).toBeVisible();
    await expect(settings.getByText("Ctrl ,", { exact: true })).toBeVisible();
    await expect(
      settings.getByText("This key combination is used by New Session.", {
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
