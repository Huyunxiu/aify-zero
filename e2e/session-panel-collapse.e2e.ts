/**
 * The session panel starts collapsed.
 *
 * The panel is an auxiliary view: it must not take width from the conversation
 * until the reader asks for it. A collapsed panel also draws no separator,
 * because there is nothing to drag. The entry button at the top right is the
 * one way in.
 *
 * The case proves the three states: closed on entry, open after the entry
 * button, and closed again after the panel's own close button. The separator
 * follows the panel in every state.
 */
import { expect, test } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

/** The Composer's accessible name is its own placeholder text (`composer/editor.tsx`). */
const COMPOSER_NAME = "What would you like to know?";

const MESSAGE = "Update the second line in notes.md";

test("The session panel starts collapsed and shows its separator only when open", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    const { loginUrl } = stack;

    await page.goto(loginUrl);
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    await openSidebarSection(page, "Projects");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByPlaceholder("My project").fill(PROJECT_NAME);
    await page
      .getByPlaceholder("/Users/me/code/my-project")
      .fill(stack.projectDir);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText(PROJECT_NAME)).toBeVisible();

    await page.getByText(PROJECT_NAME).first().hover();
    await page
      .getByRole("button", { name: "New session in this project" })
      .click();

    // Send one message, so the session has an id and the panel mounts on it.
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type(MESSAGE);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByRole("log").getByText(MESSAGE)).toBeVisible();

    // Reload, which is the path that opens an existing session. The panel
    // mounts from zero, and its first frame must be closed.
    await page.reload();
    await expect(page.getByRole("log").getByText(MESSAGE)).toBeVisible();

    const panel = page.locator("#session-panel");
    const handle = page.locator('[data-slot="resizable-handle"]');
    const panelWidth = async (): Promise<number> => {
      const box = await panel.boundingBox();
      return box?.width ?? 0;
    };

    // 1. Closed by default: the panel has no width, the separator is not
    //    drawn, and the entry button at the top right is visible.
    await expect.poll(panelWidth).toBe(0);
    await expect(panel).toHaveCSS("transition-duration", "0.2s");
    await expect(handle).toBeHidden();
    await expect(page.getByLabel("Files", { exact: true })).toBeVisible();

    // 2. Click the entry button: the panel opens, and the separator and the
    //    content appear together.
    await page.getByLabel("Files", { exact: true }).click();
    await expect(panel).toHaveCSS("transition-duration", "0.25s");
    await expect.poll(panelWidth).toBeGreaterThan(0);
    await expect(handle).toBeVisible();
    await expect(page.getByText("New tab", { exact: true })).toBeVisible();

    // 3. Click the panel's own close button: the panel closes again.
    await page.getByRole("button", { name: "Close the panel" }).click();
    await expect(panel).toHaveCSS("transition-duration", "0.2s");
    await expect.poll(panelWidth).toBe(0);
    await expect(handle).toBeHidden();

    // With reduced motion, the same state change is a cut, not a slide.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(panel).toHaveCSS("transition-duration", "0s");
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // Reverse the opening move in the middle. The panel must turn around from
    // the width it has, not from an endpoint or from zero.
    await page.getByLabel("Files", { exact: true }).click();
    await page.waitForFunction(
      () => {
        const element = document.querySelector("#session-panel");
        const width = element?.getBoundingClientRect().width ?? 0;
        return width > 80 && width < 450;
      },
      undefined,
      { polling: 10 }
    );
    const reversal = await page.evaluate(async () => {
      const element = document.querySelector("#session-panel");
      const group = element?.closest<HTMLElement>("[data-panel-open]");
      const atClick = element?.getBoundingClientRect().width ?? 0;
      const close = [
        ...document.querySelectorAll('button[aria-label="Close the panel"]'),
      ].find((button) => !button.closest("[inert]"));
      if (close instanceof HTMLElement) {
        close.click();
      }
      // React can commit the closed state a frame or more after the click.
      // The width can still grow until that commit. Record the width at the
      // commit as the start of the reversal.
      await new Promise<void>((resolve) => {
        const started = performance.now();
        const waitForClose = (): void => {
          if (
            group?.dataset.panelOpen === "false" ||
            performance.now() - started > 1000
          ) {
            resolve();
            return;
          }
          requestAnimationFrame(waitForClose);
        };
        requestAnimationFrame(waitForClose);
      });
      const start = element?.getBoundingClientRect().width ?? 0;
      const samples: number[] = [];
      await new Promise<void>((resolve) => {
        const started = performance.now();
        const tick = (): void => {
          const width = element?.getBoundingClientRect().width ?? 0;
          samples.push(width);
          if (width <= 0.05 || performance.now() - started > 1000) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return { atClick, samples, start };
    });
    expect(reversal.atClick).toBeGreaterThan(80);
    expect(reversal.start).toBeGreaterThan(0);
    expect(Math.max(...reversal.samples)).toBeLessThanOrEqual(
      reversal.start + 8
    );
    expect(
      reversal.samples.some((width) => width > 0.5 && width < reversal.start)
    ).toBe(true);
    await expect.poll(panelWidth).toBe(0);
    await expect(handle).toBeHidden();

    // Five toggles faster than the transition still finish in the last state.
    for (let index = 0; index < 5; index += 1) {
      await page.evaluate(() => {
        const active = [
          ...document.querySelectorAll(
            'button[aria-label="Files"], button[aria-label="Close the panel"]'
          ),
        ].find((button) => !button.closest("[inert]"));
        if (!(active instanceof HTMLElement)) {
          throw new Error("the panel has no active toggle");
        }
        active.click();
      });
      await page.waitForTimeout(35);
    }
    await expect.poll(panelWidth).toBeGreaterThan(0);
    await expect.poll(panelWidth).toBeGreaterThan(400);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
