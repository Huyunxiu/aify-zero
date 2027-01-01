/**
 * The model picker: a search that matches nothing hides every provider group.
 *
 * The Composer's static tests render HTML only, so they never type into the
 * select. The filter runs after mount: this case is the seam that proves a
 * provider heading leaves the popup together with its rows.
 */
import { expect, test } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

/** The Composer's accessible name is its own placeholder text (`composer/editor.tsx`). */
const COMPOSER_NAME = "What would you like to know?";

/** The provider name and the model ids that this case seeds. */
const PROVIDER_NAME = "Fake";
const MODEL_ID = "fake-fast";
const OTHER_MODEL_ID = "fake-other";

/** The message of `settings.provider.noMatches`. */
const NO_MATCHES = "No matching models.";

test("the model search hides every provider group when no model matches", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({
      scenario: {
        models: [MODEL_ID, OTHER_MODEL_ID],
        name: "model-select",
        // No message is sent here; the fakes only have to exist for the picker.
        rules: [{ answer: "OK" }],
      },
    });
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

    await expect(
      page.getByRole("textbox", { name: COMPOSER_NAME })
    ).toBeVisible();

    // The trigger holds the seeded model, and it is the Composer's only combobox.
    const trigger = page
      .getByRole("combobox")
      .filter({ hasText: MODEL_ID })
      .first();
    await expect(trigger).toBeVisible();
    await trigger.click();

    const search = page.getByRole("combobox", { name: "Search models..." });
    await expect(search).toBeVisible();

    // The provider group is there before searching.
    const group = page.getByRole("group", { name: PROVIDER_NAME });
    await expect(group).toBeVisible();

    // A query that matches no model hides the group and its heading, not only
    // its rows. Before the fix the heading stayed under the empty message.
    await search.fill("zzz-no-such-model");
    await expect(page.getByText(NO_MATCHES)).toBeVisible();
    await expect(group).toHaveCount(0);

    // A query that matches keeps the group; an empty query restores it.
    await search.fill(MODEL_ID);
    await expect(page.getByText(NO_MATCHES)).toHaveCount(0);
    await expect(group).toBeVisible();
    await expect(
      page.getByRole("option", { name: MODEL_ID, exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("option", { name: OTHER_MODEL_ID, exact: true })
    ).toHaveCount(0);

    // Choosing the other model still works with the composed rows.
    await search.fill(OTHER_MODEL_ID);
    await page
      .getByRole("option", { name: OTHER_MODEL_ID, exact: true })
      .click();
    await expect(
      page.getByRole("combobox").filter({ hasText: OTHER_MODEL_ID }).first()
    ).toBeVisible();

    // An empty query restores the whole group.
    const reopened = page
      .getByRole("combobox")
      .filter({ hasText: OTHER_MODEL_ID })
      .first();
    await reopened.click();
    const searchAgain = page.getByRole("combobox", {
      name: "Search models...",
    });
    await expect(searchAgain).toBeVisible();
    await searchAgain.fill("");
    await expect(
      page.getByRole("group", { name: PROVIDER_NAME })
    ).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("a sticky provider heading keeps the glass visible as models scroll", async ({
  page,
}) => {
  const stack = await startStack({
    scenario: {
      name: "model-select",
      models: [MODEL_ID, ...Array.from({ length: 16 }, (_, i) => `fake-${i}`)],
      rules: [{ answer: "OK" }],
    },
  });
  let failed = true;
  try {
    await page.goto(stack.loginUrl);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Appearance" }).click();
    await page.getByRole("switch", { name: "Transparency" }).click();
    await page.getByRole("button", { name: "Back to app" }).click();
    await page
      .getByRole("combobox")
      .filter({ hasText: MODEL_ID })
      .first()
      .click();
    const group = page.getByRole("group", { name: PROVIDER_NAME });
    const heading = group.getByText(PROVIDER_NAME, { exact: true });
    await expect(heading).toBeVisible();
    await group.getByRole("option").last().scrollIntoViewIfNeeded();
    await expect(group.getByRole("option").first()).not.toBeInViewport();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(heading).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(heading).toHaveCSS("backdrop-filter", /blur\([1-9]/);
    failed = false;
  } finally {
    await stack.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
