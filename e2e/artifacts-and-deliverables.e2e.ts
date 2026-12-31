/**
 * OS-aligned kernel Deliverables (`Outputs`) and official `@aify/artifacts` Built-in Plugin E2E.
 *
 * Covers:
 * 1. Static `.csv`, `.mp3`, and read-only `.html` report delivered through `present-deliverable`
 *    and rendered by the shared Viewer Registry (`Outputs` + Sandbox Proxy for static HTML).
 * 2. Interactive React + Tailwind + Recharts + `storage` Artifact presented through `@aify/artifacts`
 *    and embedded inline via `aify-view` (offline render, theme tokens, persistence, Fork CoW,
 *    portable `.html` export).
 * 3. Disabling `@aify/artifacts` hides its tools, skill, panel tab, and operator page while kernel
 *    `Outputs` remains fully functional.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

const COMPOSER_NAME = "What would you like to know?";

async function createProjectAndSession(page: Page, stack: Stack) {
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
}

test("presents static CSV, audio, and Sandbox Proxy HTML report in Outputs and keeps Outputs alive when @aify/artifacts is disabled", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "artifacts-and-deliverables" });
    writeFileSync(
      join(stack.projectDir, "sales.csv"),
      "region,revenue\nNorth,1200\nSouth,950\n",
      "utf-8"
    );
    // Minimal valid MPEG frame bytes for HTML5 audio tag metadata rendering.
    writeFileSync(
      join(stack.projectDir, "briefing.mp3"),
      Buffer.from("fffb9000000000000000000000000000", "hex")
    );
    writeFileSync(
      join(stack.projectDir, "report.html"),
      "<!doctype html><html><body><h1>Static Q4 Report</h1><p>Read-only sandboxed output.</p></body></html>",
      "utf-8"
    );

    await createProjectAndSession(page, stack);

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type("Create static outputs");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Static outputs are ready.")).toBeVisible();

    const strip = page.locator('[data-part="deliverable-strip"]');
    await expect(strip.getByText("Sales CSV")).toBeVisible();
    await expect(strip.getByText("Briefing Audio")).toBeVisible();
    await expect(strip.getByText("Static Report")).toBeVisible();

    await page.getByLabel("Files", { exact: true }).click();
    await page.getByRole("button", { name: "Outputs", exact: true }).click();
    const outputsPanel = page.getByRole("tabpanel", { name: /Outputs/u });
    await expect(outputsPanel).toBeVisible();
    await expect(
      outputsPanel.locator('[data-part="deliverable-list"] button')
    ).toHaveCount(3);

    // Open CSV table output.
    await outputsPanel.getByRole("button", { name: /Sales CSV/u }).click();
    const csvDetail = page.locator('[data-part="deliverable-detail"]:visible');
    await expect(csvDetail.locator("table")).toContainText("North");
    await expect(csvDetail.locator("table")).toContainText("1200");

    // Open audio output.
    await page.getByRole("tab", { name: /Outputs/u }).click();
    await outputsPanel.getByRole("button", { name: /Briefing Audio/u }).click();
    const audioDetail = page.locator(
      '[data-part="deliverable-detail"]:visible'
    );
    await expect(audioDetail.locator("audio")).toBeVisible();

    // Open read-only static HTML report inside opaque Sandbox Proxy iframe.
    await page.getByRole("tab", { name: /Outputs/u }).click();
    await outputsPanel.getByRole("button", { name: /Static Report/u }).click();
    const htmlDetail = page.locator('[data-part="deliverable-detail"]:visible');
    const htmlFrame = htmlDetail.locator(
      '[data-part="deliverable-html-frame"]'
    );
    await expect(htmlFrame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(
      htmlFrame.contentFrame().getByText("Static Q4 Report", { exact: true })
    ).toBeVisible();

    // Disable @aify/artifacts globally and confirm Outputs remains accessible.
    const sessionUrl = page.url();
    const disableRes = await page.request.post(
      new URL("/api/rpc/plugin/setEnabled", stack.apiUrl).href,
      {
        headers: { Authorization: `Bearer ${stack.token}` },
        data: {
          json: { installId: "builtin:@aify/artifacts", enabled: false },
        },
      }
    );
    expect(disableRes.ok()).toBeTruthy();

    await page.goto(sessionUrl);
    await page.getByLabel("Files", { exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Outputs", exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Artifacts", exact: true })
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Outputs", exact: true }).click();
    await expect(
      page
        .getByRole("tabpanel", { name: /Outputs/u })
        .locator('[data-part="deliverable-list"] button')
    ).toHaveCount(3);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("embeds interactive @aify/artifacts react-v1 view inline, persists storage across reload, isolates Fork CoW, and exports HTML", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario: "artifacts-and-deliverables" });
    await createProjectAndSession(page, stack);

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type("Create static outputs");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Static outputs are ready.")).toBeVisible();

    await composer.click();
    await page.keyboard.type("Build habit tracker artifact");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.getByText("Interactive artifact v1 is ready.")
    ).toBeVisible();

    const outerFrame = page.locator('[data-part="plugin-view-iframe"]').first();
    await expect(outerFrame).toHaveAttribute("sandbox", "allow-scripts");

    const shell = outerFrame.contentFrame();
    const inner = shell.locator("iframe").first().contentFrame();
    await expect(inner.getByText("Habit Tracker v1")).toBeVisible();
    await inner.getByRole("button", { name: "Count: 0" }).click();
    await expect(inner.getByRole("button", { name: "Count: 1" })).toBeVisible();

    // Reload page and confirm storage persisted.
    const sessionUrl = page.url();
    await page.reload();
    await expect(
      page.getByText("Interactive artifact v1 is ready.")
    ).toBeVisible();
    await expect(
      page
        .locator('[data-part="plugin-view-iframe"]')
        .first()
        .contentFrame()
        .locator("iframe")
        .first()
        .contentFrame()
        .getByRole("button", { name: "Count: 1" })
    ).toBeVisible();

    // Change the host theme, then confirm the reloaded Artifact receives the
    // dark mode class and the host theme tokens.
    await page.evaluate(() => {
      localStorage.setItem("theme", "dark");
    });
    await page.reload();
    await expect(
      page.getByText("Interactive artifact v1 is ready.")
    ).toBeVisible();
    const darkShell = page
      .locator('[data-part="plugin-view-iframe"]')
      .first()
      .contentFrame();
    const darkInner = darkShell.locator("iframe").first().contentFrame();
    await expect(
      darkInner.getByRole("button", { name: "Count: 1" })
    ).toBeVisible();
    await expect(darkShell.locator("html")).toHaveClass(/\bdark\b/u);
    await expect(darkInner.locator("html")).toHaveClass(/\bdark\b/u);
    const hostBackground = await page
      .locator("html")
      .evaluate((element) =>
        getComputedStyle(element).getPropertyValue("--aify-bg-page").trim()
      );
    const artifactBackground = await darkInner
      .locator("html")
      .evaluate((element) =>
        getComputedStyle(element).getPropertyValue("--aify-bg-page").trim()
      );
    expect(hostBackground).not.toBe("");
    expect(artifactBackground).toBe(hostBackground);

    // Export through the host ui/download-file bridge with the stored data.
    const dataToggle = darkShell.getByRole("checkbox", { name: "Data" });
    await expect(dataToggle).toBeVisible();
    await dataToggle.check();
    const [htmlDownload] = await Promise.all([
      page.waitForEvent("download"),
      darkShell.getByRole("button", { name: "Export .html" }).click(),
    ]);
    expect(htmlDownload.suggestedFilename()).toBe("habit-tracker.html");
    const htmlPath = await htmlDownload.path();
    if (htmlPath === null) {
      throw new Error("the portable HTML export produced no file");
    }
    const exportedHtml = readFileSync(htmlPath, "utf-8");
    expect(exportedHtml).toContain("<title>Habit Tracker</title>");
    expect(exportedHtml).toContain("importmap");
    expect(exportedHtml).toContain("@theme {");
    expect(exportedHtml).toContain(`--aify-bg-page: ${hostBackground};`);
    expect(exportedHtml).toContain('"count":1');

    // The raw export returns the exact source file.
    const [rawDownload] = await Promise.all([
      page.waitForEvent("download"),
      darkShell.getByRole("button", { name: "Raw" }).click(),
    ]);
    expect(rawDownload.suggestedFilename()).toBe("App.tsx");
    const rawPath = await rawDownload.path();
    if (rawPath === null) {
      throw new Error("the raw export produced no file");
    }
    expect(readFileSync(rawPath, "utf-8")).toContain("Habit Tracker v1");

    // Fork and verify Copy-on-Write isolation of storage state.
    const answer = page
      .locator('[data-slot="assistant-message"]')
      .filter({ hasText: "Interactive artifact v1 is ready." });
    await answer.hover();
    await answer.getByRole("button", { name: "Fork" }).click();
    await expect(page).not.toHaveURL(sessionUrl);
    await expect(page).toHaveURL(/\/sessions\/[^/?]+/u);

    const forkedInner = page
      .locator('[data-part="plugin-view-iframe"]')
      .first()
      .contentFrame()
      .locator("iframe")
      .first()
      .contentFrame();
    await expect(
      forkedInner.getByRole("button", { name: "Count: 1" })
    ).toBeVisible();
    await forkedInner.getByRole("button", { name: "Count: 1" }).click();
    await expect(
      forkedInner.getByRole("button", { name: "Count: 2" })
    ).toBeVisible();

    await page.goto(sessionUrl);
    await expect(
      page
        .locator('[data-part="plugin-view-iframe"]')
        .first()
        .contentFrame()
        .locator("iframe")
        .first()
        .contentFrame()
        .getByRole("button", { name: "Count: 1" })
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
