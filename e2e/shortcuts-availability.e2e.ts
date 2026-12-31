/**
 * A web browser keeps some combinations for itself.
 *
 * The defaults press Mod and Alt together, which a browser does not keep. The
 * page receives them and acts. A binding that the reader saved still follows
 * the browser-owned rule: `Mod+T` and `Mod+N` open a browser window or tab
 * before the page reads the key, so the interface does not show them and does
 * not listen for them. The desktop shell gives every binding to the page.
 *
 * An automation keystroke cannot open the browser's own window, so the cases
 * prove the app's side only.
 */
import { expect, test } from "@playwright/test";

import { postRpc, startStack } from "./harness";
import type { Stack } from "./harness";

/** `mod` is Command on macOS and Control on the other platforms. */
const MOD = process.platform === "darwin" ? "Meta" : "Control";

/** The text that the interface prints for the new defaults. */
const MOD_ALT_N = process.platform === "darwin" ? "⌥⌘N" : "Ctrl+Alt+N";
const MOD_ALT_COMMA = process.platform === "darwin" ? "⌥⌘," : "Ctrl+Alt+,";

/** The text that the interface prints for Alt+K on this platform. */
const ALT_K = process.platform === "darwin" ? "⌥K" : "Alt+K";

test("A browser gives the new defaults to the page", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    const newSessionButton = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });
    await newSessionButton.hover();
    await expect(newSessionButton.locator("kbd")).toHaveText(MOD_ALT_N);

    // The page receives the default and starts a Session.
    await page.keyboard.press(`${MOD}+Alt+n`);
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    const composer = page.getByRole("textbox", {
      name: "What would you like to know?",
    });
    await expect(composer).toBeFocused();

    // The Settings default also acts, and Settings shows both defaults.
    const settingsButton = page.getByRole("button", { name: "Settings" });
    await expect(settingsButton).not.toHaveAttribute("data-active", "");
    await settingsButton.hover();
    await expect(settingsButton.getByText(MOD_ALT_COMMA)).toBeVisible();

    await page.keyboard.press(`${MOD}+Alt+,`);
    await expect(page).toHaveURL(/\/settings\/general$/u);
    await expect(settingsButton).toHaveAttribute("data-active", "");

    const settings = page.locator('[data-slot="dialog-content"]');
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    await expect(page).toHaveURL(/\/settings\/shortcuts$/u);

    const recorders = settings.getByRole("button", {
      name: "Record Shortcut",
    });
    await expect(recorders.nth(0)).toHaveText(MOD_ALT_N);
    await expect(recorders.nth(1)).toHaveText(MOD_ALT_COMMA);

    // The defaults come from code, so a reload keeps them.
    await page.reload();
    await expect(recorders.nth(0)).toHaveText(MOD_ALT_N);
    await expect(recorders.nth(1)).toHaveText(MOD_ALT_COMMA);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});

test("A browser hides a saved binding that it keeps", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();

    // A browser keeps Mod+T for a new tab and gives Alt+K to the page.
    const saved = await postRpc(
      { apiUrl: stack.apiUrl, token: stack.token },
      "setting/update",
      {
        shortcuts: {
          "new-session": { key: "KeyT", modifiers: ["mod"] },
          "open-settings": { key: "KeyK", modifiers: ["alt"] },
        },
      }
    );
    expect(saved.status).toBe(200);

    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    // The browser-owned saved binding shows no keys and adds no listener.
    const newSessionButton = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });
    await newSessionButton.hover();
    await expect(newSessionButton.locator("kbd")).toHaveCount(0);

    const before = page.url();
    await page.keyboard.press(`${MOD}+t`);
    await page.waitForTimeout(300);
    expect(page.url()).toBe(before);

    // The saved binding that the browser gives to the page still acts.
    const settingsButton = page.getByRole("button", { name: "Settings" });
    await settingsButton.hover();
    await expect(settingsButton.getByText(ALT_K)).toBeVisible();

    await page.keyboard.press("Alt+k");
    await expect(page).toHaveURL(/\/settings\/general$/u);

    const settings = page.locator('[data-slot="dialog-content"]');
    await settings.getByRole("button", { name: "Shortcuts" }).click();
    const recorders = settings.getByRole("button", {
      name: "Record Shortcut",
    });
    await expect(recorders.nth(0)).toHaveText("Not set");
    await expect(recorders.nth(1)).toHaveText(ALT_K);

    // The stored value does not change; the browser still hides it.
    await page.reload();
    await expect(recorders.nth(0)).toHaveText("Not set");
    await expect(recorders.nth(1)).toHaveText(ALT_K);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});
