/**
 * Bot Delegation is a Bot setting, and it persists.
 *
 * The section is one address, like every other Bot section. Its control is a
 * three-way choice, and the choice travels to the server and back: a reload
 * reads what the previous visit wrote.
 *
 * This scene has one Bot, so the `selected` mode has nothing to offer. That is
 * the honest empty state: a Bot that delegates to nothing keeps the section
 * short, and the default is `none` for every new and upgraded Bot.
 */
import { expect, test } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

/** The composer takes its accessible name from its own placeholder. */
const COMPOSER_NAME = "What would you like to know?";

const MESSAGE = "Open the Bot settings while this runs";
const ANSWER = "Got the first message.";

test("Bot Delegation is a persisted Bot section", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "slow-answer" });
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

    // A run is alive behind the dialog, so the section opens over real work.
    await openSidebarSection(page, "Bots");
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type(MESSAGE);
    await page.getByRole("button", { name: "Send" }).click();

    const sessionUrl = page.url();
    const botRow = page
      .getByRole("button", { name: "Bot actions" })
      .first()
      .locator("xpath=ancestor::li[1]");
    await botRow.locator("span[aria-label]").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Configure" }).click();
    await expect(page).toHaveURL(/\/bots\/[^/]+\/settings\/general$/u);

    const botBase = new URL(page.url()).pathname.replace(
      /\/settings\/general$/u,
      ""
    );

    // The section is a route, and the default policy is `none`.
    await page.getByRole("button", { name: "Delegation" }).click();
    await expect(page).toHaveURL(/\/bots\/[^/]+\/settings\/delegation$/u);
    await expect(
      page.getByRole("radio", { name: "None", checked: true })
    ).toBeVisible();

    // Choosing `all` writes the policy, and a reload reads it back. The reload
    // waits for the write: the control answers before the server does.
    const saved = page.waitForResponse(
      (response) =>
        response.url().includes("/api/rpc/bot/update") && response.ok()
    );
    await page.getByRole("radio", { name: "All" }).click();
    await saved;
    await page.reload();
    await expect(
      page.getByRole("radio", { name: "All", checked: true })
    ).toBeVisible();

    // This scene holds one Bot, so `selected` has no other Bot to offer.
    await page.getByRole("radio", { name: "Selected" }).click();
    await expect(page.getByText("No other Bots.")).toBeVisible();

    // The dialog covers the transcript, so the stream behind it is read from the
    // session address: the section did not stop the run.
    await page.goto(sessionUrl);
    await expect(page.getByText(ANSWER).first()).toBeVisible();

    // An address opened on its own keeps the choice that was written.
    await page.goto(new URL(`${botBase}/settings/delegation`, page.url()).href);
    await expect(
      page.getByRole("radio", { name: "Selected", checked: true })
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
