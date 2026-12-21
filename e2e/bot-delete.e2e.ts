/**
 * Bot delete: removing the open Bot leaves its settings route before the cache
 * removes the Bot, so no observer requests the deleted Bot or shows an error.
 */
import { expect, test } from "@playwright/test";

import { startStack } from "./harness";
import type { Stack } from "./harness";

test("Bot delete: removing the open Bot leaves no 404 refetch or error Toast", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const consoleErrors: string[] = [];
  const botGet404s: string[] = [];
  const botGetRequestsAfterDelete: string[] = [];
  const botListResponsesAfterDeletedFrame: number[] = [];
  let deleteConfirmed = false;
  let deletedFrameSeen = false;

  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => {
    consoleErrors.push(String(error));
  });
  page.on("response", (response) => {
    if (
      response.status() === 404 &&
      response.url().endsWith("/api/rpc/bot/get")
    ) {
      botGet404s.push(`${response.status()} ${response.url()}`);
    }
    if (deletedFrameSeen && response.url().endsWith("/api/rpc/bot/list")) {
      botListResponsesAfterDeletedFrame.push(response.status());
    }
  });
  page.on("request", (request) => {
    if (deleteConfirmed && request.url().endsWith("/api/rpc/bot/get")) {
      botGetRequestsAfterDelete.push(request.url());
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

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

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
    await dialog.getByLabel("Name", { exact: true }).fill("Delete me");
    await dialog
      .getByRole("button", { name: "Create Bot", exact: true })
      .click();
    await page.waitForURL(/\/bots\/[^/]+\/settings\/general$/u);

    const deleteItem = page
      .locator('[data-slot="item"]')
      .filter({ hasText: "Delete Bot" })
      .first();
    await deleteItem
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    const alert = page.getByRole("alertdialog").last();
    await expect(alert).toBeVisible();
    deleteConfirmed = true;
    await alert.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(alert).toBeHidden({ timeout: 15_000 });
    await page.waitForURL(/\/sessions(?:\?|$)/u);
    await expect(
      page.getByText("Start a session", { exact: true })
    ).toBeVisible();
    await expect(page.getByText("Delete me", { exact: true })).toHaveCount(0);

    // The deleted event must arrive, and its Bot list query must finish.
    // A refetch of the deleted Bot would issue a bot/get request here.
    await expect.poll(() => deletedFrameSeen).toBe(true);
    await expect
      .poll(() => botListResponsesAfterDeletedFrame.length)
      .toBeGreaterThan(0);
    expect(
      botListResponsesAfterDeletedFrame.every((status) => status === 200)
    ).toBe(true);
    await expect(page.getByText("Request failed", { exact: true })).toHaveCount(
      0
    );
    await expect(
      page.getByText("The requested Bot was not found.", { exact: true })
    ).toHaveCount(0);
    expect(botGetRequestsAfterDelete).toStrictEqual([]);
    expect(botGet404s).toStrictEqual([]);
    expect(consoleErrors).toStrictEqual([]);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
