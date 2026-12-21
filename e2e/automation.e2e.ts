/**
 * Automations: the Operator creates one by hand, runs it now, and reads the run.
 *
 * This case replaces the old Schedule case and keeps its seam: browser, local
 * API, real database, real Runner, and a fake provider. It proves the operator
 * path that the Schedule never had — one screen inside the main pane, a form, a
 * folder in the sidebar, and a run that opens like any other session.
 *
 * `Run now` is the firing it waits for: the scheduled path is the same
 * transaction, and it would need a real wall-clock wait here.
 */
import { expect, test } from "@playwright/test";
import type { AutomationFolder } from "@workspace/agent-client";

import { startStack, waitFor } from "./harness";
import type { Stack } from "./harness";

/** The page's headings and labels come from the en-US catalog. */
const PAGE_TITLE = "Automations";
const NEW_AUTOMATION = "New automation";
const PROMPT = "Check that the nightly build passed.";
const ANSWER = "The automation ran; I will stop here.";
const TITLE = "Nightly build check";

/** The notice label of an Automation run (`automationNotice.marker`). */
const NOTICE_MARKER = "Automation fired";

/**
 * A run row: the firing time, then the summary the title pass wrote.
 *
 * The row starts with its status mark, and that mark names the status for a
 * screen reader, so it is part of the button's name.
 */
const SESSION_TITLE = new RegExp(
  `\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} · ${TITLE}$`,
  "u"
);

/**
 * How many answers the scenario gives for each kind.
 *
 * The scene asks without a stream for a title and with a stream for a turn, for the
 * page's Automation and for the run, and a run can take a few steps. Eight of each is
 * more than the case needs: an exhausted scenario answers 500, so the count has to
 * cover every request the case makes.
 */
const ANSWERS_PER_KIND = 8;

test.setTimeout(180_000);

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
          // The title pass asks without a stream, and it runs for the page's
          // Automation and for the run session.
          ...Array.from({ length: ANSWERS_PER_KIND }, () => ({
            when: { stream: false },
            answer: TITLE,
          })),
          ...Array.from({ length: ANSWERS_PER_KIND }, () => ({
            when: { stream: true },
            answer: ANSWER,
          })),
        ],
      },
    });
    const { loginUrl } = stack;

    // 1. Sign in with the link the server printed.
    await page.goto(loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    const sidebar = page.locator('[data-slot="sidebar"]').first();

    // 2. The `Automations` button sits below `New Session` and opens the page in
    //    the main pane. The sidebar stays: its own header is still there.
    await page.getByRole("button", { name: PAGE_TITLE }).first().click();
    await expect(
      page.getByRole("heading", { name: PAGE_TITLE, exact: true })
    ).toBeVisible();
    await expect(
      sidebar.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    // 2b. The page is a card in the main pane, not bare content: the heading is
    //     inside an Island. The hidden session has a card too, and only the
    //     page's card is on screen.
    const island = page.locator('[data-slot="resizable-panel"]:visible');
    await expect(island).toHaveCount(1);
    await expect(
      island.getByRole("heading", { name: PAGE_TITLE, exact: true })
    ).toBeVisible();

    // 3. Create one by hand. The model is the only field a run cannot inherit
    //    here: this Bot has no default model.
    await page.getByRole("button", { name: NEW_AUTOMATION }).first().click();
    const promptBox = page.getByRole("textbox", { name: "Prompt" });
    await promptBox.click();
    await page.keyboard.type(PROMPT);

    // The aligned popup keeps the trigger's left edge and width. It adds 6px
    // above and 6px below, so its top is 6px above the trigger and its height
    // is 12px more. The selected row covers the trigger, and its text does not
    // jump because the panel and row padding add up to the trigger's inset.
    const botTrigger = page.locator("#automation-bot");
    const botTriggerBox = await botTrigger.boundingBox();
    const botValueBox = await page
      .locator('#automation-bot [data-slot="select-value"]')
      .boundingBox();
    await botTrigger.click();
    const botPopupBox = await page
      .locator('[data-slot="select-content"]:visible')
      .boundingBox();
    const botSelectedBox = await page
      .locator(
        '[data-slot="select-content"]:visible [data-slot="select-item"][data-selected]'
      )
      .boundingBox();
    const botTextBox = await page
      .locator(
        '[data-slot="select-content"]:visible [data-slot="select-item"][data-selected] [data-slot="select-item-text"]'
      )
      .boundingBox();
    expect(botTriggerBox).not.toBeNull();
    expect(botValueBox).not.toBeNull();
    expect(botPopupBox).not.toBeNull();
    expect(botSelectedBox).not.toBeNull();
    expect(botTextBox).not.toBeNull();
    if (
      botTriggerBox === null ||
      botValueBox === null ||
      botPopupBox === null ||
      botSelectedBox === null ||
      botTextBox === null
    ) {
      throw new Error("the Bot select has no box");
    }
    expect(Math.abs(botPopupBox.x - botTriggerBox.x)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(botPopupBox.width - botTriggerBox.width)
    ).toBeLessThanOrEqual(1);
    expect(Math.abs(botPopupBox.y - (botTriggerBox.y - 6))).toBeLessThanOrEqual(
      1
    );
    expect(
      Math.abs(botPopupBox.height - (botTriggerBox.height + 12))
    ).toBeLessThanOrEqual(1);
    // The selected row covers the trigger, and its text sits on the trigger's
    // value text.
    expect(Math.abs(botSelectedBox.y - botTriggerBox.y)).toBeLessThanOrEqual(1);
    expect(
      Math.abs(botSelectedBox.height - botTriggerBox.height)
    ).toBeLessThanOrEqual(1);
    expect(Math.abs(botTextBox.x - botValueBox.x)).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");

    // Many options: the popup keeps the trigger's left edge and width, and the
    // selected row covers the trigger.
    const scheduleTrigger = page.locator("#automation-recurrence");
    const scheduleTriggerBox = await scheduleTrigger.boundingBox();
    await scheduleTrigger.click();
    const schedulePopupBox = await page
      .locator('[data-slot="select-content"]:visible')
      .boundingBox();
    const scheduleSelectedBox = await page
      .locator(
        '[data-slot="select-content"]:visible [data-slot="select-item"][data-selected]'
      )
      .boundingBox();
    expect(scheduleTriggerBox).not.toBeNull();
    expect(schedulePopupBox).not.toBeNull();
    expect(scheduleSelectedBox).not.toBeNull();
    if (
      scheduleTriggerBox === null ||
      schedulePopupBox === null ||
      scheduleSelectedBox === null
    ) {
      throw new Error("the Schedule select has no box");
    }
    expect(
      Math.abs(schedulePopupBox.x - scheduleTriggerBox.x)
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(schedulePopupBox.width - scheduleTriggerBox.width)
    ).toBeLessThanOrEqual(1);
    expect(scheduleSelectedBox.y).toBeGreaterThanOrEqual(
      scheduleTriggerBox.y - 1
    );
    expect(scheduleSelectedBox.y).toBeLessThan(
      scheduleTriggerBox.y + scheduleTriggerBox.height
    );
    await page.getByRole("option", { name: "Interval", exact: true }).click();

    await page.locator("#automation-model").click();
    await page.getByRole("option", { name: /fake-fast/u }).click();
    await page.getByLabel("Every (seconds)").fill("300");

    // A trigger reads the label a person picked, not the value the wire carries,
    // and the Time Zone line never prints a raw setting.
    await expect(page.locator("#automation-model")).toContainText("fake-fast");
    await expect(page.locator("#automation-recurrence")).toContainText(
      "Interval"
    );
    await expect(page.locator("#automation-output")).toContainText(
      "Merged output"
    );
    await expect(page.getByText(/Time zone/u).first()).not.toContainText(
      "null"
    );
    await page.getByRole("button", { name: "Create", exact: true }).click();

    // 4. The Automation is in the overview, and it has no folder yet: an
    //    Automation with no run has nothing to open. The default view is the
    //    Table: it names the next run and has no vertical split between columns.
    await expect(
      page.getByRole("main").getByText(PROMPT, { exact: true }).first()
    ).toBeVisible();
    await expect(
      page.getByRole("columnheader", { name: "Next run", exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("columnheader", { name: "Name", exact: true })
    ).toHaveCSS("border-right-width", "0px");
    expect(await readFolders(stack)).toHaveLength(0);

    // The Grid view shows the same Automation as a card, and Table returns.
    await page.getByRole("button", { name: "Grid view" }).click();
    await expect(
      page.locator("article").filter({ hasText: PROMPT })
    ).toBeVisible();
    await page.getByRole("button", { name: "Table view" }).click();
    await expect(
      page.getByRole("columnheader", { name: "Next run", exact: true })
    ).toBeVisible();

    // 5. Run it now. The firing starts a run session and moves nothing else.
    const automationRow = page
      .getByRole("row")
      .filter({ hasText: PROMPT })
      .first();
    await automationRow
      .getByRole("button", { name: "Automation actions" })
      .click();
    await page.getByRole("menuitem", { name: "Run now" }).click();
    await expect(
      page.getByText("The automation is running.").first()
    ).toBeVisible();

    // 6. The sidebar grows an `Automations` group, with the run inside it.
    const folders = await waitForFolders(stack, 1);
    expect(folders[0]?.sessionCount).toBe(1);

    // A run is short, and the page opens it by address: wait until it settles so
    // this case reads a finished transcript. The live stream is covered by
    // `session-reconnect.e2e.ts`, not by an Automation case.
    const automationId = folders[0]?.automation.id ?? "";
    await waitForSettledRun(stack, automationId);

    // A run that settles on its own is unread until the Operator reads it, so the
    // folder counts it. The status came from the run, not from this case.
    const settled = await readFolders(stack);
    const unread = settled.find(
      (row) => row.automation.id === automationId
    )?.unread;

    expect(unread).toBeGreaterThanOrEqual(1);

    const folderRow = sidebar
      .getByRole("button")
      .filter({ hasText: PROMPT })
      .first();
    await expect(folderRow).toBeVisible();
    await folderRow.click();

    const runRow = sidebar.getByRole("button", { name: SESSION_TITLE }).first();
    await expect(runRow).toBeVisible({ timeout: 30_000 });

    // 7. A run opens like any other session: the transcript holds the notice and
    //    the answer the run produced.
    await runRow.click();
    await expect(page.getByText(NOTICE_MARKER)).toBeVisible();
    await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 60_000 });

    // 8. The folder menu has exactly one action, and it opens that Automation.
    //    The case starts from the run session, so the page can only appear by the
    //    menu's own navigation.
    await folderRow.hover();
    await sidebar.getByRole("button", { name: "Automation actions" }).click();
    const opened = page.getByRole("menuitem", { name: "Open automation" });
    await expect(opened).toBeVisible();
    await expect(page.getByRole("menuitem")).toHaveCount(1);
    await opened.click();

    await expect(page).toHaveURL(
      new RegExp(`automationId=${automationId}`, "u")
    );
    await expect(
      page.getByRole("heading", { name: PAGE_TITLE, exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("main").getByText(PROMPT, { exact: true }).first()
    ).toBeVisible();
    // The deep link marks the row it names, and only that row.
    const marked = page.locator('[aria-current="true"]');
    await expect(marked).toHaveCount(1);
    await expect(marked).toContainText(PROMPT);

    // 9. The page takes the main pane, and the run the case came from stays
    //    mounted but hidden: pressing its row again shows it without a reload.
    const notice = page.getByText(NOTICE_MARKER);
    await expect(notice).toHaveCount(1);
    await expect(notice).not.toBeVisible();

    await runRow.click();
    await expect(notice).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

/**
 * Wait until every run of `automationId` is done.
 *
 * A run is a session row before it is a finished one: it starts `idle` and then
 * runs. The folder counts a run as unread only when its status is `done`, so any
 * earlier status is too early to read the folders.
 */
async function waitForSettledRun(
  stack: Stack,
  automationId: string
): Promise<void> {
  await waitFor(async () => {
    const response = await fetch(
      `${stack.apiUrl}/api/openapi/automations/${automationId}/sessions`,
      { headers: { authorization: `Bearer ${stack.token}` } }
    );

    if (!response.ok) {
      return;
    }
    const body = (await response.json()) as {
      sessions?: { status: string }[];
    };
    const settled =
      body.sessions !== undefined &&
      body.sessions.length > 0 &&
      body.sessions.every((session) => session.status === "done");

    return settled ? true : undefined;
  }, `the runs of ${automationId} to finish`);
}

/** The sidebar folders, from the API. */
async function readFolders(stack: Stack): Promise<AutomationFolder[]> {
  const response = await fetch(
    `${stack.apiUrl}/api/openapi/automations/folders`,
    { headers: { authorization: `Bearer ${stack.token}` } }
  );

  if (!response.ok) {
    throw new Error(`the folders read failed: ${String(response.status)}`);
  }

  const body = (await response.json()) as {
    folders?: AutomationFolder[];
  };

  return body.folders ?? [];
}

/** Wait until the sidebar has `count` folders. */
async function waitForFolders(
  stack: Stack,
  count: number
): Promise<AutomationFolder[]> {
  return await waitFor(
    async () => {
      const folders = await readFolders(stack);

      return folders.length >= count ? folders : undefined;
    },
    `${String(count)} folder(s) in the sidebar`,
    30_000
  );
}
