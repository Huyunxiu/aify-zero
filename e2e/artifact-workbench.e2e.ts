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
import {
  ARTIFACT_UI_SDK_WEB_VERSION,
  artifactUiSdkWebUrls,
} from "@workspace/agent-client";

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

test("loads locally hosted @ui-sdk/web inside opaque sandbox, opens standalone Artifact Page, and auto-follows incremental v2", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "artifact-v2-html" });
    const urls = artifactUiSdkWebUrls(ARTIFACT_UI_SDK_WEB_VERSION);
    mkdirSync(join(stack.projectDir, "site", "styles"), { recursive: true });
    writeFileSync(
      join(stack.projectDir, "site", "styles", "theme.css"),
      "body { background-color: rgb(15, 23, 42); color: white; }",
      "utf-8"
    );
    writeFileSync(
      join(stack.projectDir, "site", "index.html"),
      `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="${urls.styleUrl}" />
    <link rel="stylesheet" href="./styles/theme.css" />
    <script type="module" src="${urls.scriptUrl}"></script>
  </head>
  <body>
    <ui-tabs default-value="overview">
      <ui-tabs-list aria-label="Sections">
        <ui-tabs-tab value="overview"><button type="button">Overview</button></ui-tabs-tab>
        <ui-tabs-tab value="details"><button type="button">Details</button></ui-tabs-tab>
      </ui-tabs-list>
      <ui-tabs-panel value="overview">Overview panel body</ui-tabs-panel>
      <ui-tabs-panel value="details">Details panel body</ui-tabs-panel>
    </ui-tabs>
  </body>
</html>`,
      "utf-8"
    );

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
    await page.keyboard.type("Create interactive html");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Interactive v1 is ready.")).toBeVisible();

    await page.getByLabel("Files", { exact: true }).click();
    await page.getByRole("button", { name: "Artifacts", exact: true }).click();
    const artifactsPanel = page.getByRole("tabpanel", { name: /Artifacts/u });
    await expect(artifactsPanel).toBeVisible();

    // Verify @ui-sdk/web upgraded <ui-tabs> inside the opaque-origin sandbox iframe.
    const panelFrame = artifactsPanel.frameLocator(
      '[data-part="artifact-html-frame"]'
    );
    await expect(
      panelFrame.getByText("Overview panel body", { exact: true })
    ).toBeVisible();
    await panelFrame.getByRole("tab", { name: "Details" }).click();
    await expect(
      panelFrame.getByText("Details panel body", { exact: true })
    ).toBeVisible();

    // Open standalone Artifact Page in a new tab.
    const [artifactTab] = await Promise.all([
      page.context().waitForEvent("page"),
      artifactsPanel.getByRole("button", { name: "Open in new tab" }).click(),
    ]);
    await artifactTab.waitForLoadState("domcontentloaded");
    await expect(
      artifactTab.locator('[data-part="artifact-page"]')
    ).toBeVisible();
    await expect(artifactTab.locator('[data-part="sidebar"]')).toHaveCount(0);
    await expect(
      artifactTab.getByRole("button", { name: "v1", exact: true })
    ).toBeVisible();

    const tabFrame = artifactTab.frameLocator(
      '[data-part="artifact-html-frame"]'
    );
    await expect(
      tabFrame.getByText("Overview panel body", { exact: true })
    ).toBeVisible();
    await tabFrame.getByRole("tab", { name: "Details" }).click();
    await expect(
      tabFrame.getByText("Details panel body", { exact: true })
    ).toBeVisible();
    await expect(tabFrame.locator("body")).toHaveCSS(
      "background-color",
      "rgb(15, 23, 42)"
    );

    // Trigger incremental v2 (carryFromPrevious + baseRevision) in main session;
    // unpinned standalone Artifact Page auto-follows and applies the carried HTML + updated CSS.
    await composer.click();
    await page.keyboard.type("Tweak theme css");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Interactive v2 is ready.")).toBeVisible();

    await expect(
      artifactTab.getByRole("button", { name: "v2", exact: true })
    ).toBeVisible();
    await expect(
      artifactTab
        .frameLocator('[data-part="artifact-html-frame"]')
        .locator("body")
    ).toHaveCSS("background-color", "rgb(20, 83, 45)");

    const searchOf = () => new URL(artifactTab.url()).searchParams;
    await artifactTab.getByRole("button", { name: "v1", exact: true }).click();
    await expect.poll(() => searchOf().get("revision")).toBe("1");
    await expect(
      artifactTab
        .frameLocator('[data-part="artifact-html-frame"]')
        .locator("body")
    ).toHaveCSS("background-color", "rgb(15, 23, 42)");

    await artifactTab
      .getByRole("button", { name: "Source", exact: true })
      .click();
    await expect.poll(() => searchOf().get("mode")).toBe("source");
    expect(searchOf().get("revision")).toBe("1");

    await artifactTab.reload();
    await artifactTab.waitForLoadState("domcontentloaded");
    await expect(
      artifactTab.locator('[data-part="artifact-page"]')
    ).toBeVisible();
    await expect(
      artifactTab.getByRole("button", { name: "v1", exact: true })
    ).toBeVisible();
    await expect(
      artifactTab.locator('[data-part="artifact-html-frame"]')
    ).toHaveCount(0);
    await expect(
      artifactTab.getByText("Overview panel body", { exact: false })
    ).toBeVisible();
    expect({
      mode: searchOf().get("mode"),
      revision: searchOf().get("revision"),
    }).toStrictEqual({ mode: "source", revision: "1" });

    await artifactTab.getByRole("button", { name: "v2", exact: true }).click();
    await expect.poll(() => searchOf().get("revision")).toBeNull();
    expect(searchOf().get("mode")).toBe("source");
    await artifactTab
      .getByRole("button", { name: "Preview", exact: true })
      .click();
    await expect(
      artifactTab
        .frameLocator('[data-part="artifact-html-frame"]')
        .locator("body")
    ).toHaveCSS("background-color", "rgb(20, 83, 45)");

    // Opening the direct HTTP preview URL as a top-level browser tab still
    // enforces an opaque sandbox origin while rendering @ui-sdk/web and CSS.
    const iframeSrc = await artifactTab
      .locator('[data-part="artifact-html-frame"]')
      .getAttribute("src");
    expect(iframeSrc).toBeTruthy();
    const directUrl = new URL(iframeSrc!, artifactTab.url()).href;
    const directPage = await page.context().newPage();
    try {
      await directPage.goto(directUrl);
      await expect(
        directPage.getByText("Overview panel body", { exact: true })
      ).toBeVisible();
      await directPage.getByRole("tab", { name: "Details" }).click();
      await expect(
        directPage.getByText("Details panel body", { exact: true })
      ).toBeVisible();
      await expect(directPage.locator("body")).toHaveCSS(
        "background-color",
        "rgb(20, 83, 45)"
      );
      const sandboxCheck = await directPage.evaluate(() => {
        try {
          void window.localStorage.getItem("aify-test");
          return { origin: window.origin, blocked: false };
        } catch (error) {
          return {
            origin: window.origin,
            blocked:
              error instanceof DOMException && error.name === "SecurityError",
          };
        }
      });
      expect(sandboxCheck).toStrictEqual({ origin: "null", blocked: true });
    } finally {
      await directPage.close();
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
