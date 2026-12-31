/**
 * The Composer: what a Draft holds, and what it keeps.
 *
 * Two seams that no unit test reaches:
 * - an Attachment goes from the file input, through the object URL the Draft
 *   holds, into the sent Question as a data URL — and the reader can take it
 *   back out before sending;
 * - a held questionnaire takes the Composer's place, and the question the
 *   reader had started comes back with it.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

/** The Composer is reachable by its own placeholder (`composer/editor.tsx`). */
const COMPOSER_NAME = "What would you like to know?";

/** A 1×1 transparent PNG: enough for the media type, small enough to inline. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
);

const PNG_NAME = "screenshot.png";

const MESSAGE = "Look at this screenshot";

/** The first answer of the `slow-answer` scenario. */
const ANSWER = "Got the first message.";

const QUESTIONNAIRE_TITLE = "One question before we continue";
const QUESTION_PROMPT = "Should the draft stay?";
const QUESTION_CHOICE = "Keep the draft";
const TYPED_DRAFT = "half a question the reader was writing";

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

test("an Attachment reaches the sent Question as a data URL", async ({
  page,
}) => {
  const uploadDir = mkdtempSync(path.join(tmpdir(), "aify-composer-"));
  const attachmentFile = path.join(uploadDir, PNG_NAME);
  writeFileSync(attachmentFile, PNG);

  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "slow-answer" });
    const composer = await openSession(page, stack);
    const sendButton = page.getByRole("button", { name: "Send" });
    const attachment = page.locator(`img[alt="${PNG_NAME}"]`);

    // The Draft holds the file as an object URL of its own.
    await page.getByLabel("Upload files").setInputFiles(attachmentFile);
    await expect(attachment).toHaveCount(1);
    await expect(attachment).toHaveAttribute("src", /^blob:/u);

    // An Attachment alone counts as a Draft: the send button turns on with no
    // text at all.
    await expect(sendButton).toBeEnabled();

    // Taking it back out empties the Draft, and the button goes off again.
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(attachment).toHaveCount(0);
    await expect(sendButton).toBeDisabled();

    // Sending reads the bytes: the Question carries a data URL, not the object
    // URL that only this page could resolve.
    await page.getByLabel("Upload files").setInputFiles(attachmentFile);
    await composer.click();
    await page.keyboard.type(MESSAGE);
    await expect(sendButton).toBeEnabled();
    await sendButton.click();

    await expect(page.getByText(MESSAGE)).toBeVisible();
    const sentAttachment = page.locator(`img[alt="${PNG_NAME}"]`);
    await expect(sentAttachment).toHaveCount(1);
    await expect(sentAttachment).toHaveAttribute(
      "src",
      /^data:image\/png;base64,/u
    );
    await expect(page.getByText(ANSWER)).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
    rmSync(uploadDir, { force: true, recursive: true });
  }
});

test("the stop options offer both ways to stop a reply", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;
  const diagnosticsFailures: number[] = [];
  page.on("response", (response) => {
    if (
      response.url().includes("/api/rpc/plugin/diagnosticsContext") &&
      response.status() >= 400
    ) {
      diagnosticsFailures.push(response.status());
    }
  });

  try {
    stack = await startStack({ scenario: "slow-answer" });
    const composer = await openSession(page, stack);

    await composer.click();
    await page.keyboard.type(MESSAGE);
    await page.getByRole("button", { name: "Send" }).click();

    // The empty Draft leaves the split control: Stop, and its options beside it.
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeVisible();

    await page
      .getByRole("button", { name: "Stop options", exact: true })
      .click();
    const replyOnly = page.getByRole("menuitem", {
      name: "Stop the reply, keep subagents running",
    });
    await expect(
      page.getByRole("menuitem", {
        name: "Stop the reply and its subagents",
      })
    ).toBeVisible();
    await expect(replyOnly).toBeVisible();

    // The reply stops, and the answer that the pause was holding back never
    // arrives.
    await replyOnly.click();
    await expect(stop).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Send", exact: true })
    ).toBeVisible();
    await expect(page.getByText(ANSWER)).toHaveCount(0);
    expect(diagnosticsFailures).toStrictEqual([]);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("a held questionnaire gives the Composer back with the typed question", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({
      scenario: {
        name: "questionnaire-keeps-draft",
        models: ["fake-fast"],
        rules: [
          // Title generation is not a stream; split it off so it does not eat
          // the turn's rule.
          { when: { stream: false }, answer: "A question" },
          {
            when: { stream: true },
            // The pause leaves room to type, the way a reader does while the
            // turn is still starting.
            slow: { firstChunkMs: 4000 },
            toolCall: {
              name: "questionnaire",
              args: {
                questions: [
                  {
                    // The tool refuses a question with one choice: a form with
                    // nothing to choose is not a question.
                    choices: [
                      { label: QUESTION_CHOICE, value: "keep" },
                      { label: "Drop the draft", value: "drop" },
                    ],
                    id: "draft",
                    prompt: QUESTION_PROMPT,
                    required: true,
                  },
                ],
                title: QUESTIONNAIRE_TITLE,
              },
            },
          },
          { when: { stream: true }, answer: "Thanks." },
          { when: { stream: false }, answer: "A question, answered" },
        ],
      },
    });
    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await openSession(page, stack);
    const sendButton = page.getByRole("button", { name: "Send" });

    await composer.click();
    await page.keyboard.type("Ask me something");
    await expect(sendButton).toBeEnabled();
    await sendButton.click();

    // The send emptied the Composer. The reader starts the next question while
    // the turn is still starting.
    await composer.click();
    await page.keyboard.type(TYPED_DRAFT);

    // The held questionnaire takes the Composer's place. The tool row carries
    // the title while the call streams, so the Composer leaving is the sign
    // that the form is up.
    await expect(composer).toHaveCount(0);
    await page.getByRole("radio", { name: QUESTION_CHOICE }).check();
    await page.getByRole("button", { name: "Submit answers" }).click();

    // The Composer comes back, and the question the reader had started is still
    // in it.
    await expect(composer).toContainText(TYPED_DRAFT);
    await expect(page.getByText("Thanks.")).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
