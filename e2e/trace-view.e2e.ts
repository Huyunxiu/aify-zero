/**
 * Trace View: one finished run is visible as a span tree in the Session Panel.
 *
 * The case reaches the browser seam that unit tests cannot: the real API returns
 * the spans, the panel mounts the Trace View tab, and a reader filters the tree
 * and opens one span detail.
 */
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

const COMPOSER_NAME = "What would you like to know?";
const MESSAGE = "Update the second line in notes.md";

async function openSession(page: Page, stack: Stack): Promise<Locator> {
  await page.goto(stack.loginUrl);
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
  return page.getByRole("textbox", { name: COMPOSER_NAME });
}

test("Trace View shows spans, filters, and span detail from a finished run", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    const composer = await openSession(page, stack);

    await composer.click();
    await page.keyboard.type(MESSAGE);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByRole("button", { name: /^Worked for /u }).first()
    ).toBeVisible();

    // The entry button opens the panel on its New tab page, which offers Trace.
    await page.getByLabel("Files", { exact: true }).click();
    await page.getByRole("button", { name: "Trace", exact: true }).click();

    const view = page.locator('[data-part="trace-view"]');
    await expect(view).toBeVisible();
    await expect(view.getByText("edit-file").first()).toBeVisible();

    await view.getByRole("radio", { name: "Self" }).click();
    await view.getByRole("button", { name: /^Tools/u }).click();
    await expect(view.getByText("edit-file").first()).toBeVisible();

    const search = view.getByRole("textbox", { name: "Search spans" });
    await search.fill("no-such-span");
    await expect(view.getByText("No matching spans")).toBeVisible();
    await view.getByRole("button", { name: "Clear filters" }).click();
    await expect(view.getByText("edit-file").first()).toBeVisible();

    await view.getByText("edit-file").first().click();
    await expect(
      view.getByRole("heading", { name: "edit-file" })
    ).toBeVisible();
    await expect(view.getByRole("tab", { name: "Request" })).toBeVisible();
    await expect(view.getByText("Input", { exact: true })).toBeVisible();
    await view.getByRole("tab", { name: "Response" }).click();
    await expect(view.getByText("Output", { exact: true })).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
