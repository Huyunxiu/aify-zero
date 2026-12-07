/**
 * Closing Settings returns focus to the element that opened it.
 *
 * Settings is a route, not a dialog with a trigger. It must not send focus to
 * an element that it remembered from an earlier dialog. The session behind it
 * is the wrong target when the reader did not open Settings from there.
 *
 * The desktop shell loads this same renderer, so this case covers both.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

/** The Composer takes its accessible name from its own placeholder. */
const COMPOSER_NAME = "What would you like to know?";

/** `mod` is Command on macOS and Control on the other platforms. */
const MOD = process.platform === "darwin" ? "Meta" : "Control";

/** Take the caret out of the session, as a click on the page background does. */
async function blurActiveElement(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
}

test("Closing Settings keeps focus out of the session", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });

    // A session with a Composer. The row asks for the caret.
    await page
      .getByRole("button", { name: "New Session", exact: true })
      .click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    await expect(composer).toBeFocused();

    // A browser on macOS keeps Mod+comma for its own settings, so the Shortcut
    // does not act there. A programmatic click opens Settings and keeps the
    // current focus, which is the state that this case examines.
    const openSettings = async (): Promise<void> => {
      if (process.platform === "darwin") {
        await page
          .getByRole("button", { name: "Settings" })
          .evaluate((element) => {
            (element as HTMLElement).click();
          });
      } else {
        await page.keyboard.press(`${MOD}+,`);
      }
      await expect(page).toHaveURL(/\/settings/u);
    };
    const closeSettings = async (): Promise<void> => {
      await page.keyboard.press("Escape");
      await expect(page).not.toHaveURL(/\/settings/u);
    };

    // 1. The reader leaves the Composer. Settings closes to the same place.
    await blurActiveElement(page);
    await openSettings();
    await closeSettings();
    await expect(page.locator("body")).toBeFocused();

    // 2. The reader opens Settings from the Composer. The Composer gets the
    //    caret back.
    await composer.click();
    await expect(composer).toBeFocused();
    await openSettings();
    await closeSettings();
    await expect(composer).toBeFocused();

    // 3. The reader leaves the Composer again. The previous visit must not
    //    send focus back into the session.
    await blurActiveElement(page);
    await openSettings();
    await closeSettings();
    await expect(page.locator("body")).toBeFocused();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});
