/**
 * Automations: one page owns the editable overview and the run history.
 *
 * This case keeps the stack seam — browser, local API, real database, real
 * Runner, and a fake provider — and proves the subpage path: a new Automation
 * opens on its own page, Run history shows the run in a separate Session
 * Island, the sidebar menu opens that page, and delete removes both.
 *
 * `Run now` is the firing it waits for: the scheduled path is the same
 * transaction, and it would need a real wall-clock wait here.
 */
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import type { AutomationFolder } from "@workspace/agent-client";

import { postRpc, startStack, waitFor } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

/** The page's headings and labels come from the en-US catalog. */
const PAGE_TITLE = "Automations";
const NEW_AUTOMATION = "New automation";
const PROMPT = "Check that the nightly build passed.";
const AUTOMATION_NAME = "Nightly check";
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

/** Type a local time into the segment field, in en-US clock order. */
async function typeTime(
  page: Page,
  group: Locator,
  digits: string
): Promise<void> {
  await group.getByRole("spinbutton").first().click();
  await page.keyboard.type(digits);
}

/** Commit a date typed in the locale's date order. */
async function commitDate(input: Locator, text: string): Promise<void> {
  await input.fill(text);
  await input.press("Enter");
}

/** A run row in the sidebar: the same title, followed by the relative time. */
const SIDEBAR_SESSION_TITLE = new RegExp(
  `\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} · ${TITLE}`,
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
const deferred = (): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} => {
  let settle: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return {
    promise,
    resolve: () => {
      settle?.();
    },
  };
};

const ANSWERS_PER_KIND = 8;

test.setTimeout(180_000);

test("Automation: the subpage creates one → a run opens beside it → the folder menu finds it", async ({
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
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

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
    const leaveDialog = page.getByRole("alertdialog");
    await promptBox.click();
    await page.keyboard.type(PROMPT);

    // The Bot has no default Model, so an inherited Model cannot save.
    const missingModel = page.getByText(
      "No available model. Select another model before you save.",
      { exact: true }
    );
    await expect(missingModel).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Create", exact: true })
    ).toBeDisabled();

    // The Approval Policy sits in the Composer toolbar.
    const composer = page.locator('[data-part="composer"]:visible');
    await expect(
      composer.getByRole("button", { name: "Edit", exact: true })
    ).toBeVisible();

    // `/` lists the skills that the selected Bot and Project expose.
    await promptBox.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" /");
    const skillOption = page.getByRole("option", { name: "artifacts" });
    await expect(skillOption).toBeVisible();
    await skillOption.click();
    await expect(promptBox).toContainText("skill:artifacts");

    // Clear the skill probe, then prove that Enter does not save the form.
    await promptBox.fill(PROMPT);
    await promptBox.press("Enter");
    await expect(page).toHaveURL(/\/automations\/new$/u);
    await promptBox.fill(PROMPT);

    await page.getByRole("link", { name: "My automations" }).click();
    await expect(leaveDialog).toBeVisible();
    await expect(
      leaveDialog.getByRole("heading", {
        name: "Save this automation?",
        exact: true,
      })
    ).toBeVisible();
    await expect(leaveDialog).toContainText(
      "If you leave without saving, this automation will not be created."
    );
    await leaveDialog
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(leaveDialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/automations\/new$/u);

    const newUnsavedBar = page.locator('[data-slot="automation-unsaved-bar"]');
    await expect(newUnsavedBar).toBeVisible();
    await newUnsavedBar
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(leaveDialog).toBeVisible();
    await expect(
      leaveDialog.getByRole("heading", {
        name: "Save this automation?",
        exact: true,
      })
    ).toBeVisible();
    await leaveDialog
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(leaveDialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/automations\/new$/u);

    // The create page uses the same Overview: the Composer owns the prompt and
    // model, and the Bot and Project pickers sit under it.
    await expect(page.locator("#automation-project")).toContainText(
      "Use the Bot default"
    );
    await expect(
      page.getByRole("button", { name: "Edit", exact: true })
    ).toBeVisible();
    await expect(page.locator("#automation-effort")).toHaveCount(0);

    // The Bot picker is left of the Project picker on the same row under the
    // Composer, and its popup can filter and pick a Bot.
    const botTrigger = page.locator("#automation-bot");
    const projectTrigger = page.locator("#automation-project");
    await expect(botTrigger).toBeVisible();
    await expect(projectTrigger).toBeVisible();
    const botTriggerBox = await botTrigger.boundingBox();
    const projectTriggerBox = await projectTrigger.boundingBox();
    if (botTriggerBox === null || projectTriggerBox === null) {
      throw new Error("the Bot or Project picker has no box");
    }
    expect(botTriggerBox.x).toBeLessThan(projectTriggerBox.x);
    expect(Math.abs(botTriggerBox.y - projectTriggerBox.y)).toBeLessThanOrEqual(
      2
    );

    await botTrigger.click();
    await expect(
      page.getByRole("combobox", { name: "Search Bots..." })
    ).toBeVisible();
    await expect(
      page.getByRole("option", { name: "Aify", exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");

    const schedule = page.getByRole("radiogroup");
    const hourSegment = page.getByRole("spinbutton", {
      name: "hour",
      exact: true,
    });
    await expect(hourSegment).toBeVisible();
    await hourSegment.click();
    await page.keyboard.type("1030");
    await expect(hourSegment).toHaveValue("10");
    await expect(
      page.getByRole("spinbutton", { name: "minute", exact: true })
    ).toHaveValue("30");

    await schedule.getByRole("radio", { name: "Hourly", exact: true }).click();
    const hourlyMinute = page.getByLabel("Minute of the hour", {
      exact: true,
    });
    await expect(hourlyMinute).toHaveValue("0");
    await hourlyMinute.fill("30");
    await expect(
      schedule.getByRole("radio", { name: "Hourly", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText(/Next run/u).first()).toBeVisible();

    await schedule.getByRole("radio", { name: "Monthly", exact: true }).click();
    await page.getByLabel("Day of month", { exact: true }).fill("15");
    await expect(
      page.getByText("A month without that day uses its last day.", {
        exact: true,
      })
    ).toBeVisible();
    await page
      .getByRole("switch", { name: "Limit to a date range", exact: true })
      .click();
    const startsDate = page.getByLabel("Starts date", { exact: true });
    const endsDate = page.getByLabel("Ends date", { exact: true });
    const today = new Intl.DateTimeFormat("en-US", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    }).format(new Date());
    await expect(startsDate).toHaveValue(today);
    await expect(endsDate).toHaveValue(today);
    await expect(
      page
        .getByRole("group", { name: "Starts time", exact: true })
        .locator('input[type="hidden"]')
    ).toHaveValue(/^\d{2}:\d{2}$/u);
    await commitDate(startsDate, "01/01/2099");
    await commitDate(endsDate, "12/31/2099");

    await page
      .getByRole("button", { name: "Choose date", exact: true })
      .first()
      .click();
    await expect(
      page.locator('[data-slot="date-picker-content"]')
    ).toBeVisible();
    await page.locator('[data-value="2099-01-15"]').click();
    await expect(startsDate).toHaveValue("01/15/2099");
    await commitDate(startsDate, "01/01/2099");
    await typeTime(
      page,
      page.getByRole("group", { name: "Starts time", exact: true }),
      "1200a"
    );

    await typeTime(
      page,
      page.getByRole("group", { name: "Ends time", exact: true }),
      "1159p"
    );
    await expect(page.getByText(/Next run/u).first()).toBeVisible();

    await page.locator("#automation-model").click();
    await page.getByRole("option", { name: /fake-fast/u }).click();
    await expect(missingModel).toHaveCount(0);

    // A trigger reads the label a person picked, not the value the wire carries,
    // and the Time Zone line never prints a raw setting.
    await expect(page.locator("#automation-model")).toContainText("fake-fast");
    await expect(
      schedule.getByRole("radio", { name: "Monthly", exact: true })
    ).toBeVisible();
    await expect(page.locator("#automation-output")).toContainText(
      "Merged output"
    );
    await expect(page.getByText(/Time zone/u).first()).not.toContainText(
      "null"
    );
    await expect(
      page.getByRole("button", { name: "Create", exact: true })
    ).toBeEnabled();
    await promptBox.click();
    await page.keyboard.press("Control+Enter");

    await expect(page).toHaveURL(/\/automations\/[0-9a-f-]+$/u, {
      timeout: 20_000,
    });
    const automationId = new URL(page.url()).pathname.split("/").pop() ?? "";
    const createdResponse = await fetch(
      `${stack.apiUrl}/api/openapi/automations/${automationId}`,
      { headers: { authorization: `Bearer ${stack.token}` } }
    );
    const created = (await createdResponse.json()) as {
      automation?: {
        recurrence?: { type?: string; day?: number };
        startsAt?: number | null;
        endsAt?: number | null;
        enabled?: boolean;
      };
    };
    expect({
      day: created.automation?.recurrence?.day,
      enabled: created.automation?.enabled,
      hasEnd: typeof created.automation?.endsAt === "number",
      hasStart: typeof created.automation?.startsAt === "number",
      ok: createdResponse.ok,
      type: created.automation?.recurrence?.type,
    }).toStrictEqual({
      day: 15,
      enabled: true,
      hasEnd: true,
      hasStart: true,
      ok: true,
      type: "monthly",
    });
    await expect(
      page.getByRole("heading", { name: PROMPT, exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("radio", { name: "Overview", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    const runNowButton = page.getByRole("button", {
      name: "Run now",
      exact: true,
    });
    await expect(runNowButton).toHaveClass(/bg-primary/u);
    await expect(runNowButton.locator("xpath=..")).toHaveCSS(
      "border-bottom-width",
      "0px"
    );
    await expect(page.locator(".island:visible")).toHaveCount(1);

    await expect(
      page.getByRole("heading", { name: "Trigger", exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Instructions", exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Capabilities & access", exact: true })
    ).toBeVisible();
    await expect(page.locator('[data-slot="automation-overview"]')).toHaveClass(
      /max-w-3xl/u
    );
    await page.getByRole("radio", { name: /Run history/u }).click();
    await expect(page).toHaveURL(
      new RegExp(`/automations/${automationId}\\?tab=runs$`, "u")
    );
    await expect(
      page.getByRole("radio", { name: /Run history/u })
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.getByText("No runs yet", { exact: true })).toBeVisible();

    // 5. The Automations page holds the new Automation, and it has no folder yet:
    //    an Automation with no run has nothing to open. The default view is the
    //    shared Table on a card surface, with no column dividers: data columns
    //    align left and rows center vertically.
    await page.getByRole("link", { name: "My automations" }).click();
    await expect(page).toHaveURL(/\/automations$/u);
    await expect(
      page.getByRole("main").getByText(PROMPT, { exact: true }).first()
    ).toBeVisible();
    await expect(
      page.getByRole("columnheader", { name: "Next run", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("table").first()).toHaveAttribute(
      "data-slot",
      "table"
    );
    const tableSurface = page
      .getByRole("table")
      .first()
      .locator("xpath=ancestor::*[@data-slot='scroll-area'][1]");
    await expect(tableSurface).toHaveClass(/bg-card/u);
    await expect(tableSurface).not.toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)"
    );
    const nameHeader = page.getByRole("columnheader", {
      name: "Name",
      exact: true,
    });
    await expect(nameHeader).toHaveAttribute("data-slot", "table-head");
    await expect(nameHeader).toHaveCSS("height", "40px");
    await expect(nameHeader).toHaveCSS("text-align", "left");
    await expect(nameHeader).toHaveCSS("border-right-width", "0px");
    const headerRowBackground = await nameHeader
      .locator("xpath=ancestor::tr[1]")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    const tableSurfaceBackground = await tableSurface.evaluate(
      (element) => getComputedStyle(element).backgroundColor
    );
    expect(headerRowBackground).toBe(tableSurfaceBackground);
    await expect(
      page.getByRole("columnheader", { name: "Runs", exact: true })
    ).toHaveCSS("text-align", "left");
    const tableRow = page.getByRole("row").filter({ hasText: PROMPT }).first();
    const tableSwitch = tableRow.getByRole("switch", {
      name: "Enabled",
      exact: true,
    });
    await expect(tableSwitch).toHaveCSS("height", "16px");
    await expect(tableSwitch).toHaveCSS("width", "28px");
    await expect(tableRow.locator("th").first()).toHaveCSS(
      "vertical-align",
      "middle"
    );
    await expect(tableRow.locator("td").first()).toHaveCSS(
      "vertical-align",
      "middle"
    );
    await expect(tableRow.locator("td").first()).toHaveCSS(
      "border-right-width",
      "0px"
    );
    expect(await readFolders(stack)).toHaveLength(0);

    await page.getByRole("radio", { name: "Grid view" }).click();
    const cardPrompt = page
      .locator("article")
      .filter({ hasText: PROMPT })
      .locator("p")
      .filter({ hasText: PROMPT })
      .first();
    await expect(cardPrompt).toBeVisible();
    const cardPromptBox = await cardPrompt.boundingBox();
    expect(cardPromptBox).not.toBeNull();
    if (cardPromptBox === null) {
      throw new Error("the Automation card has no prompt box");
    }
    await page.mouse.click(
      cardPromptBox.x + cardPromptBox.width / 2,
      cardPromptBox.y + cardPromptBox.height / 2
    );
    await expect(page).toHaveURL(
      new RegExp(`/automations/${automationId}$`, "u")
    );
    await expect(
      page.getByRole("radio", { name: "Overview", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".island:visible")).toHaveCount(1);
    await page.getByRole("link", { name: "My automations" }).click();
    await expect(page).toHaveURL(/\/automations$/u);
    await page.getByRole("radio", { name: "Table view" }).click();
    await expect(
      page.getByRole("columnheader", { name: "Next run", exact: true })
    ).toBeVisible();

    // 6. Edit automation opens the editable Overview. A change floats the
    //    unsaved bar; Save keeps the page in place.
    const automationRow = page
      .getByRole("row")
      .filter({ hasText: PROMPT })
      .first();
    await automationRow
      .getByRole("button", { name: "Automation actions" })
      .click();
    await page.getByRole("menuitem", { name: "Edit automation" }).click();
    await expect(page).toHaveURL(
      new RegExp(`/automations/${automationId}\\?tab=overview$`, "u")
    );
    await expect(page.getByRole("radio", { name: "Overview" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    const enabledSwitch = page.getByRole("switch", {
      name: "Enabled",
      exact: true,
    });
    await expect(enabledSwitch).toHaveCSS("height", "16px");
    await expect(enabledSwitch).toHaveCSS("width", "28px");
    await expect(
      page.getByRole("radio", { name: "Monthly", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.getByLabel("Day of month", { exact: true })).toHaveValue(
      "15"
    );
    await expect(
      page.getByRole("switch", { name: "Limit to a date range", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.getByLabel("Starts date", { exact: true })).toHaveValue(
      "01/01/2099"
    );
    await expect(page.getByLabel("Ends date", { exact: true })).toHaveValue(
      "12/31/2099"
    );
    await expect(
      page
        .getByRole("group", { name: "Starts time", exact: true })
        .locator('input[type="hidden"]')
    ).toHaveValue("00:00");
    await expect(
      page
        .getByRole("group", { name: "Ends time", exact: true })
        .locator('input[type="hidden"]')
    ).toHaveValue("23:59");
    await expect(page.getByRole("textbox", { name: "Prompt" })).toContainText(
      PROMPT
    );
    const unsavedBar = page.locator('[data-slot="automation-unsaved-bar"]');
    await expect(unsavedBar).toHaveCount(0);
    await page.getByRole("textbox", { name: "Name" }).fill(AUTOMATION_NAME);
    await expect(unsavedBar).toBeVisible();
    await expect(unsavedBar).toHaveClass(/sticky/u);
    await expect(unsavedBar).toContainText("You have unsaved changes");

    await page.getByRole("radio", { name: /Run history/u }).click();
    await expect(leaveDialog).toBeVisible();
    await expect(
      leaveDialog.getByRole("heading", {
        name: "Save changes to this automation?",
        exact: true,
      })
    ).toBeVisible();
    await expect(leaveDialog).toContainText(
      "If you leave without saving, your changes will be lost."
    );
    await expect(leaveDialog).toHaveAttribute("data-size", "default");
    const [discardBox, cancelBox, saveBox] = await Promise.all([
      leaveDialog
        .getByRole("button", { name: "Discard", exact: true })
        .boundingBox(),
      leaveDialog
        .getByRole("button", { name: "Cancel", exact: true })
        .boundingBox(),
      leaveDialog
        .getByRole("button", { name: "Save", exact: true })
        .boundingBox(),
    ]);
    if (discardBox === null || cancelBox === null || saveBox === null) {
      throw new Error("the leave dialog has no footer button box");
    }
    expect(discardBox.x).toBeLessThan(cancelBox.x);
    expect(cancelBox.x).toBeLessThan(saveBox.x);
    await leaveDialog
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(leaveDialog).toHaveCount(0);
    await expect(page).toHaveURL(
      new RegExp(`/automations/${automationId}\\?tab=overview$`, "u")
    );
    await expect(unsavedBar).toBeVisible();

    const updateArrived = deferred();
    const updateReleased = deferred();
    const updateRoute = "**/api/rpc/automation/update";
    await page.route(updateRoute, async (route) => {
      updateArrived.resolve();
      await updateReleased.promise;
      await route.continue();
    });

    await page.getByRole("radio", { name: /Run history/u }).click();
    await expect(leaveDialog).toBeVisible();
    await leaveDialog
      .getByRole("button", { name: "Save", exact: true })
      .click();
    await updateArrived.promise;
    await page.waitForTimeout(300);
    await expect(leaveDialog).toBeVisible();
    await expect(
      leaveDialog.getByRole("button", { name: /Save/u })
    ).toBeDisabled();
    await expect(page).toHaveURL(
      new RegExp(`/automations/${automationId}\\?tab=overview$`, "u")
    );
    updateReleased.resolve();
    await expect(leaveDialog).toHaveCount(0);
    await expect(
      page.getByRole("radio", { name: /Run history/u })
    ).toHaveAttribute("aria-checked", "true");
    await page.unroute(updateRoute);
    await page.getByRole("radio", { name: "Overview", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: AUTOMATION_NAME, exact: true })
    ).toBeVisible();
    await expect(page.getByRole("radio", { name: "Overview" })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    // The saved prompt keeps a skill link as a tag when the Overview reads it
    // back. Restore the prompt before the run and delete checks.
    await promptBox.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" /");
    await page.getByRole("option", { name: "artifacts" }).click();
    await expect(promptBox).toContainText("skill:artifacts");
    await unsavedBar.getByRole("button", { name: "Save", exact: true }).click();
    await expect(unsavedBar).toHaveCount(0);
    await expect(promptBox).toContainText("skill:artifacts");
    await promptBox.fill(PROMPT);
    await expect(unsavedBar).toBeVisible();
    await unsavedBar.getByRole("button", { name: "Save", exact: true }).click();
    await expect(unsavedBar).toHaveCount(0);

    await page.getByRole("textbox", { name: "Name" }).fill("Discarded name");
    await expect(unsavedBar).toBeVisible();
    await page.getByRole("link", { name: "My automations" }).click();
    await expect(leaveDialog).toBeVisible();
    await leaveDialog
      .getByRole("button", { name: "Discard", exact: true })
      .click();
    await expect(page).toHaveURL(/\/automations$/u);
    await expect(
      page.getByRole("row").filter({ hasText: AUTOMATION_NAME }).first()
    ).toBeVisible();

    // 7. Run it now. The firing starts a run session and moves nothing else.
    const refreshedRow = page
      .getByRole("row")
      .filter({ hasText: PROMPT })
      .first();
    await refreshedRow
      .getByRole("button", { name: "Automation actions" })
      .click();
    await page.getByRole("menuitem", { name: "Run now" }).click();
    await expect(
      page.getByText("The automation is running.").first()
    ).toBeVisible();

    // 8. The sidebar grows an `Automations` group, with the run inside it.
    const folders = await waitForFolders(stack, 1);
    expect(folders[0]?.sessionCount).toBe(1);

    // A run is short, and the page opens it by address: wait until it settles so
    // this case reads a finished transcript. The live stream is covered by
    // `session-reconnect.e2e.ts`, not by an Automation case.
    await waitForSettledRun(stack, automationId);

    // A run that settles on its own is unread until the Operator reads it, so the
    // folder counts it. The status came from the run, not from this case.
    const settled = await readFolders(stack);
    const unread = settled.find(
      (row) => row.automation.id === automationId
    )?.unread;

    expect(unread).toBeGreaterThanOrEqual(1);

    const openedRow = page.getByRole("row").filter({ hasText: PROMPT }).first();
    await openedRow.getByText(PROMPT, { exact: true }).click();
    await expect(page).toHaveURL(
      new RegExp(`/automations/${automationId}$`, "u")
    );
    await expect(
      page.getByRole("heading", { name: AUTOMATION_NAME, exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("radio", { name: "Overview", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".island:visible")).toHaveCount(1);
    await page.getByRole("radio", { name: /Run history/u }).click();
    await expect(
      page.getByRole("radio", { name: /Run history/u })
    ).toHaveAttribute("aria-checked", "true");

    const runRow = page.getByRole("button", { name: SESSION_TITLE }).first();
    await expect(runRow).toBeVisible({ timeout: 30_000 });
    await expect(runRow).not.toHaveAttribute("aria-current", "true");
    await runRow.click();
    await expect(page).toHaveURL(/[?&]run=/u);
    await expect(page.locator(".island:visible")).toHaveCount(2);
    await expect(page.getByText(ANSWER)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(NOTICE_MARKER)).toBeVisible();

    await page.getByRole("radio", { name: "Overview" }).click();
    const overviewName = page.getByRole("textbox", { name: "Name" });
    await expect(overviewName).toHaveValue(AUTOMATION_NAME);
    await overviewName.fill("Draft name");
    const draftBar = page.locator('[data-slot="automation-unsaved-bar"]');
    await expect(draftBar).toBeVisible();
    await page.getByRole("radio", { name: /Run history/u }).click();
    await expect(leaveDialog).toBeVisible();
    await leaveDialog
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(leaveDialog).toHaveCount(0);
    await expect(overviewName).toHaveValue("Draft name");
    await expect(draftBar).toBeVisible();
    await draftBar.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue(
      AUTOMATION_NAME
    );
    await expect(draftBar).toHaveCount(0);

    // 10. The group header and folder follow the Bot/Project pattern, and the
    //     folder menu opens that Automation.
    await page.getByRole("link", { name: "My automations" }).click();
    await expect(page).toHaveURL(/\/automations$/u);
    await openSidebarSection(page, "Automations");
    const folderRow = sidebar
      .getByRole("button")
      .filter({ hasText: AUTOMATION_NAME })
      .first();
    await expect(folderRow).toBeVisible();

    // The group title has the New automation action, like the Bot and Project
    // headers.
    const newAutomation = sidebar.getByRole("button", {
      name: NEW_AUTOMATION,
      exact: true,
    });
    await expect(newAutomation).toBeVisible();
    await newAutomation.click();
    await expect(page).toHaveURL(/\/automations\/new$/u);
    await page
      .getByRole("button", { name: PAGE_TITLE, exact: true })
      .first()
      .click();
    await expect(page).toHaveURL(/\/automations$/u);

    // Expanding the folder shows the run as the same session row as under a Bot
    // or Project: status, title, and relative time.
    const currentFolderRow = sidebar
      .getByRole("button")
      .filter({ hasText: AUTOMATION_NAME })
      .first();
    await currentFolderRow.click();
    const sidebarRun = sidebar
      .getByRole("button", { name: SIDEBAR_SESSION_TITLE })
      .first();
    await expect(sidebarRun).toBeVisible({ timeout: 30_000 });
    await currentFolderRow.click();

    await currentFolderRow.hover();
    await sidebar.getByRole("button", { name: "Automation actions" }).click();
    const opened = page.getByRole("menuitem", { name: "Open automation" });
    await expect(opened).toBeVisible();
    await expect(page.getByRole("menuitem")).toHaveCount(1);
    await opened.click();

    await expect(page).toHaveURL(
      new RegExp(`/automations/${automationId}$`, "u")
    );
    await expect(
      page.getByRole("radio", { name: "Overview", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".island:visible")).toHaveCount(1);

    // 11. Delete the Automation: the row and its runs go, through the
    //     confirmation.
    await page.getByRole("link", { name: "My automations" }).click();
    await expect(page).toHaveURL(/\/automations$/u);
    const deletingRow = page
      .getByRole("row")
      .filter({ hasText: PROMPT })
      .first();
    await deletingRow
      .getByRole("button", { name: "Automation actions" })
      .click();
    await page.getByRole("menuitem", { name: "Delete automation" }).click();
    const confirm = page.getByRole("button", { name: "Delete", exact: true });
    await expect(confirm).toBeVisible({ timeout: 20_000 });
    await confirm.click();
    await expect(page.getByText("No automations yet")).toBeVisible({
      timeout: 20_000,
    });

    const afterDelete = await fetch(
      `${stack.apiUrl}/api/openapi/automations/${automationId}`,
      { headers: { authorization: `Bearer ${stack.token}` } }
    );
    expect(afterDelete.status).not.toBe(200);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("Automation: a sub-minute window keeps its bounds and drives the preview", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({
      scenario: {
        name: "automation-window",
        models: ["fake-fast"],
        rules: [
          { when: { stream: false }, answer: TITLE },
          { when: { stream: true }, answer: ANSWER },
        ],
      },
    });
    const startsAt = Date.parse("2099-01-01T00:00:30.500Z");
    const endsAt = Date.parse("2099-01-03T00:00:00.000Z");
    const createdResponse = await postRpc(stack, "automation/create", {
      botId: "default",
      model: { providerId: "fake", modelId: "fake-fast" },
      name: "Window precision check",
      prompt: "Window precision check.",
      recurrence: { type: "daily", at: "00:00", timeZone: "UTC" },
      startsAt,
      endsAt,
    });
    const created = createdResponse.json as {
      json?: { automation?: { id?: string } };
    };
    const automationId = created.json?.automation?.id;

    if (automationId === undefined) {
      throw new Error("the API refused the sub-minute window Automation");
    }

    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();
    await page.goto(
      new URL(
        `/automations/${automationId}?tab=overview`,
        stack.loginUrl
      ).toString()
    );
    await expect(page.getByRole("radio", { name: "Overview" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await expect(page.getByLabel("Starts date", { exact: true })).toBeVisible();

    const nextDue = Date.parse("2099-01-02T00:00:00Z");
    const nextDay = new Intl.DateTimeFormat("en-US", {
      day: "numeric",
      month: "short",
      weekday: "short",
    }).format(nextDue);
    const nextClock = new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
    }).format(nextDue);
    await expect(page.getByText(/Next run/u).first()).toContainText(
      `${nextDay} ${nextClock}`
    );

    await page
      .getByRole("textbox", { name: "Name" })
      .fill("Window precision check edited");
    const unsavedBar = page.locator('[data-slot="automation-unsaved-bar"]');
    await expect(unsavedBar).toBeVisible();
    await unsavedBar.getByRole("button", { name: "Save", exact: true }).click();
    await expect(unsavedBar).toHaveCount(0);

    const afterSave = await fetch(
      `${stack.apiUrl}/api/openapi/automations/${automationId}`,
      { headers: { authorization: `Bearer ${stack.token}` } }
    );
    const saved = (await afterSave.json()) as {
      automation?: {
        endsAt?: number | null;
        name?: string | null;
        startsAt?: number | null;
      };
    };

    expect({
      endsAt: saved.automation?.endsAt,
      name: saved.automation?.name,
      startsAt: saved.automation?.startsAt,
    }).toStrictEqual({
      endsAt,
      name: "Window precision check edited",
      startsAt,
    });

    await commitDate(
      page.getByLabel("Ends date", { exact: true }),
      "01/01/2098"
    );
    const windowHintRow = page
      .getByText("Both ends count. Leave a field empty to skip that bound.", {
        exact: true,
      })
      .locator("xpath=..");
    await expect(
      windowHintRow.getByText(
        "Check the dates. The end cannot be before the start."
      )
    ).toBeVisible();
    await expect(windowHintRow).toHaveCSS("justify-content", "space-between");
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
