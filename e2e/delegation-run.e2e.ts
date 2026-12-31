import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";
/**
 * A Delegated Bot runs, and every parent surface names the Bot that did the work.
 *
 * The scene needs two Bots: the parent session's Bot, and the one it delegates to.
 * The second Bot only exists after the stack is up, so the rule that names its id
 * is patched in place before the page sends anything: the running provider reads
 * the same rules array, and no request has happened yet.
 *
 * The assertions are on what a reader sees, plus one API read the screen cannot
 * show: the session list holds main sessions only, while the dock reports a
 * running subagent, so the child exists and stays out of the sidebar.
 */
import { loadScenario } from "@workspace/agent/testing";

import { PROJECT_NAME, postRpc, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

/** The composer takes its accessible name from its own placeholder. */
const COMPOSER_NAME = "What would you like to know?";

/** The placeholder the scenario file uses for the Bot it cannot know yet. */
const PLACEHOLDER = "TARGET_BOT_ID";

const TARGET_NAME = "Reviewer";
const TARGET_INSTRUCTIONS = "You are the documentation specialist.";

const MESSAGE = "Ask the reviewer which file holds the answer";

/** The parent's second answer: the run continued after the tool returned. */
const FIRST_ANSWER = "Reviewer answered in notes.md.";

/** The notice block's label (`subagentNotice.marker`). */
const NOTICE_MARKER = "Subagent finished";

/** What the notice and `list-agents` call a Delegated Bot. */
const ROLE = `delegated Bot ${TARGET_NAME}`;

/** A 1×1 transparent PNG: enough for the magic-byte check, small enough to inline. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
);

/** The RPC transport wraps every result in a `json` field. */
const resultOf = (response: { json: unknown }): unknown =>
  (response.json as { json?: unknown }).json;

test("a Delegated Bot runs under the parent Bot and keeps out of the sidebar", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const avatarDir = mkdtempSync(path.join(tmpdir(), "aify-delegated-"));
  const avatarFile = path.join(avatarDir, "avatar.png");
  writeFileSync(avatarFile, PNG);

  try {
    const script = await loadScenario("delegated-bot");
    stack = await startStack({ scenario: script });
    const scene = stack;

    // 1. The Bot the parent delegates to. The server makes the id, so the scene
    //    writes it into the rule that has to name it.
    const created = await postRpc(scene, "bot/create", {
      name: TARGET_NAME,
      description: "Answers documentation questions",
      instructions: TARGET_INSTRUCTIONS,
      defaultModel: { providerId: "fake", modelId: "fake-fast" },
      toolGroups: {
        files: false,
        shell: false,
        web: false,
        jobs: false,
        timers: false,
        subagent: false,
      },
    });
    const targetId = (
      resultOf(created) as { bot?: { id?: string } } | undefined
    )?.bot?.id;
    expect(targetId, "the second Bot was not created").toBeTruthy();

    const delegationArgs = script.rules[1]?.toolCall?.args;
    if (delegationArgs?.bot_id !== PLACEHOLDER) {
      throw new Error(
        "delegated-bot.json must name its target Bot with the placeholder id"
      );
    }
    delegationArgs.bot_id = targetId;

    // 2. The parent Bot may start it: `selected`, with the new Bot checked.
    const listed = await postRpc(scene, "bot/list", {});
    const bots =
      (
        resultOf(listed) as
          | { bots?: { id: string; name: string }[] }
          | undefined
      )?.bots ?? [];
    const parent = bots.find((bot) => bot.id !== targetId);
    expect(parent, "the parent Bot is missing").toBeTruthy();
    const updated = await postRpc(scene, "bot/update", {
      botId: parent?.id,
      delegation: { mode: "selected", botIds: [targetId] },
    });
    expect(updated.status, "the delegation policy was not saved").toBe(200);

    // 3. The Bot wears an avatar: every surface that names it draws the image.
    //    The first load redeems the Sign-in Link in the page; wait for the
    //    signed-in app before a second full load, or that load meets the gate.
    await page.goto(scene.loginUrl);
    await expect(page.getByText("New Session", { exact: true })).toBeVisible();
    await page.goto(
      new URL(`/bots/${String(targetId)}/settings/general`, scene.loginUrl).href
    );
    await page.getByLabel("Upload image").setInputFiles(avatarFile);
    await expect(
      page.locator(`img[alt="${TARGET_NAME}"]`).first()
    ).toBeVisible();

    // 4. A session in a project, the way a reader starts one. The settings page
    //    is a route of its own, so the scene returns to the app first.
    await page.goto(new URL("/", scene.loginUrl).href);
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();
    await openSidebarSection(page, "Projects");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByPlaceholder("My project").fill(PROJECT_NAME);
    await page
      .getByPlaceholder("/Users/me/code/my-project")
      .fill(scene.projectDir);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByText(PROJECT_NAME)).toBeVisible();
    await page.getByText(PROJECT_NAME).first().hover();
    await page
      .getByRole("button", { name: "New session in this project" })
      .click();

    // 5. Send the message. The parent delegates, the child answers, the parent
    //    reports back: the card names the Bot that ran.
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type(MESSAGE);
    const send = page.getByRole("button", { name: "Send" });
    await expect(send).toBeEnabled();
    await send.click();

    const surfaced = page.locator('[data-slot="surfaced-subagent"]');
    await expect(surfaced).toBeVisible();
    await expect(surfaced).toContainText(TARGET_NAME);
    await expect(surfaced).toHaveAccessibleName(new RegExp(TARGET_NAME, "u"));
    await expect(surfaced.locator(`img[alt="${TARGET_NAME}"]`)).toHaveCount(1);
    await expect(page.getByText(FIRST_ANSWER)).toBeVisible();

    // 6. The child exists (the dock counts it) and the session list does not
    //    hold it: every row is a main session, and there is exactly one.
    const dockChip = page.getByRole("button", { name: "1 subagent" });
    await expect(dockChip).toBeVisible();
    const rows =
      (
        resultOf(
          await postRpc(scene, "session/listSessions", { direction: "desc" })
        ) as { sessions?: { id: string; kind: string }[] } | undefined
      )?.sessions ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.kind === "main")).toBe(true);
    expect(rows.some((row) => row.id === targetId)).toBe(false);

    // 7. The dock row names the Bot.
    await dockChip.click();
    const dockRows = page.locator('[data-slot="popover-content"]');
    await expect(dockRows).toContainText(TARGET_NAME);

    // 8. The Activity view names the Bot in its subagent group.
    await page.getByRole("button", { name: "Open in panel" }).click();
    const activity = page.getByRole("tabpanel", { name: "Activity" });
    await expect(activity).toBeVisible();
    await expect(activity).toContainText(TARGET_NAME);

    // 9. The Subagent view is named for the Bot, not for a built-in type.
    await surfaced.click();
    const subagentTab = page.getByRole("tab", {
      name: new RegExp(TARGET_NAME, "u"),
    });
    await expect(subagentTab).toBeVisible();

    // 10. The Completion Notice names the Bot as one.
    const notice = page.getByRole("note", { name: NOTICE_MARKER });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(ROLE);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
    rmSync(avatarDir, { recursive: true, force: true });
  }
});
