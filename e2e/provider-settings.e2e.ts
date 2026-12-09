/**
 * A provider row opens its editor in place.
 *
 * The row is the only way into an existing provider: the editor holds the API
 * key, the model list, and the delete action. When the row rendered as an
 * anchor, the browser navigated to `/` on the click, the settings dialog
 * unmounted, and the editor never appeared (AIFY0-186). This case drives the
 * whole way through: add, open, rename, reload, delete.
 */
import { expect, test } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

/** The name of the provider this case creates; the seeded `Fake` stays untouched. */
const ADDED = "Probe provider";
const RENAMED = "Probe renamed";

/**
 * The empty model picker links here with `add`. The screen opens its create
 * dialog on arrival, and closing the dialog drops the key: a reload must not
 * open it again.
 */
test("A link with add opens the create dialog and closing drops the key", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(page.getByText("New Session", { exact: true })).toBeVisible();

    await page.goto(new URL("/settings/provider?add=1", stack.loginUrl).href);

    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(name).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/provider$/u);

    // The dialog is closed by state, not hidden behind a key that a reload
    // would read again.
    await page.reload();
    await expect(name).toHaveCount(0);
    await expect(page.getByText("Fake", { exact: true })).toBeVisible();

    // The screen still stands. A later link with the key must open the dialog
    // too, so the effect reads the address, not only the first render.
    await page.evaluate(() => {
      window.history.pushState(
        window.history.state,
        "",
        "/settings/provider?add=1"
      );
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await expect(name).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(name).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/provider$/u);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("A provider row opens the editor without leaving the route", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(page.getByText("New Session", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Providers" }).click();
    await expect(page).toHaveURL(/\/settings\/provider$/u);
    await expect(page.getByText("Fake", { exact: true })).toBeVisible();

    // Create a provider, so the case never edits the seeded one.
    await page.getByRole("button", { name: "Add provider" }).click();
    await page.getByPlaceholder("e.g. OpenRouter").fill(ADDED);
    await page
      .getByPlaceholder("https://api.example.com/v1")
      .fill("http://127.0.0.1:1/v1");
    // The key field is a masked preview until it takes focus.
    const key = page.getByPlaceholder("e.g. sk-...");
    await key.click();
    await key.pressSequentially("probe-key");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByText(ADDED, { exact: true })).toBeVisible();

    // The regression: the click used to navigate to `/sessions` and unmount
    // the settings dialog. The editor must open, and the route must stay put.
    await page.getByText(ADDED, { exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/provider$/u);
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toBeVisible();

    // A saved edit survives a reload, so the editor talks to the real store.
    await name.fill(RENAMED);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(RENAMED, { exact: true })).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/\/settings\/provider$/u);
    await expect(page.getByText(RENAMED, { exact: true })).toBeVisible();

    // Delete lives in the editor footer, behind one confirmation.
    await page.getByText(RENAMED, { exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "Name", exact: true })
    ).toBeVisible();
    await page.getByRole("button", { name: "Delete provider" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText(RENAMED, { exact: true })).toHaveCount(0);
    await expect(page.getByText("Fake", { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByText(RENAMED, { exact: true })).toHaveCount(0);
    await expect(page.getByText("Fake", { exact: true })).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
