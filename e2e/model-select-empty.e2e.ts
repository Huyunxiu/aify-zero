/**
 * The empty Model picker leads to the screen that fixes it.
 *
 * With no provider there is no model to pick. The popup says so with the
 * type-case figure, and the action under it closes the popup and opens the
 * provider screen with its create dialog already open. Closing the dialog
 * drops the key, so a reload does not open it again.
 */
import { expect, test } from "@playwright/test";

import { PROJECT_NAME, postRpc, startStack } from "./harness";
import type { Stack } from "./harness";

test("The empty model picker opens the provider dialog", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    // Take the seeded provider away, so the picker has no model to offer.
    const cleared = await postRpc(stack, "setting/update", { providers: [] });
    expect(cleared.status).toBe(200);
    await page.reload();
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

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

    // The picker is a combobox, and the empty state names itself by its text.
    const picker = page
      .getByRole("combobox")
      .filter({ hasText: "Select model" });
    await picker.click();
    const add = page.getByRole("button", { name: "Add provider" });
    await expect(add).toBeVisible();
    await add.click();

    await expect(page).toHaveURL(/\/settings\/provider\?add=1$/u);
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(name).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/provider$/u);

    await page.reload();
    await expect(name).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
