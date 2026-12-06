import { expect, test } from "@playwright/test";

import { startStack } from "./harness";

const apple = process.platform === "darwin";
const KEYCAP = apple ? "⌘N" : "Ctrl+N";
const ARIA_SHORTCUT = apple ? "Meta+N" : "Control+N";
const PRESS = apple ? "Meta+n" : "Control+n";

test("Sidebar new session: the row and its shortcut start one session", async ({
  page,
}) => {
  let stack: Awaited<ReturnType<typeof startStack>> | undefined;

  try {
    stack = await startStack({ scenario: "edit-then-answer" });
    await page.goto(stack.loginUrl);

    const row = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });

    await expect(row).toBeVisible();
    const kbd = row.locator("kbd");
    await expect(kbd).toHaveText(KEYCAP);
    await expect(row).toHaveAttribute("aria-keyshortcuts", ARIA_SHORTCUT);

    // The row is an action, not a location; it rests without a fill, and
    // the keycap appears only while the row has a fine pointer.
    await page.mouse.move(600, 400);
    await page.waitForTimeout(250);
    const resting = await row.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    expect(resting).toBe("rgba(0, 0, 0, 0)");
    await expect(kbd).toHaveCSS("opacity", "0");

    // A fine pointer gives the row a wash, and only while it hovers.
    await row.hover();
    await page.waitForTimeout(250);
    const hovered = await row.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    expect(hovered).not.toBe(resting);
    await expect(kbd).toHaveCSS("opacity", "1");

    const before = page.url();
    await page.keyboard.press(PRESS);
    await page.waitForURL(/\/sessions\/[^/?]+/u);
    expect(page.url()).not.toBe(before);
  } finally {
    await stack?.stop();
  }
});
