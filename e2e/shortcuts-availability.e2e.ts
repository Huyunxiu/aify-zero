/**
 * A web browser keeps some combinations for itself.
 *
 * `Mod+N` opens a new browser window before a page can read the key, so the
 * page cannot cancel it. The interface must not offer that combination for New
 * Session: no keycap, no listener, and the Shortcuts Settings Section shows it
 * as not set. The reader can record a combination that the browser does give to
 * the page.
 *
 * An automation keystroke cannot open the browser's own window, so this case
 * proves the app's side only: it does not claim the key and it does not act on
 * it.
 */
import { expect, test } from "@playwright/test";

import { postRpc, startStack } from "./harness";
import type { Stack } from "./harness";

/** `mod` is Command on macOS and Control on the other platforms. */
const MOD = process.platform === "darwin" ? "Meta" : "Control";

/** The text that the interface prints for Alt+K on this platform. */
const ALT_K = process.platform === "darwin" ? "⌥ K" : "Alt K";

/** The text that the interface prints for Mod+T on this platform. */
const MOD_T = process.platform === "darwin" ? "⌘ T" : "Ctrl T";

test("A browser does not offer the New Session default", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const row = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });
    await row.hover();
    await expect(row.locator("kbd")).toHaveCount(0);

    // The page adds no listener, so the key changes nothing.
    const before = page.url();
    await page.keyboard.press(`${MOD}+n`);
    await page.waitForTimeout(300);
    expect(page.url()).toBe(before);

    // The row itself still starts a session.
    await row.click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    // The Shortcuts Settings Section says that the Shortcut has no keys here.
    const settings = page.locator('[data-slot="dialog-content"]');
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings\/general$/u);
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);

    const recorders = settings.getByRole("button", {
      name: "Record Shortcut",
    });
    await expect(recorders.first()).toHaveText("Not set");

    // A combination that the browser does give to the page works.
    await recorders.first().click();
    await page.keyboard.press("Alt+k");
    await expect(settings.getByText(ALT_K, { exact: true })).toBeVisible();

    await settings.getByRole("button", { name: "Back to app" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    await row.hover();
    await expect(row.getByText(ALT_K)).toBeVisible();

    const beforeAlt = page.url();
    await page.keyboard.press("Alt+k");
    await expect(page).not.toHaveURL(beforeAlt);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});

test("A saved binding stays when the browser keeps its keys", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();

    // The reader saved this binding on a device that can use it. The same user
    // settings reach this browser, and the binding must stay visible here.
    const saved = await postRpc(
      { apiUrl: stack.apiUrl, token: stack.token },
      "setting/update",
      {
        shortcuts: { "new-session": { key: "KeyT", modifiers: ["mod"] } },
      }
    );
    expect(saved.status).toBe(200);

    await page.goto(stack.loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const row = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });
    await row.hover();
    await expect(row.locator("kbd")).toHaveText(MOD_T);

    // The app registers the saved binding, so it acts where the environment
    // lets the page read the key.
    await page.keyboard.press(`${MOD}+t`);
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    // The stored binding survives a reload.
    await page.reload();
    await expect(row).toBeVisible();
    await row.hover();
    await expect(row.locator("kbd")).toHaveText(MOD_T);

    const settings = page.locator('[data-slot="dialog-content"]');
    await page.getByRole("button", { name: "Settings" }).click();
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await expect(
      settings.getByRole("button", { name: "Record Shortcut" }).first()
    ).toHaveText(MOD_T);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});
