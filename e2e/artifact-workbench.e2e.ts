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
    await expect(
      page.locator('[data-part="artifact-detail"]:visible')
    ).toHaveCount(0);

    // The first turn presented the gallery first and the report second. The
    // Artifacts tab is only the list; choosing the report opens a sibling tab.
    await expect(
      artifactsPanel.locator('[data-part="artifact-list"] button')
    ).toHaveCount(2);
    await artifactsPanel.getByRole("button", { name: /E2E Report/u }).click();
    await expect(page.getByRole("tab", { name: /E2E Report/u })).toBeVisible();
    await expect(page.getByRole("tab", { name: /Artifacts/u })).toBeVisible();
    await expect(
      page
        .locator('[data-part="artifact-detail"]:visible')
        .getByText("first line second line", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "v1", exact: true })
    ).toHaveCount(0);

    // A second turn edits the report and presents v2 while the detail tab is active.
    await composer.click();
    await page.keyboard.type("Update the artifact");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Second artifact is ready.")).toBeVisible();

    // Auto-follow advances to v2 and loads its bytes without a revision pill.
    await expect(
      page
        .locator('[data-part="artifact-detail"]:visible')
        .getByText("first line second line edited", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "v2", exact: true })
    ).toHaveCount(0);

    // Source mode uses the URL fetch path, and Preview restores the rendered view.
    await page
      .locator('[data-part="artifact-detail"]:visible')
      .getByRole("button", { name: "Source", exact: true })
      .click();
    await expect(
      page
        .locator('[data-part="artifact-detail"]:visible')
        .getByText("# Notes", { exact: true })
    ).toBeVisible();
    expect(
      artifactRequests.some((url) =>
        new URL(url).pathname.endsWith("/notes.md")
      )
    ).toBe(true);
    await page
      .locator('[data-part="artifact-detail"]:visible')
      .getByRole("button", { name: "Preview", exact: true })
      .click();
    await expect(
      page
        .locator('[data-part="artifact-detail"]:visible')
        .getByText("first line second line edited", { exact: true })
    ).toBeVisible();

    // Return to the list tab and open the gallery as another sibling detail tab.
    await page.getByRole("tab", { name: /Artifacts/u }).click();
    await expect(artifactsPanel).toBeVisible();
    await artifactsPanel.getByRole("button", { name: /E2E Gallery/u }).click();
    await expect(page.getByRole("tab", { name: /E2E Report/u })).toBeVisible();
    await expect(page.getByRole("tab", { name: /E2E Gallery/u })).toBeVisible();
    const galleryDetail = page.locator('[data-part="artifact-detail"]:visible');
    await expect(
      galleryDetail.getByText("1 / 2", { exact: true })
    ).toBeVisible();
    await galleryDetail.getByRole("button", { name: "Zoom in" }).click();
    await expect(
      galleryDetail.getByRole("button", { name: "Reset zoom" })
    ).toHaveText("125%");
    await page.keyboard.press("ArrowRight");
    await expect(
      galleryDetail.getByText("2 / 2", { exact: true })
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
    await expect(page).not.toHaveURL(sessionUrl);
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    await page.getByLabel("Files", { exact: true }).click();
    await page.getByRole("button", { name: "Artifacts", exact: true }).click();
    const adoptedPanel = page.getByRole("tabpanel", { name: /Artifacts/u });
    await expect(
      adoptedPanel.getByRole("button", { name: /E2E Report/u })
    ).toBeVisible();
    await expect(
      page.locator('[data-part="artifact-detail"]:visible')
    ).toHaveCount(0);
    await adoptedPanel.getByRole("button", { name: /E2E Report/u }).click();
    await expect(
      page
        .locator('[data-part="artifact-detail"]:visible')
        .getByText("first line second line edited", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "v1", exact: true })
    ).toHaveCount(0);

    // Return to the source session. Clicking the pinned v1 strip card shows the
    // list with that artifact highlighted; clicking its row opens the pinned v1 detail.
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
      page.locator('[data-part="artifact-detail"]:visible')
    ).toHaveCount(0);
    await expect(
      reopened.locator(
        '[data-part="artifact-list"] button[aria-current="true"]'
      )
    ).toContainText("E2E Report");
    await reopened.getByRole("button", { name: /E2E Report/u }).click();
    await expect(
      page.getByRole("tab", { name: /E2E Report.*v1/u }).first()
    ).toBeVisible();
    const pinnedDetail = page.locator('[data-part="artifact-detail"]:visible');
    await expect(
      pinnedDetail.getByText("first line second line", { exact: true })
    ).toBeVisible();
    await expect(
      pinnedDetail.getByText("first line second line edited", { exact: true })
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "v1", exact: true })
    ).toHaveCount(0);

    // Fork at the second answer. The inherited strip cards must resolve to the
    // Fork's copied artifacts and revisions, not fall back to its newest artifact.
    const secondAnswer = page
      .locator('[data-slot="assistant-message"]')
      .filter({ hasText: "Second artifact is ready." });
    await secondAnswer.hover();
    await secondAnswer.getByRole("button", { name: "Fork" }).click();
    await expect(page).not.toHaveURL(sessionUrl);
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);
    await expect(page.getByText("First artifact is ready.")).toBeVisible();

    const inheritedV1 = page
      .locator('[data-part="artifact-strip"]')
      .getByRole("button", { name: /E2E Report/u })
      .filter({ hasText: "v1" })
      .first();
    await inheritedV1.click();
    const forkPanel = page.getByRole("tabpanel", { name: /Artifacts/u });
    await expect(
      page.locator('[data-part="artifact-detail"]:visible')
    ).toHaveCount(0);
    await expect(
      forkPanel.locator(
        '[data-part="artifact-list"] button[aria-current="true"]'
      )
    ).toContainText("E2E Report");
    await forkPanel.getByRole("button", { name: /E2E Report/u }).click();
    await expect(
      page.getByRole("tab", { name: /E2E Report.*v1/u }).first()
    ).toBeVisible();
    await expect(
      page
        .locator('[data-part="artifact-detail"]:visible')
        .getByText("first line second line", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "v1", exact: true })
    ).toHaveCount(0);

    // A new strip request while a detail tab is active returns to the list first.
    await page
      .locator('[data-part="artifact-strip"]')
      .getByRole("button", { name: /E2E Gallery/u })
      .first()
      .click();
    await expect(forkPanel).toBeVisible();
    await expect(
      page.locator('[data-part="artifact-detail"]:visible')
    ).toHaveCount(0);
    await expect(
      forkPanel.locator(
        '[data-part="artifact-list"] button[aria-current="true"]'
      )
    ).toContainText("E2E Gallery");
    await forkPanel.getByRole("button", { name: /E2E Gallery/u }).click();
    await expect(
      page
        .locator('[data-part="artifact-detail"]:visible')
        .getByText("1 / 2", { exact: true })
    ).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("loads locally hosted @ui-sdk/web inside opaque sandbox, reloads, edits the HTML URL, and auto-follows incremental v2", async ({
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
    await expect(
      page.locator('[data-part="artifact-detail"]:visible')
    ).toHaveCount(0);
    await artifactsPanel
      .getByRole("button", { name: /E2E Interactive HTML/u })
      .click();
    const detailPanel = page.locator('[data-part="artifact-detail"]:visible');
    await expect(detailPanel).toBeVisible();
    await expect(page.getByRole("tab", { name: /Artifacts/u })).toBeVisible();

    const htmlRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/index.html")) {
        htmlRequests.push(request.url());
      }
    });

    // Verify @ui-sdk/web upgraded <ui-tabs> inside the opaque-origin sandbox iframe.
    const panelFrame = detailPanel.frameLocator(
      '[data-part="artifact-html-frame"]'
    );
    await expect(
      panelFrame.getByText("Overview panel body", { exact: true })
    ).toBeVisible();
    await panelFrame.getByRole("tab", { name: "Details" }).click();
    await expect(
      panelFrame.getByText("Details panel body", { exact: true })
    ).toBeVisible();

    const frame = detailPanel.locator('[data-part="artifact-html-frame"]');
    const htmlUrlInput = detailPanel.getByRole("textbox", {
      name: "HTML URL",
    });
    const firstHtmlUrl = await frame.getAttribute("src");
    expect(firstHtmlUrl).toBeTruthy();
    await expect(htmlUrlInput).toHaveValue(firstHtmlUrl!);

    // The HTML viewer has no fullscreen entry or revision pills.
    for (const hiddenAction of [
      "Full screen",
      "Open in new tab",
      "Restore to workspace",
      "v1",
      "v2",
    ]) {
      await expect(
        detailPanel.getByRole("button", { name: hiddenAction, exact: true })
      ).toHaveCount(0);
    }

    // The HTML viewer keeps its preview/source switch.
    await detailPanel
      .getByRole("button", { name: "Source", exact: true })
      .click();
    await expect(
      detailPanel.getByRole("button", { name: "Source", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      detailPanel.getByText("Overview panel body", { exact: false })
    ).toBeVisible();
    await detailPanel
      .getByRole("button", { name: "Preview", exact: true })
      .click();
    await expect(
      panelFrame.getByText("Overview panel body", { exact: true })
    ).toBeVisible();

    // The address bar loads a typed HTTP URL inside the sandboxed preview.
    const editedHtmlUrl = `${firstHtmlUrl!}?via=address`;
    await htmlUrlInput.fill(editedHtmlUrl);
    await htmlUrlInput.press("Enter");
    await expect(frame).toHaveAttribute("src", editedHtmlUrl);
    await expect(
      panelFrame.getByText("Overview panel body", { exact: true })
    ).toBeVisible();

    // The reload button requests the edited URL again.
    const requestsBeforeReload = htmlRequests.filter((url) =>
      url.includes("via=address")
    ).length;
    await detailPanel.getByRole("button", { name: "Reload" }).click();
    await expect
      .poll(
        () => htmlRequests.filter((url) => url.includes("via=address")).length
      )
      .toBeGreaterThan(requestsBeforeReload);
    await expect(
      panelFrame.getByText("Overview panel body", { exact: true })
    ).toBeVisible();

    // Trigger incremental v2 (carryFromPrevious + baseRevision) in the main session;
    // the inline viewer drops the typed URL, auto-follows, and applies the carried HTML + updated CSS.
    await composer.click();
    await page.keyboard.type("Tweak theme css");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Interactive v2 is ready.")).toBeVisible();

    await expect.poll(() => frame.getAttribute("src")).not.toBe(editedHtmlUrl);
    const secondHtmlUrl = await frame.getAttribute("src");
    expect(secondHtmlUrl).not.toContain("via=address");
    await expect(htmlUrlInput).toHaveValue(secondHtmlUrl!);
    await expect(panelFrame.locator("body")).toHaveCSS(
      "background-color",
      "rgb(20, 83, 45)"
    );

    // Opening the direct HTTP preview URL as a top-level browser tab still
    // enforces an opaque sandbox origin while rendering @ui-sdk/web and CSS.
    expect(secondHtmlUrl).toBeTruthy();
    const directUrl = new URL(secondHtmlUrl!, page.url()).href;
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
