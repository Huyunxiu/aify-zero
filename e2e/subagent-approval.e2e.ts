/**
 * A Subagent that asks for approval: the whole stack, through the browser.
 *
 * The child calls a Tool of an MCP server that does not auto-approve, so the
 * run parks in `wait_review` instead of failing. Two surfaces can answer it —
 * the bar above the Background Dock, and the same decision inside the Subagent
 * View — and the case proves that one click carries the work through to the
 * Completion Notice.
 *
 * Only an MCP Tool can ask: no built-in Tool asks under any policy. The harness
 * gives the Default Bot one stdio server whose Tool carries no annotation, and
 * the scene points the child's rule at that Tool.
 *
 * The case runs twice, once per colour scheme: the bar is a new surface, and a
 * change to it must read in both.
 */
import { fileURLToPath } from "node:url";

import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

import { addDefaultBotMcpServer, PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";

/** The Composer's accessible name is its own placeholder text. */
const COMPOSER_NAME = "What would you like to know?";

const MESSAGE = "Delegate a guarded task";

/** The parent answers at once; the child is the one that must wait. */
const FIRST_ANSWER = "Started AGENT-1. It will ask before it acts.";

/** The report the child writes after the decision. */
const REPORT = "The record is destroyed.";

/** The name the bar gives the real Tool: `server · tool`. */
const TOOL_LABEL = "guard · destroy";

/** The child's system prompt carries this line; the parent's does not. */
const SUBAGENT_PROMPT = "launched by a parent agent";

const MCP_FIXTURE = fileURLToPath(
  new URL("fixtures/approval-mcp.mjs", import.meta.url)
);

/** Create the project and the session the case runs in. */
const openSession = async (page: Page, stack: Stack): Promise<void> => {
  await page.goto(stack.loginUrl);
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
};

/** Send one message from the Composer. */
const send = async (page: Page, text: string): Promise<void> => {
  const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
  await composer.click();
  await page.keyboard.type(text);
  const button = page.getByRole("button", { name: "Send" });
  await expect(button).toBeEnabled();
  await button.click();
};

/**
 * One full scene: a parked child, answered from the bar.
 *
 * @param scheme - The colour scheme the whole scene runs in.
 */
const runScene = async (
  page: Page,
  scheme: "light" | "dark"
): Promise<Stack> => {
  const stack = await startStack({ scenario: "subagent-approval" });
  await page.emulateMedia({ colorScheme: scheme });

  await addDefaultBotMcpServer({
    apiUrl: stack.apiUrl,
    token: stack.token,
    server: {
      id: "guard-mcp",
      name: "guard",
      command: process.execPath,
      args: [MCP_FIXTURE],
    },
  });

  await openSession(page, stack);
  await send(page, MESSAGE);

  // 1. The bar appears and names the child, the real Tool, and both actions.
  const bar = page.getByRole("list", { name: "Subagent approvals" });
  await expect(bar).toBeVisible();
  await expect(bar).toContainText("AGENT-1");
  await expect(bar).toContainText(TOOL_LABEL);
  await expect(bar.getByRole("button", { name: "Approve" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Deny" })).toBeVisible();

  // 2. The child waits; the parent has answered and no notice exists, so nothing
  //    on the page says the child finished.
  await expect(page.getByText(FIRST_ANSWER)).toBeVisible();
  await expect(
    page.getByRole("note", { name: "Subagent finished" })
  ).toHaveCount(0);

  // 3. The input stays behind its control until the reader opens it, then shows
  //    the exact arguments that the Tool will receive.
  await expect(bar).not.toContainText("record-1");
  await bar.getByRole("button", { name: "Input" }).click();
  await expect(bar).toContainText("record-1");

  // 4. The dock's chip marks the waiting child in words, not only in colour.
  await expect(
    page.getByRole("button", { name: /waiting for approval/u })
  ).toBeVisible();

  // 5. Approve from the bar. The child runs the Tool and reports.
  await bar.getByRole("button", { name: "Approve" }).click();

  const notice = page.getByRole("note", { name: "Subagent finished" });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText(REPORT);

  // 6. The bar is gone: no decision is open any more.
  await expect(bar).toHaveCount(0);

  // 7. The wakeup turn answers, so the parent read the report.
  await expect(
    page.getByText("AGENT-1 says the record is destroyed.")
  ).toBeVisible();

  // 8. The requests prove the child ran two turns of its own: the one that asked,
  //    and the one that executed the approved call.
  expect(
    stack.fake.requests.filter((request) =>
      JSON.stringify(request.body).includes(SUBAGENT_PROMPT)
    )
  ).toHaveLength(2);

  return stack;
};

for (const scheme of ["light", "dark"] as const) {
  test(`Subagent approval in ${scheme} mode: the child parks → the bar answers it → the parent wakes`, async ({
    page,
  }) => {
    let stack: Stack | undefined;
    let failed = false;

    try {
      stack = await runScene(page, scheme);
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await stack?.stop({
        keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
      });
    }
  });
}

/**
 * One decision, two surfaces: an answer given in the bar must reach the
 * Subagent View at once.
 *
 * The View draws its own Approve and Deny for the same held call. It reads the
 * child's record, and the record changes only when the answer lands — so a view
 * that kept its buttons live would let a second click answer a call that no
 * longer waits.
 */
/**
 * The Subagent View's own controls decide the call.
 *
 * A reader who opens the child's record before the decision uses the buttons in
 * the record itself. This case proves that path: the answer leaves the view, the
 * child runs the Tool, and the bar above the composer loses the row it showed.
 */
test("Subagent approval: the Subagent View answers the call itself", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "subagent-approval" });
    await addDefaultBotMcpServer({
      apiUrl: stack.apiUrl,
      token: stack.token,
      server: {
        id: "guard-mcp",
        name: "guard",
        command: process.execPath,
        args: [MCP_FIXTURE],
      },
    });
    await openSession(page, stack);
    await send(page, MESSAGE);

    const bar = page.getByRole("list", { name: "Subagent approvals" });
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: "AGENT-1" }).click();

    const view = page.getByRole("tabpanel");
    await expect(view).toBeVisible();

    // The record's own buttons take the decision; the bar follows.
    await view.getByRole("button", { name: "Approve" }).click();

    const notice = page.getByRole("note", { name: "Subagent finished" });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(REPORT);
    await expect(bar).toHaveCount(0);
    await expect(view.getByRole("button", { name: "Approve" })).toHaveCount(0);

    // The child has no Composer and no fork action, however it is drawn.
    await expect(view.getByRole("textbox")).toHaveCount(0);
    await expect(view.getByRole("button", { name: "Fork" })).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("Subagent approval: the bar answers what the Subagent View shows", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "subagent-approval" });
    await addDefaultBotMcpServer({
      apiUrl: stack.apiUrl,
      token: stack.token,
      server: {
        id: "guard-mcp",
        name: "guard",
        command: process.execPath,
        args: [MCP_FIXTURE],
      },
    });
    await openSession(page, stack);
    await send(page, MESSAGE);

    const bar = page.getByRole("list", { name: "Subagent approvals" });
    await expect(bar).toBeVisible();

    // The bar's name opens the child's record in the session panel.
    await bar.getByRole("button", { name: "AGENT-1" }).click();

    // The tab takes the child's own name as its label, so the panel role is
    // what names the surface here.
    const view = page.getByRole("tabpanel");
    await expect(view).toBeVisible();
    await expect(view.getByRole("button", { name: "Approve" })).toBeVisible();

    // The bar takes the decision; the view must lose its own buttons.
    await bar.getByRole("button", { name: "Approve" }).click();

    await expect(
      page.getByRole("note", { name: "Subagent finished" })
    ).toBeVisible();
    await expect(view.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await expect(bar).toHaveCount(0);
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
 * A Tool input too long to read whole.
 *
 * The bar takes the input as text, cut at a fixed limit. This case proves the
 * cut in the browser: the reader opens `Input`, sees the front of the arguments
 * and a sentence that says there is more, and the tail never reaches the page.
 * A bar that carried the input whole would pass every other case here.
 */
test("Subagent approval: a long Tool input arrives cut, and says so", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "subagent-approval-long-input" });
    await addDefaultBotMcpServer({
      apiUrl: stack.apiUrl,
      token: stack.token,
      server: {
        id: "guard-mcp",
        name: "guard",
        command: process.execPath,
        args: [MCP_FIXTURE],
      },
    });
    await openSession(page, stack);
    await send(page, MESSAGE);

    const bar = page.getByRole("list", { name: "Subagent approvals" });
    await expect(bar).toBeVisible();

    // Closed, the control draws no payload and no sentence about one.
    await expect(bar).not.toContainText("Long input, cut for reading.");
    await bar.getByRole("button", { name: "Input" }).click();

    await expect(bar).toContainText("Long input, cut for reading.");
    await expect(bar).toContainText("record-1");
    // The last 18 characters of the argument are past the limit: the bar must
    // not carry them, or the event did too.
    await expect(bar).not.toContainText("END-OF-LONG-INPUT");
    await expect(bar).toContainText("…");

    // The decision still works from the cut view.
    await bar.getByRole("button", { name: "Approve" }).click();
    await expect(
      page.getByRole("note", { name: "Subagent finished" })
    ).toBeVisible();
    await expect(bar).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
