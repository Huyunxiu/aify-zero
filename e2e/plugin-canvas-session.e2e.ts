/**
 * Browser proof for session-bound Plugin Views through the real app.
 * An extra page shares the authenticated context with the person's session.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { Scenario } from "@workspace/agent/testing";

import { addDefaultBotMcpServer, PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

const CANVAS = fileURLToPath(
  new URL("fixtures/canvas-mcp.mjs", import.meta.url)
);
const COMPOSER = "What would you like to know?";

const STATIC_FALLBACK = (title: string) =>
  `<!doctype html><html><head><meta charset="utf-8"/></head><body><output>${title}</output></body></html>`;

async function setupCanvas(page: Page, stack: Stack, dir: string) {
  await page.goto(stack.loginUrl);
  await openSidebarSection(page, "Projects");
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByPlaceholder("My project").fill(PROJECT_NAME);
  await page
    .getByPlaceholder("/Users/me/code/my-project")
    .fill(stack.projectDir);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText(PROJECT_NAME).first()).toBeVisible();
  await page.getByRole("button", { name: "Capabilities" }).click();
  await page.getByRole("button", { name: "Local link" }).click();
  await page.getByLabel("Directory path").fill(dir);
  await page.getByRole("button", { name: "Link directory" }).click();
  await expect(page).toHaveURL(/\/capabilities\/plugins\/[^/?#]+/u);
  await expect(
    page.getByRole("heading", { name: "Canvas E2E", level: 1 })
  ).toBeVisible();
  const project = page.getByRole("button", { name: PROJECT_NAME, exact: true });
  if (!(await project.isVisible())) {
    await openSidebarSection(page, "Projects");
  }
  await project.hover();
  await page
    .getByRole("button", { name: "New session in this project" })
    .click();
  const composer = page.getByRole("textbox", { name: COMPOSER });
  await expect(composer).toHaveAttribute("contenteditable", "true");
  await composer.click();
  await page.keyboard.type("Draw the first canvas");
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  await page.getByRole("button", { name: "Send" }).first().click();
  await page.getByRole("button", { name: "Allow once", exact: true }).click();
  const card = page.locator('iframe[title="Canvas Session"]');
  await expect(card).toBeVisible();
}

test("a real Session renders, docks, restores and runs an approved Canvas", async ({
  browser,
}) => {
  test.setTimeout(70_000);
  let stack: Stack | undefined;
  let dir = "";
  let failed = false;
  try {
    dir = await mkdtemp(path.join(tmpdir(), "aify-session-view-"));
    await mkdir(path.join(dir, "ui"));
    // The requested view is the MCP resource below. The manifest entry must
    // stay a fallback and must not replace the captured resource content.
    await writeFile(path.join(dir, "ui", "view.html"), STATIC_FALLBACK("page"));
    await writeFile(
      path.join(dir, "aify-plugin.json"),
      JSON.stringify({
        manifestVersion: 1,
        name: "canvas-session",
        version: "1.0.0",
        displayName: "Canvas E2E",
        mcp: { main: { command: process.execPath, args: [CANVAS] } },
        ui: {
          toolViews: [
            {
              id: "card",
              title: "Canvas Session",
              server: "main",
              tools: ["show_canvas"],
              entry: "./ui/view.html",
              trust: "untrusted-content",
              allowedTools: ["read_canvas"],
            },
          ],
          panelTabs: [
            {
              id: "inspector",
              title: "Canvas Inspector",
              entry: "./ui/view.html",
              server: "main",
              allowedTools: ["read_canvas"],
            },
          ],
          pages: [
            {
              id: "dashboard",
              title: "Canvas Dashboard",
              entry: "./ui/view.html",
            },
          ],
        },
      })
    );
    const scenario: Scenario = {
      name: "plugin-canvas-session",
      rules: [
        {
          when: { stream: true, bodyContains: "Draw the first canvas" },
          toolCall: {
            id: "canvas-call",
            name: "canvas_session__show_canvas",
            args: { stage: "first" },
          },
        },
        {
          when: { stream: true, bodyContains: "aify-view" },
          answer: "first answered",
        },
        { when: { stream: true }, answer: "next answered" },
        { when: { stream: false }, answer: "Canvas fixture" },
      ],
    };
    stack = await startStack({ scenario });
    await addDefaultBotMcpServer({
      apiUrl: stack.apiUrl,
      token: stack.token,
      server: {
        id: "canvas-fixture",
        name: "canvas_session",
        command: process.execPath,
        args: [CANVAS],
      },
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    await setupCanvas(page, stack, dir);
    const cardFrame = page
      .locator('iframe[title="Canvas Session"]:visible')
      .first()
      .contentFrame();
    await expect(cardFrame.locator("output")).toHaveText("card");
    const cardHandle = await page
      .locator('iframe[title="Canvas Session"]:visible')
      .first()
      .elementHandle();
    const card = await cardHandle?.contentFrame();
    if (!card) {
      throw new Error("The visible Canvas frame is not attached.");
    }
    const callFromCard = (name: string) =>
      card.evaluate(
        (toolName) =>
          (
            window as unknown as {
              send(
                method: string,
                params: unknown
              ): Promise<{
                result?: { content?: { text?: string }[] };
                error?: unknown;
              }>;
            }
          ).send("tools/call", { name: toolName, arguments: {} }),
        name
      );
    const allowed = await callFromCard("read_canvas");
    expect(allowed.result?.content?.[0]?.text).toContain('"canvas":true');
    const denied = await callFromCard("show_canvas");
    expect(denied.error).toBeDefined();
    expect(denied.result).toBeUndefined();
    const composer = page.getByRole("textbox", { name: COMPOSER });
    await expect(composer).toBeEmpty();
    await cardFrame.locator("#message").click();
    await expect(composer).toHaveText("card: prefill");
    await expect(
      page.getByText("Draw the first canvas", { exact: true })
    ).toHaveCount(1);
    await cardFrame.locator("#context").click();
    await expect(cardFrame.locator("#log")).toHaveAttribute(
      "data-context",
      /"updated":true/u
    );
    await page.getByRole("button", { name: "Dock to panel" }).click();
    const visibleCanvas = page.locator(
      'iframe[title="Canvas Session"]:visible'
    );
    await expect(visibleCanvas).toHaveCount(1);
    await expect(visibleCanvas.contentFrame().locator("output")).toHaveText(
      "card"
    );
    await page.getByRole("button", { name: "Show inline" }).click();
    await expect(visibleCanvas).toHaveCount(1);
    await expect(visibleCanvas.contentFrame().locator("output")).toHaveText(
      "card"
    );
    await page.getByRole("button", { name: "Add a tab" }).click();
    await page.getByRole("button", { name: "Canvas Inspector" }).click();
    const inspector = page.locator('iframe[title="Canvas Inspector"]:visible');
    await expect(inspector).toHaveCount(1);
    await expect(inspector.contentFrame().locator("output")).toHaveText("page");
    await page.getByRole("button", { name: "Fullscreen" }).first().click();
    const fullscreen = page.getByRole("dialog");
    await expect(fullscreen).toBeVisible();
    await expect(
      fullscreen.locator('iframe[title="Canvas Session"]')
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(fullscreen).toBeHidden();
    await context.close();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({ keep: failed });
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
