import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { startStack } from "./harness";

/** Report one platform to the page before its scripts run. */
async function usePlatform(page: Page, platform: string): Promise<void> {
  await page.addInitScript((value) => {
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      get: () => value,
    });
  }, platform);
}

test("Sidebar new session: an Apple browser gives the key to the page", async ({
  page,
}) => {
  let stack: Awaited<ReturnType<typeof startStack>> | undefined;

  try {
    await usePlatform(page, "MacIntel");
    stack = await startStack({ scenario: "edit-then-answer" });
    await page.goto(stack.loginUrl);

    const row = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });
    const kbd = row.locator("kbd");

    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-active", "");
    await expect(kbd).toHaveText("⌘N");
    await expect(row).toHaveAttribute("aria-keyshortcuts", "Meta+N");

    // The row rests without a fill and without the keycap.
    await page.mouse.move(600, 400);
    await page.waitForTimeout(250);
    const resting = await row.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    expect(resting).toBe("rgba(0, 0, 0, 0)");
    await expect(kbd).toHaveCSS("opacity", "0");

    // A fine pointer gives the row and its keycap the hover paint.
    await row.hover();
    await page.waitForTimeout(250);
    const hovered = await row.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    expect(hovered).not.toBe(resting);
    await expect(kbd).toHaveCSS("opacity", "1");

    const before = page.url();
    await page.keyboard.press("Meta+n");
    await page.waitForURL(/\/sessions\/[^/?]+/u);
    expect(page.url()).not.toBe(before);
    await expect(row).not.toHaveAttribute("data-active");
  } finally {
    await stack?.stop();
  }
});

test("Sidebar new session: a non-Apple browser keeps the key and shows no keycap", async ({
  page,
}) => {
  let stack: Awaited<ReturnType<typeof startStack>> | undefined;

  try {
    await usePlatform(page, "Linux x86_64");
    stack = await startStack({ scenario: "edit-then-answer" });
    await page.goto(stack.loginUrl);

    const row = page.getByRole("button", {
      name: "New Session",
      exact: true,
    });

    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-active", "");
    await expect(row.locator("kbd")).toHaveCount(0);
    await expect(row).not.toHaveAttribute("aria-keyshortcuts");

    // The browser keeps Control+N, so the page adds no listener.
    const before = page.url();
    await page.keyboard.press("Control+n");
    await page.waitForTimeout(300);
    expect(page.url()).toBe(before);

    // The action itself still starts a session.
    await row.click();
    await page.waitForURL(/\/sessions\/[^/?]+/u);
    expect(page.url()).not.toBe(before);
    await expect(row).not.toHaveAttribute("data-active");
  } finally {
    await stack?.stop();
  }
});
