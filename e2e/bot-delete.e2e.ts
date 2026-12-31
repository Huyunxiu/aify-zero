/**
 * Bot delete: after a Bot is deleted, no mounted observer requests the deleted
 * Bot or its Sessions, and the page shows no error Toast or console error.
 */
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

const COMPOSER_NAME = "What would you like to know?";

type RecordedRpc = {
  readonly url: string;
  readonly body: string | null;
};

type DeleteWatcher = {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly botGet404s: string[];
  readonly badResponsesAfterConfirm: string[];
  readonly rpcAfterConfirm: RecordedRpc[];
  readonly botListAfterDeletedFrame: number[];
  arm(): void;
  waitForDeletedEvent(): Promise<void>;
};

/** Capture the console, the deleted event, and the RPC traffic after confirm. */
function watchBotDelete(page: Page): DeleteWatcher {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const botGet404s: string[] = [];
  const badResponsesAfterConfirm: string[] = [];
  const rpcAfterConfirm: RecordedRpc[] = [];
  const botListAfterDeletedFrame: number[] = [];
  let deleteConfirmed = false;
  let deletedFrameSeen = false;

  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    pageErrors.push(String(error));
  });
  page.on("response", (response) => {
    if (
      response.status() === 404 &&
      response.url().endsWith("/api/rpc/bot/get")
    ) {
      botGet404s.push(`${response.status()} ${response.url()}`);
    }
    if (deletedFrameSeen && response.url().endsWith("/api/rpc/bot/list")) {
      botListAfterDeletedFrame.push(response.status());
    }
    if (deleteConfirmed && response.status() >= 400) {
      badResponsesAfterConfirm.push(
        `${String(response.status())} ${response.url()}`
      );
    }
  });
  page.on("request", (request) => {
    if (deleteConfirmed && request.url().includes("/api/rpc/")) {
      rpcAfterConfirm.push({
        url: request.url(),
        body: request.postData(),
      });
    }
  });
  page.on("websocket", (socket) => {
    socket.on("framereceived", (frame) => {
      const payload =
        typeof frame.payload === "string"
          ? frame.payload
          : Buffer.from(frame.payload).toString("utf-8");
      if (payload.includes("bots.changed") && payload.includes("deleted")) {
        deletedFrameSeen = true;
      }
    });
  });

  return {
    consoleErrors,
    pageErrors,
    botGet404s,
    badResponsesAfterConfirm,
    rpcAfterConfirm,
    botListAfterDeletedFrame,
    arm() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
      botGet404s.length = 0;
      badResponsesAfterConfirm.length = 0;
      rpcAfterConfirm.length = 0;
      botListAfterDeletedFrame.length = 0;
      deleteConfirmed = true;
    },
    async waitForDeletedEvent() {
      await expect.poll(() => deletedFrameSeen).toBe(true);
      await expect
        .poll(() => botListAfterDeletedFrame.length)
        .toBeGreaterThan(0);
      expect(botListAfterDeletedFrame.every((status) => status === 200)).toBe(
        true
      );
    },
  };
}

async function expectClean(
  page: Page,
  watcher: DeleteWatcher,
  deletedIds: readonly string[]
): Promise<void> {
  await expect(page.getByText("Request failed", { exact: true })).toHaveCount(
    0
  );
  await expect(
    page.getByText("The requested Bot was not found.", { exact: true })
  ).toHaveCount(0);
  const removedReads = [
    "/api/rpc/bot/get",
    "/api/rpc/session/getSession",
    "/api/rpc/session/listSessionTranscript",
    "/api/rpc/session/listSessionResources",
    "/api/rpc/session/streamSessionEvents",
  ];
  const staleReads = watcher.rpcAfterConfirm.filter(
    (rpc) =>
      removedReads.some((path) => rpc.url.endsWith(path)) &&
      deletedIds.some((id) => id !== "" && rpc.body?.includes(id) === true)
  );
  expect(staleReads).toStrictEqual([]);
  expect(watcher.badResponsesAfterConfirm).toStrictEqual([]);
  expect(watcher.botGet404s).toStrictEqual([]);
  expect(watcher.consoleErrors).toStrictEqual([]);
  expect(watcher.pageErrors).toStrictEqual([]);
}

async function createBot(page: Page, name: string): Promise<string> {
  await page.getByRole("button", { name: "New Bot", exact: true }).click();
  const dialog = page
    .getByRole("dialog")
    .filter({
      has: page.getByRole("heading", { name: "New Bot", exact: true }),
    })
    .last();
  await expect(
    dialog.getByRole("heading", { name: "New Bot", exact: true })
  ).toBeVisible();
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create Bot", exact: true }).click();
  await page.waitForURL(/\/bots\/[^/]+\/settings\/general$/u);
  const match = /\/bots\/([^/]+)\//u.exec(page.url());
  return decodeURIComponent(match?.[1] ?? "");
}

function botRow(page: Page, name: string) {
  return page
    .locator('[data-sidebar="menu-item"]')
    .filter({ has: page.getByText(name, { exact: true }) })
    .filter({
      has: page.getByRole("button", { name: "Bot actions", exact: true }),
    })
    .first();
}

async function openNewSessionForBot(page: Page, name: string): Promise<void> {
  const row = botRow(page, name);
  await expect(row).toBeVisible();
  await row.hover();
  await row
    .getByRole("button", { name: "New session with this Bot", exact: true })
    .click();
  await page.waitForURL(/\/sessions\/[^/?]+\?.*botId=/u);
}

async function sendMessageAndSettle(page: Page): Promise<void> {
  const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
  await composer.click();
  await page.keyboard.type("Create a session for the Bot delete check");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page
    .locator('[data-slot="assistant-message"][data-turn-status="done"]')
    .first()
    .waitFor({ timeout: 30_000 });
}

async function openBotSettingsFromSidebar(
  page: Page,
  name: string
): Promise<void> {
  const row = botRow(page, name);
  await expect(row).toBeVisible();
  await row.hover();
  await row.getByRole("button", { name: "Bot actions", exact: true }).click();
  const menu = page.locator('[data-part="menu"]:visible').last();
  await expect(menu).toBeVisible();
  await menu.getByText("Configure", { exact: true }).click();
  await page.waitForURL(/\/bots\/[^/]+\/settings\/general$/u);
  await expect(
    page.getByRole("button", { name: "Back to app", exact: true })
  ).toBeVisible();
}

async function confirmDelete(
  page: Page,
  watcher: DeleteWatcher,
  trigger: () => Promise<void>
): Promise<void> {
  await trigger();
  const alert = page.getByRole("alertdialog").last();
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("Delete Bot");
  watcher.arm();
  await alert.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(alert).toBeHidden({ timeout: 15_000 });
}

async function deleteBotFromSidebar(
  page: Page,
  watcher: DeleteWatcher,
  name: string
): Promise<void> {
  await confirmDelete(page, watcher, async () => {
    const row = botRow(page, name);
    await row.hover();
    await row.getByRole("button", { name: "Bot actions", exact: true }).click();
    const menu = page.locator('[data-part="menu"]:visible').last();
    await expect(menu).toBeVisible();
    await menu.getByText("Delete", { exact: true }).click();
  });
}

async function deleteBotFromSettings(
  page: Page,
  watcher: DeleteWatcher
): Promise<void> {
  await confirmDelete(page, watcher, async () => {
    const item = page
      .locator('[data-slot="item"]')
      .filter({ hasText: "Delete Bot" })
      .first();
    await item.getByRole("button", { name: "Delete", exact: true }).click();
  });
}

test("Bot delete: removing the open Bot from settings leaves no 404 refetch or error Toast", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const watcher = watchBotDelete(page);

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    const botId = await createBot(page, "Delete me");
    await deleteBotFromSettings(page, watcher);
    await page.waitForURL(/\/sessions(?:\?|$)/u);
    await expect(
      page.getByText("Start a session", { exact: true })
    ).toBeVisible();
    await expect(page.getByText("Delete me", { exact: true })).toHaveCount(0);
    await watcher.waitForDeletedEvent();
    await expectClean(page, watcher, [botId]);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("Bot delete: removing a Bot with an idle Session from settings leaves no deleted-Session reads", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const watcher = watchBotDelete(page);

  try {
    stack = await startStack({ scenario: "slow-answer" });
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    const botId = await createBot(page, "Delete with session");
    await page
      .getByRole("button", { name: "Back to app", exact: true })
      .click();
    await page.waitForURL(/\/sessions(?:\?|$)/u);
    await openNewSessionForBot(page, "Delete with session");
    await sendMessageAndSettle(page);
    const sessionId = /\/sessions\/([^/?]+)/u.exec(page.url())?.[1] ?? "";
    await expect(botRow(page, "Delete with session")).toBeVisible();

    await openBotSettingsFromSidebar(page, "Delete with session");
    await deleteBotFromSettings(page, watcher);
    await page.waitForURL(/\/sessions(?:\?|$)/u);
    await expect(
      page.getByText("Start a session", { exact: true })
    ).toBeVisible();
    await expect(botRow(page, "Delete with session")).toHaveCount(0);
    await watcher.waitForDeletedEvent();
    await expectClean(page, watcher, [botId, sessionId]);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("Bot delete: removing a Bot from the sidebar while its idle Session is hidden behind Capabilities stays clean", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const watcher = watchBotDelete(page);

  try {
    stack = await startStack({ scenario: "slow-answer" });
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    const botId = await createBot(page, "Hidden session Bot");
    await page
      .getByRole("button", { name: "Back to app", exact: true })
      .click();
    await page.waitForURL(/\/sessions(?:\?|$)/u);
    await openNewSessionForBot(page, "Hidden session Bot");
    await sendMessageAndSettle(page);
    const sessionId = /\/sessions\/([^/?]+)/u.exec(page.url())?.[1] ?? "";

    await page
      .getByRole("button", { name: "Capabilities", exact: true })
      .click();
    // The Capabilities Page owns `/capabilities` and opens its default section
    // (Plugins); wait for that section instead of a hard-coded old tab.
    await expect(
      page.getByRole("heading", { name: "Capabilities", level: 1 })
    ).toBeVisible();
    await page.waitForURL(/\/capabilities\/plugins$/u);
    // The Session Host stays mounted, hidden behind Capabilities.
    await expect(page.locator(`[aria-label="${COMPOSER_NAME}"]`)).toHaveCount(
      1
    );

    await deleteBotFromSidebar(page, watcher, "Hidden session Bot");
    await expect(page).toHaveURL(/\/capabilities\/plugins$/u);
    await expect(botRow(page, "Hidden session Bot")).toHaveCount(0);
    await watcher.waitForDeletedEvent();
    await expectClean(page, watcher, [botId, sessionId]);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("Bot delete: removing a Bot from the sidebar while its draft Session is hidden behind Capabilities stays clean", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const watcher = watchBotDelete(page);

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(
      page.getByRole("button", { name: "New Session", exact: true })
    ).toBeVisible();

    const botId = await createBot(page, "Hidden draft Bot");
    await page
      .getByRole("button", { name: "Back to app", exact: true })
      .click();
    await page.waitForURL(/\/sessions(?:\?|$)/u);
    await openNewSessionForBot(page, "Hidden draft Bot");

    await page
      .getByRole("button", { name: "Capabilities", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Capabilities", level: 1 })
    ).toBeVisible();
    await page.waitForURL(/\/capabilities\/plugins$/u);
    await expect(page.locator(`[aria-label="${COMPOSER_NAME}"]`)).toHaveCount(
      1
    );

    await deleteBotFromSidebar(page, watcher, "Hidden draft Bot");
    await expect(page).toHaveURL(/\/capabilities\/plugins$/u);
    await expect(botRow(page, "Hidden draft Bot")).toHaveCount(0);
    await watcher.waitForDeletedEvent();
    await expectClean(page, watcher, [botId]);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
