/**
 * Artifacts workbench: two revisions, an image gallery, the session panel, the
 * Bot portfolio's continue-in-new-session flow, and a Fork of inherited cards.
 *
 * The model side is the `artifact-workbench` scenario. It presents a gallery and
 * the first report revision, then edits the report and presents the second
 * revision. The assertions read only what a person can see or request.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";

const COMPOSER_NAME = "What would you like to know?";

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

test("Artifacts workbench follows revisions, opens a portfolio artifact, and keeps Fork references", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "artifact-workbench" });
    mkdirSync(join(stack.projectDir, "gallery"), { recursive: true });
    const image = Buffer.from(PNG_BASE64, "base64");
    writeFileSync(join(stack.projectDir, "gallery", "one.png"), image);
    writeFileSync(join(stack.projectDir, "gallery", "two.png"), image);

    const artifactRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/artifact/")) {
        artifactRequests.push(request.url());
      }
    });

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

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type("Create the first artifact");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("First artifact is ready.")).toBeVisible();

    // Open the session workbench and its Artifacts tab.
    await page.getByLabel("Files", { exact: true }).click();
    await page.getByRole("button", { name: "Artifacts", exact: true }).click();
    const artifactsPanel = page.getByRole("tabpanel", { name: /Artifacts/u });
    await expect(artifactsPanel).toBeVisible();

    // The first turn presented the gallery first and the report second. Choose
    // the report and check the first revision's content.
    await artifactsPanel.getByRole("button", { name: /E2E Report/u }).click();
    await expect(
      artifactsPanel.getByRole("button", { name: "v1", exact: true })
    ).toBeVisible();
    await expect(
      artifactsPanel.getByText("first line second line", { exact: true })
    ).toBeVisible();

    // A second turn edits the report and presents v2 while the tab is active.
    await composer.click();
    await page.keyboard.type("Update the artifact");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Second artifact is ready.")).toBeVisible();

    // Auto-follow selects v2 and loads its bytes.
    await expect(
      artifactsPanel.getByRole("button", { name: "v2", exact: true })
    ).toBeVisible();
    await expect(
      artifactsPanel.getByText("first line second line edited", { exact: true })
    ).toBeVisible();

    // Revision switching reaches the immutable v1 snapshot.
    await artifactsPanel
      .getByRole("button", { name: "v1", exact: true })
      .click();
    await expect(
      artifactsPanel.getByText("first line second line", { exact: true })
    ).toBeVisible();
    await expect(
      artifactsPanel.getByText("first line second line edited", { exact: true })
    ).toHaveCount(0);
    await artifactsPanel
      .getByRole("button", { name: "v2", exact: true })
      .click();
    await expect(
      artifactsPanel.getByText("first line second line edited", { exact: true })
    ).toBeVisible();

    // Source mode uses the URL fetch path, and Preview restores the rendered view.
    await artifactsPanel
      .getByRole("button", { name: "Source", exact: true })
      .click();
    await expect(
      artifactsPanel.getByText("# Notes", { exact: true })
    ).toBeVisible();
    expect(
      artifactRequests.some((url) =>
        new URL(url).pathname.endsWith("/notes.md")
      )
    ).toBe(true);
    await artifactsPanel
      .getByRole("button", { name: "Preview", exact: true })
      .click();
    await expect(
      artifactsPanel.getByText("first line second line edited", { exact: true })
    ).toBeVisible();

    // Gallery keyboard navigation and zoom.
    await artifactsPanel.getByRole("button", { name: /E2E Gallery/u }).click();
    await expect(
      artifactsPanel.getByText("1 / 2", { exact: true })
    ).toBeVisible();
    await artifactsPanel.getByRole("button", { name: "Zoom in" }).click();
    await expect(
      artifactsPanel.getByRole("button", { name: "Reset zoom" })
    ).toHaveText("125%");
    await page.keyboard.press("ArrowRight");
    await expect(
      artifactsPanel.getByText("2 / 2", { exact: true })
    ).toBeVisible();

    // The Bot portfolio collects the artifact and continues it in a new session.
    const sessionUrl = page.url();
    await page.goto(
      new URL("/bots/default/settings/artifacts", sessionUrl).href
    );
    const portfolioReport = page
      .getByRole("button", { name: /E2E Report/u })
      .first();
    await expect(portfolioReport).toBeVisible();
    await portfolioReport.click();
    await page.getByRole("button", { name: "Continue in new session" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    expect(page.url()).not.toBe(sessionUrl);

    await page.getByLabel("Files", { exact: true }).click();
    await page.getByRole("button", { name: "Artifacts", exact: true }).click();
    const adoptedPanel = page.getByRole("tabpanel", { name: /Artifacts/u });
    await expect(
      adoptedPanel.getByRole("button", { name: /E2E Report/u })
    ).toBeVisible();
    await expect(
      adoptedPanel.getByRole("button", { name: "v1", exact: true })
    ).toBeVisible();
    await expect(
      adoptedPanel.getByText("first line second line edited", { exact: true })
    ).toBeVisible();

    // Return to the source session and open v1 from its Artifact Strip card.
    await page.goto(sessionUrl);
    const v1Card = page
      .locator('[data-part="artifact-strip"]')
      .getByRole("button", { name: /E2E Report/u })
      .filter({ hasText: "v1" })
      .first();
    await expect(v1Card).toBeVisible();
    await v1Card.click();
    const reopened = page.getByRole("tabpanel", { name: /Artifacts/u });
    await expect(reopened).toBeVisible();
    await expect(
      reopened.getByRole("button", { name: "v1", exact: true })
    ).toBeVisible();
    await expect(
      reopened.getByText("first line second line", { exact: true })
    ).toBeVisible();

    // Fork at the second answer. The inherited strip cards must resolve to the
    // Fork's copied artifacts and revisions, not fall back to its newest artifact.
    const secondAnswer = page
      .locator('[data-slot="assistant-message"]')
      .filter({ hasText: "Second artifact is ready." });
    await secondAnswer.hover();
    await secondAnswer.getByRole("button", { name: "Fork" }).click();
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    const forkUrl = page.url();
    expect(forkUrl).not.toBe(sessionUrl);
    await expect(page.getByText("First artifact is ready.")).toBeVisible();

    const inheritedV1 = page
      .locator('[data-part="artifact-strip"]')
      .getByRole("button", { name: /E2E Report/u })
      .filter({ hasText: "v1" })
      .first();
    await inheritedV1.click();
    const forkPanel = page.getByRole("tabpanel", { name: /Artifacts/u });
    await expect(
      forkPanel.getByRole("button", { name: "v1", exact: true })
    ).toBeVisible();
    await expect(
      forkPanel.getByText("first line second line", { exact: true })
    ).toBeVisible();

    await page
      .locator('[data-part="artifact-strip"]')
      .getByRole("button", { name: /E2E Gallery/u })
      .first()
      .click();
    await expect(forkPanel.getByText("1 / 2", { exact: true })).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
