/**
 * Side Session: a side question beside a running host, and what happens after.
 *
 * The spec asks for a browser proof of the whole story: `/btw` while the host is
 * still running, the side record in the panel, the same tab after a reload, a
 * notification-style address that redirects to the host, and Promote turning the
 * side session into an ordinary one. Both themes must show the same flow.
 */
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import type { Scenario } from "@workspace/agent/testing";

import { startStack, waitFor } from "./harness";
import type { Stack } from "./harness";
import { rpcClient } from "./outbox-helpers";
import { openSidebarSection } from "./sidebar";

/** The Composer is reachable by its own placeholder (`composer/editor.tsx`). */
const COMPOSER_NAME = "What would you like to know?";

const PROJECT_NAME = "E2E side session project";

const HOST_MESSAGE = "Explain the release process";
const HOST_ANSWER = "Host answer.";

const SIDE_QUESTION = "What does the changelog say?";
const SIDE_ANSWER = "Side answer.";

/**
 * One slow host answer and one faster side answer.
 *
 * The host must still be streaming when `/btw` is submitted, so its first chunk
 * waits long enough for a person to type. Titles ask without a stream and take
 * their own rules.
 */
const SCENARIO: Scenario = {
  models: ["fake-fast"],
  name: "side-session-e2e",
  rules: [
    { answer: "Release notes", when: { stream: false } },
    {
      answer: HOST_ANSWER,
      slow: { chunkMs: 300, firstChunkMs: 4000 },
      when: { stream: true },
    },
    { answer: "Changelog", when: { stream: false } },
    {
      answer: SIDE_ANSWER,
      slow: { chunkMs: 100, firstChunkMs: 400 },
      when: { stream: true },
    },
    { answer: "Spare answer." },
  ],
};

/** Create a project and a session; return the field that accepts text. */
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

/** The theme is read from storage before the first paint. */
async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.addInitScript((value) => {
    localStorage.setItem("theme", value);
  }, theme);
}

/**
 * Ask `/btw` through the command menu, so the run starts from a real selection.
 *
 * The panel opens on the new Side Session and the address names it.
 */
async function askBtw(page: Page, composer: Locator): Promise<void> {
  await composer.click();
  await page.keyboard.type("/");
  await page.keyboard.type("btw");
  await page.keyboard.press("Enter");
  await page.keyboard.type(SIDE_QUESTION);
  await page.keyboard.press("Enter");
}

test.describe("a Side Session in the browser", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`${theme}: /btw beside a running host, reload, deep link, promote`, async ({
      page,
    }) => {
      let stack: Stack | undefined;
      let failed = false;

      try {
        await setTheme(page, theme);
        stack = await startStack({ scenario: SCENARIO });
        const live = stack;
        const composer = await openSession(page, live);

        // 1. The host run starts and is still streaming when `/btw` goes in.
        await composer.click();
        await page.keyboard.type(HOST_MESSAGE);
        await page.getByRole("button", { name: "Send" }).click();
        await expect(page.getByText(HOST_ANSWER)).toHaveCount(0);

        await askBtw(page, composer);

        // 2. The side question lands in the panel, not in the host transcript.
        await expect(page.getByText(SIDE_QUESTION)).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Promote" })
        ).toBeVisible();
        await expect(page.getByText(SIDE_ANSWER)).toBeVisible({
          timeout: 30_000,
        });

        // 3. The host answer still arrives in its own transcript.
        await expect(page.getByText(HOST_ANSWER)).toBeVisible({
          timeout: 30_000,
        });

        // 4. The address names the side session; a reload returns to the same tab.
        const sideUrl = new URL(page.url());
        const sideId = sideUrl.searchParams.get("side");
        const hostPath = sideUrl.pathname;
        expect(sideId).not.toBeNull();
        if (sideId === null) {
          throw new Error("the address names no side session");
        }

        await page.reload();
        await expect(page.getByText(SIDE_QUESTION)).toBeVisible();
        expect(new URL(page.url()).searchParams.get("side")).toBe(sideId);

        // 5. A viewed, settled side session is read: its notice would not fire.
        await waitFor(async () => {
          const { session } = await rpcClient(live).session.getSession({
            sessionId: sideId,
          });
          return session?.status === "idle" ? session : undefined;
        }, "the side session to be marked read");

        // 6. A notification-style address for the side rows lands on the host.
        const { origin } = new URL(live.loginUrl);
        await page.goto(`${origin}/sessions/${sideId}`);
        await expect(page).toHaveURL(new RegExp(`side=${sideId}`, "u"));
        expect(new URL(page.url()).pathname).toBe(hostPath);
        await expect(page.getByText(SIDE_QUESTION)).toBeVisible();

        // 7. Promote makes it a top-level session and the history comes along.
        await page.getByRole("button", { name: "Promote" }).click();
        await expect(page).toHaveURL(new RegExp(`/sessions/${sideId}$`, "u"));
        await expect(page.getByText(SIDE_QUESTION)).toBeVisible();
        await expect(page.getByRole("button", { name: "Promote" })).toHaveCount(
          0
        );

        const promoted = await waitFor(async () => {
          const { sessions } = await rpcClient(live).session.listSessions({
            direction: "desc",
          });
          return sessions.find((session) => session.id === sideId);
        }, "the promoted session in the main list");
        expect(promoted.kind).toBe("main");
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
});
