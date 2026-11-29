/**
 * The Composer: what a Draft holds, and what it keeps.
 *
 * One seam that no unit test reaches: an Attachment goes from the file input,
 * through the object URL the Draft holds, into the sent Question as a data URL —
 * and the reader can take it back out before sending.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";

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

/** Create a project and a session; return the field that accepts text. */
async function openSession(page: Page, stack: Stack): Promise<Locator> {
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
