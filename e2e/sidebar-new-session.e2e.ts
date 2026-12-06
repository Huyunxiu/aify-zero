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
    await expect(row.locator("kbd")).toHaveText(KEYCAP);
    await expect(row).toHaveAttribute("aria-keyshortcuts", ARIA_SHORTCUT);

    // The row is the selected item on the new-session screen.
    await expect(row).toHaveAttribute("data-active", "");

    const before = page.url();
    await page.keyboard.press(PRESS);
    await page.waitForURL(/\/sessions\/[^/?]+/u);
    expect(page.url()).not.toBe(before);

    // A saved session is not the new-session screen.
    await expect(row).not.toHaveAttribute("data-active", "");
  } finally {
    await stack?.stop();
  }
});
