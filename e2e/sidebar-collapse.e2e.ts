/**
 * The desktop sidebar header has a collapse button at its right edge.
 *
 * The page gets the desktop bridge before its scripts run, so the shared
 * renderer draws the drag title bar over the sidebar. The button sits inside
 * that drag region and must stay clickable.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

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

test("the sidebar rail reopens a collapsed sidebar", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    await useDesktopShell(page);
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    const sidebar = page.locator('[data-slot="sidebar"][data-state]').first();
    const trigger = sidebar.locator('[data-sidebar="trigger"]');

    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await expect(trigger).toHaveAccessibleName("Toggle Sidebar");
    await expect(trigger).toBeVisible();
    await expect(
      page.locator('[data-sidebar="trigger"]:not([inert])')
    ).toHaveCount(1);
    const mainTitleBar = page
      .locator('[data-slot="sidebar-inset"] [data-slot="title-bar"]')
      .first();
    const mainTrigger = mainTitleBar.locator('[data-sidebar="trigger"]');
    const mainTriggerSlot = mainTitleBar.locator(
      '[data-slot="sidebar-trigger-slot"]'
    );
    await expect(mainTitleBar).toHaveCSS("padding-left", "16px");
    await expect(mainTriggerSlot).toHaveCSS("width", "0px");
    const sidebarGap = sidebar.locator('[data-slot="sidebar-gap"]');
    await expect(sidebarGap).toHaveCSS("transition-duration", "0.25s");
    await expect(sidebarGap).toHaveCSS(
      "transition-timing-function",
      "cubic-bezier(0.23, 1, 0.32, 1)"
    );

    // The button is at the right edge of the sidebar's top drag area.
    const container = sidebar.locator('[data-slot="sidebar-container"]');
    const containerBox = await container.boundingBox();
    const triggerBox = await trigger.boundingBox();
    if (!containerBox || !triggerBox) {
      throw new Error("the sidebar and its trigger must have a box");
    }
    expect(triggerBox.x + triggerBox.width).toBeGreaterThanOrEqual(
      containerBox.x + containerBox.width - 16
    );
    expect(triggerBox.y).toBeLessThan(containerBox.y + 56);
    const mainTitleBarBox = await mainTitleBar.boundingBox();
    if (!mainTitleBarBox) {
      throw new Error("the main title bar must have a box");
    }
    expect(Math.round(triggerBox.y + triggerBox.height / 2)).toBe(
      Math.round(mainTitleBarBox.y + mainTitleBarBox.height / 2)
    );
    const appRegion = await trigger.evaluate((node) =>
      getComputedStyle(node).getPropertyValue("-webkit-app-region")
    );
    expect(appRegion).toBe("no-drag");
    const parentAppRegion = await trigger.evaluate((node) => {
      const parent = node.parentElement;
      return parent === null
        ? ""
        : getComputedStyle(parent).getPropertyValue("-webkit-app-region");
    });
    expect(parentAppRegion).toBe("drag");

    await trigger.click();

    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect(sidebar).toHaveAttribute("data-collapsible", "offcanvas");
    await expect(mainTitleBar).toHaveCSS("padding-left", "80px");
    await expect(sidebarGap).toHaveCSS("transition-duration", "0.2s");
    await expect
      .poll(async () => {
        const box = await sidebarGap.boundingBox();
        return box?.width ?? -1;
      })
      .toBe(0);
    await expect(mainTriggerSlot).toHaveCSS("width", "28px");

    // The open control moves before the avatar when the sidebar is gone.
    await expect(mainTrigger).toBeVisible();
    await expect(
      page.locator('[data-sidebar="trigger"]:not([inert])')
    ).toHaveCount(1);
    await expect(mainTrigger).toHaveAccessibleName("Toggle Sidebar");
    const mainTriggerBox = await mainTrigger.boundingBox();
    const avatarButton = mainTitleBar
      .locator('button:not([data-sidebar="trigger"])')
      .first();
    const avatarButtonBox = await avatarButton.boundingBox();
    if (!mainTriggerBox || !avatarButtonBox) {
      throw new Error("the open control and the avatar button must have a box");
    }
    expect(mainTriggerBox.x + mainTriggerBox.width).toBeLessThanOrEqual(
      avatarButtonBox.x
    );
    expect(Math.round(mainTriggerBox.y + mainTriggerBox.height / 2)).toBe(
      Math.round(avatarButtonBox.y + avatarButtonBox.height / 2)
    );
    const mainTriggerAppRegion = await mainTrigger.evaluate((node) =>
      getComputedStyle(node).getPropertyValue("-webkit-app-region")
    );
    expect(mainTriggerAppRegion).toBe("no-drag");

    await mainTrigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await expect(mainTitleBar).toHaveCSS("padding-left", "16px");
    await expect(mainTriggerSlot).toHaveCSS("width", "0px");
    await expect(trigger).toBeVisible();
    await expect
      .poll(async () => {
        const gap = sidebar.locator('[data-slot="sidebar-gap"]');
        const box = await gap.boundingBox();
        return box?.width ?? 0;
      })
      .toBeGreaterThan(0);

    await trigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");

    // The rail is another visible way back from the collapsed state.
    const rail = sidebar.locator('[data-slot="sidebar-rail"]');
    await expect(rail).toBeVisible();
    await rail.click({ position: { x: 12, y: 100 } });

    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await expect(mainTitleBar).toHaveCSS("padding-left", "16px");
    await expect
      .poll(async () => {
        const gap = sidebar.locator('[data-slot="sidebar-gap"]');
        const box = await gap.boundingBox();
        return box?.width ?? 0;
      })
      .toBeGreaterThan(0);

    await sidebar
      .locator('[data-slot="sidebar-header"]')
      .getByRole("button", { name: "Automations", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Automations", exact: true })
    ).toBeVisible();
    const automationsHeader = page
      .locator('[data-slot="sidebar-inset"] header')
      .first();
    await expect(automationsHeader).toHaveCSS("padding-left", "12px");
    const automationsTrigger = automationsHeader.locator(
      '[data-sidebar="trigger"]'
    );
    const automationsSlot = automationsHeader.locator(
      '[data-slot="sidebar-trigger-slot"]'
    );
    await expect(automationsSlot).toHaveCSS("width", "0px");

    await trigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect(automationsHeader).toHaveCSS("padding-left", "80px");
    await expect(automationsSlot).toHaveCSS("width", "28px");
    await expect(automationsTrigger).toBeVisible();

    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(sidebarGap).toHaveCSS("transition-duration", "0s");
    await expect(mainTitleBar).toHaveCSS("transition-duration", "0s");
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});

test("a sidebar toggle can reverse from partway", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    await useDesktopShell(page);
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    const sidebar = page.locator('[data-slot="sidebar"][data-state]').first();
    const gapWidth = async (): Promise<number> => {
      const box = await sidebar
        .locator('[data-slot="sidebar-gap"]')
        .boundingBox();
      return box?.width ?? -1;
    };
    const clickActiveToggle = async (): Promise<void> => {
      await page.evaluate(() => {
        const button = document.querySelector<HTMLElement>(
          '[data-sidebar="trigger"]:not([inert])'
        );
        button?.click();
      });
    };

    await expect(sidebar).toHaveAttribute("data-state", "expanded");

    // Start the collapse and reverse it in the same browser task. A round trip
    // to Playwright can outlast the short partway range of the collapse.
    const reversal = await page.evaluate(async () => {
      const element = document.querySelector<HTMLElement>(
        '[data-slot="sidebar-gap"]'
      );
      if (!element) {
        throw new Error("The sidebar gap is missing.");
      }
      const width = (): number => element.getBoundingClientRect().width;
      const button = document.querySelector<HTMLElement>(
        '[data-sidebar="trigger"]:not([inert])'
      );
      if (!button) {
        throw new Error("The sidebar trigger is missing.");
      }
      button.click();
      await new Promise<void>((resolve, reject) => {
        const started = performance.now();
        const tick = (): void => {
          const current = width();
          if (current > 60 && current < 220) {
            resolve();
            return;
          }
          if (performance.now() - started > 5000) {
            reject(
              new Error("The sidebar did not pass through a partway width.")
            );
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const before = width();
      button.click();
      const samples: number[] = [];
      await new Promise<void>((resolve) => {
        const started = performance.now();
        const tick = (): void => {
          const current = width();
          samples.push(current);
          const sidebarElement = document.querySelector<HTMLElement>(
            '[data-slot="sidebar"][data-state]'
          );
          if (
            sidebarElement?.dataset.state === "expanded" &&
            current >= 255.5
          ) {
            resolve();
            return;
          }
          if (performance.now() - started > 1000) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return { before, samples };
    });
    expect(reversal.before).toBeGreaterThan(60);
    expect(reversal.before).toBeLessThan(220);
    expect(Math.min(...reversal.samples)).toBeGreaterThan(0);
    expect(reversal.samples.some((width) => width > 0 && width < 255.5)).toBe(
      true
    );
    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await expect.poll(gapWidth).toBe(256);

    for (let index = 0; index < 5; index += 1) {
      await clickActiveToggle();
      await page.waitForTimeout(20);
    }
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect.poll(gapWidth).toBe(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});

test("the web sidebar opener stays beside the avatar", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();
    expect(await page.evaluate(() => typeof window.aifyDesktop)).toBe(
      "undefined"
    );

    const sidebar = page.locator('[data-slot="sidebar"][data-state]').first();
    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await expect(sidebar.locator('[data-slot="title-bar"]')).toHaveCount(0);

    const mainTitleBar = page
      .locator('[data-slot="sidebar-inset"] [data-slot="title-bar"]')
      .first();
    const mainTrigger = mainTitleBar.locator('[data-sidebar="trigger"]');
    const avatarButton = mainTitleBar
      .locator('button:not([data-sidebar="trigger"])')
      .first();
    const expectTriggerBeforeAvatar = async (): Promise<void> => {
      await expect(mainTrigger).toBeVisible();
      await expect(avatarButton).toBeVisible();
      const mainTriggerBox = await mainTrigger.boundingBox();
      const avatarButtonBox = await avatarButton.boundingBox();
      if (!mainTriggerBox || !avatarButtonBox) {
        throw new Error("the sidebar trigger and the avatar must have a box");
      }
      expect(mainTriggerBox.x + mainTriggerBox.width).toBeLessThanOrEqual(
        avatarButtonBox.x
      );
      expect(Math.round(mainTriggerBox.y + mainTriggerBox.height / 2)).toBe(
        Math.round(avatarButtonBox.y + avatarButtonBox.height / 2)
      );
    };

    await expect(page.locator('[data-sidebar="trigger"]')).toHaveCount(1);
    await expectTriggerBeforeAvatar();
    const gapWidth = async (): Promise<number> => {
      const box = await sidebar
        .locator('[data-slot="sidebar-gap"]')
        .boundingBox();
      return box?.width ?? -1;
    };

    await mainTrigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect(mainTitleBar).toHaveCSS("padding-left", "16px");
    await expect.poll(gapWidth).toBe(0);
    await expect(page.locator('[data-sidebar="trigger"]')).toHaveCount(1);
    await expectTriggerBeforeAvatar();

    await mainTrigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "expanded");
    await expect.poll(gapWidth).toBe(256);
    await expect(page.locator('[data-sidebar="trigger"]')).toHaveCount(1);
    await expectTriggerBeforeAvatar();

    await sidebar
      .locator('[data-slot="sidebar-header"]')
      .getByRole("button", { name: "Automations", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Automations", exact: true })
    ).toBeVisible();
    const automationsHeader = page
      .locator('[data-slot="sidebar-inset"] header')
      .first();
    const automationsTrigger = automationsHeader.locator(
      '[data-sidebar="trigger"]'
    );
    await expect(automationsTrigger).toBeVisible();
    await automationsTrigger.click();
    await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    await expect(automationsTrigger).toBeVisible();
    await expect(automationsHeader).toHaveCSS("padding-left", "12px");
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
  }
});
