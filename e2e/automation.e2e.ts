/**
 * Automations: the Operator creates one by hand, runs it now, and reads the run.
 *
 * This case replaces the old Schedule case and keeps its seam: browser, local
 * API, real database, real Runner, and a fake provider. It proves the operator
 * path that the Schedule never had — one screen inside the main pane, a form, a
 * folder in the sidebar, and a run that opens like any other session.
 *
 * `Run Now` is the firing it waits for: the scheduled path is the same
 * transaction, and it would need a real wall-clock wait here.
 */
import { expect, test } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

/** The page's headings and labels come from the en-US catalog. */
const PAGE_TITLE = "Automations";
const NEW_AUTOMATION = "New automation";
const PROMPT = "Check that the nightly build passed.";
const ANSWER = "The automation ran; I will stop here.";

/** The notice label of an Automation run (`automationNotice.marker`). */
const NOTICE_MARKER = "Automation fired";

/** The folder row of one run: the firing time, then the generated summary. */
const SESSION_TITLE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/u;

test.setTimeout(150_000);

test("Automation: the sidebar opens the page → a manual run creates the folder → the run opens", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({
      scenario: {
        name: "automation",
        models: ["fake-fast"],
        rules: [
          // The title generator asks without a stream.
          { when: { stream: false }, answer: "Nightly build check" },
          { when: { stream: true }, answer: ANSWER },
        ],
      },
    });
    const { loginUrl } = stack;

    // 1. Sign in with the link the server printed.
    await page.goto(loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    // 2. The `Automations` button sits below `New Session` and opens the page in
    //    the main pane. The sidebar stays: the session list is still there.
    await page.getByRole("button", { name: PAGE_TITLE }).first().click();
    await expect(page.getByRole("heading", { name: PAGE_TITLE })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "New session" })
    ).toBeVisible();

    // 3. Create one by hand. The model is the only field a run cannot inherit
    //    here: this Bot has no default model.
    await page.getByRole("button", { name: NEW_AUTOMATION }).click();
    await page.getByLabel("Prompt").fill(PROMPT);
    await page.locator("#automation-model").click();
    await page.getByRole("option", { name: /fake-fast/u }).click();
    await page.locator("#automation-recurrence").click();
    await page.getByRole("option", { name: "Interval" }).click();
    await page.getByLabel("Every (seconds)").fill("300");
    await page.getByRole("button", { name: "Create automation" }).click();

    // 4. The Automation is in the overview, and it has no folder yet: an
    //    Automation with no run has nothing to open.
    await expect(page.getByText(PROMPT)).toBeVisible();

    const foldersBefore = await readFolders(stack);
    expect(foldersBefore).toHaveLength(0);

    // 5. Run it now. The firing starts a run session and moves nothing else.
    await page.getByRole("button", { name: "Run now" }).click();
    await expect(page.getByText("The automation is running.")).toBeVisible();

    // 6. The sidebar grows an `Automations` group, with the run inside it.
    const folders = await waitForFolders(stack, 1);
    expect(folders[0]?.sessionCount).toBe(1);
    expect(folders[0]?.automation.prompt).toBe(PROMPT);

    const sidebar = page.locator('[data-slot="sidebar"]').first();
    const folderRow = sidebar
      .getByRole("button", { name: /Check that the nightly build passed/u })
      .first();
    await expect(folderRow).toBeVisible();
    await folderRow.click();
    const runRow = sidebar.getByRole("button", { name: SESSION_TITLE });
    await expect(runRow.first()).toBeVisible();

    // 7. A run opens like any other session: the transcript holds the notice.
    await runRow.first().click();
    await expect(page.getByText(NOTICE_MARKER)).toBeVisible();
    await expect(page.getByText(ANSWER)).toBeVisible();

    // 8. The folder menu has one action, and it goes back to the Automation.
    await page.getByRole("button", { name: PAGE_TITLE }).first().click();
    await folderRow.hover();
    await sidebar.getByRole("button", { name: "Automation actions" }).click();
    const opened = page.getByRole("menuitem", { name: "Open automation" });
    await expect(opened).toBeVisible();
    await opened.click();

    await expect(page.getByRole("heading", { name: PAGE_TITLE })).toBeVisible();
    await expect(page.getByText(PROMPT)).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

/** The sidebar folders, from the API. */
async function readFolders(
  stack: Stack
): Promise<{ automation: { prompt: string }; sessionCount: number }[]> {
  const response = await fetch(
    `${stack.apiUrl}/api/openapi/automations/folders`,
    {
      headers: { authorization: `Bearer ${stack.token}` },
    }
  );

  if (!response.ok) {
    throw new Error(`the folders read failed: ${String(response.status)}`);
  }

  const body = (await response.json()) as {
    folders?: { automation: { prompt: string }; sessionCount: number }[];
  };

  return body.folders ?? [];
}

/** Wait until the sidebar has `count` folders. */
async function waitForFolders(
  stack: Stack,
  count: number
): Promise<{ automation: { prompt: string }; sessionCount: number }[]> {
  const deadline = Date.now() + 30_000;

  while (Date.now() < deadline) {
    const folders = await readFolders(stack);

    if (folders.length >= count) {
      return folders;
    }
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
  }

  throw new Error(`the sidebar never gained ${String(count)} folder(s)`);
}
