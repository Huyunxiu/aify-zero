/**
 * Run Progress end to end (ADR-0093): a short run (< 4 steps) stays silent,
 * while a longer run surfaces a collapsible Background Dock progress bar,
 * recovers it across a mid-run reload, and clears it automatically on settle.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { Scenario } from "@workspace/agent/testing";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

const COMPOSER_NAME = "What would you like to know?";

test.setTimeout(180_000);

async function openProjectSession(page: Page, stack: Stack) {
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

test("long run shows collapsible Run Progress in Background Dock, survives mid-run reload, and clears on settle", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const finalAnswer = "All four steps finished cleanly.";
  const scenario: Scenario = {
    name: "run-progress-long-run",
    models: ["fake-fast"],
    rules: [
      { when: { stream: false }, answer: "Long run progress" },
      {
        when: { stream: true },
        toolCall: {
          id: "call_rp_1",
          name: "glob",
          args: { pattern: "*.md" },
        },
      },
      {
        when: { stream: true },
        toolCall: {
          id: "call_rp_2",
          name: "read-file",
          args: { path: "notes.md" },
        },
      },
      {
        when: { stream: true },
        toolCall: {
          id: "call_rp_3",
          name: "edit-file",
          args: {
            path: "notes.md",
            edits: [{ oldText: "second line", newText: "second line updated" }],
          },
        },
      },
      {
        when: { stream: true },
        toolCall: {
          id: "call_rp_4",
          name: "read-file",
          args: { path: "summary.md" },
        },
      },
      {
        when: { stream: true },
        answer: finalAnswer,
        slow: { firstChunkMs: 6000, chunkMs: 80 },
      },
    ],
  };

  try {
    stack = await startStack({ scenario });
    writeFileSync(
      path.join(stack.projectDir, "notes.md"),
      "first line\nsecond line\n"
    );
    writeFileSync(
      path.join(stack.projectDir, "summary.md"),
      "summary content\n"
    );

    await openProjectSession(page, stack);

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type("Inspect files and update notes.md");
    await page.getByRole("button", { name: "Send", exact: true }).click();

    const progressBar = page.locator('[data-part="run-progress"]');
    await expect(progressBar).toBeVisible({ timeout: 15_000 });
    const toggle = progressBar.getByRole("button");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("3/4");
    await expect(toggle).toContainText("summary.md");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const list = progressBar.getByRole("list", { name: "Run progress" });
    await expect(list).toBeVisible();
    await expect(list.getByText("Editing notes.md")).toBeVisible();

    await page.reload();
    await expect(progressBar).toBeVisible({ timeout: 10_000 });
    await expect(progressBar.getByRole("button")).toContainText("3/4");

    await expect(page.getByText(finalAnswer)).toBeVisible({ timeout: 20_000 });
    await expect(progressBar).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("model-backed Run Progress uses the configured memory model", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const finalAnswer = "Model-backed progress finished.";
  const modelSummary = "Model-derived progress";
  const modelProgress = JSON.stringify({
    summary: modelSummary,
    items: [
      { id: "inspect", label: "Inspect project files", status: "done" },
      { id: "edit", label: "Edit notes.md", status: "done" },
      { id: "verify", label: "Verify changes", status: "in_progress" },
    ],
  });
  const scenario: Scenario = {
    name: "run-progress-model",
    models: ["fake-fast", "fake-memory"],
    rules: [
      {
        when: {
          stream: false,
          model: "fake-memory",
        },
        answer: modelProgress,
      },
      { when: { stream: false }, answer: "Model-backed progress run" },
      {
        when: { stream: true },
        toolCall: {
          id: "call_model_rp_1",
          name: "glob",
          args: { pattern: "*.md" },
        },
      },
      {
        when: { stream: true },
        toolCall: {
          id: "call_model_rp_2",
          name: "read-file",
          args: { path: "notes.md" },
        },
      },
      {
        when: { stream: true },
        toolCall: {
          id: "call_model_rp_3",
          name: "edit-file",
          args: {
            path: "notes.md",
            edits: [{ oldText: "second line", newText: "second line updated" }],
          },
        },
      },
      {
        when: { stream: true },
        toolCall: {
          id: "call_model_rp_4",
          name: "read-file",
          args: { path: "summary.md" },
        },
      },
      {
        when: { stream: true },
        answer: finalAnswer,
        slow: { firstChunkMs: 6000, chunkMs: 80 },
      },
    ],
  };

  try {
    stack = await startStack({ scenario, memoryModel: "fake-memory" });
    writeFileSync(
      path.join(stack.projectDir, "notes.md"),
      "first line\nsecond line\n"
    );
    writeFileSync(
      path.join(stack.projectDir, "summary.md"),
      "summary content\n"
    );

    await openProjectSession(page, stack);

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await composer.click();
    await page.keyboard.type("Inspect files and update notes.md");
    await page.getByRole("button", { name: "Send", exact: true }).click();

    const progressBar = page.locator('[data-part="run-progress"]');
    await expect(progressBar).toBeVisible({ timeout: 15_000 });
    const toggle = progressBar.getByRole("button");
    await expect(toggle).toContainText("2/3");
    await expect(toggle).toContainText(modelSummary);

    await toggle.click();
    await expect(
      progressBar
        .getByRole("list", { name: "Run progress" })
        .getByText("Edit notes.md")
    ).toBeVisible();

    const streamingModels = [
      ...new Set(
        stack.fake.requests
          .filter((request) => request.stream)
          .map((request) => request.model)
      ),
    ];
    const sidecarRequests = stack.fake.requests.filter(
      (request) => request.model === "fake-memory"
    );
    expect(streamingModels).toStrictEqual(["fake-fast"]);
    expect(sidecarRequests).toHaveLength(1);
    const sidecarRequest = sidecarRequests.at(0);
    const sidecarBody = sidecarRequest?.body as
      | {
          readonly max_tokens?: number;
          readonly response_format?: { readonly type?: string };
        }
      | undefined;
    expect({
      found: sidecarRequest !== undefined,
      stream: sidecarRequest?.stream,
      responseFormat: sidecarBody?.response_format?.type,
    }).toStrictEqual({
      found: true,
      stream: false,
      responseFormat: "json_schema",
    });
    expect(sidecarBody?.max_tokens).toBeGreaterThanOrEqual(2048);

    await expect(page.getByText(finalAnswer)).toBeVisible({ timeout: 20_000 });
    await expect(progressBar).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("short run (< 4 steps) never displays Run Progress", async ({ page }) => {
  let stack: Stack | undefined;
  let failed = false;
  const answer = "Quick single-step answer.";
  const scenario: Scenario = {
    name: "run-progress-short-run",
    models: ["fake-fast"],
    rules: [
      { when: { stream: false }, answer: "Short run" },
      {
        when: { stream: true },
        toolCall: {
          id: "call_short_1",
          name: "read-file",
          args: { path: "notes.md" },
        },
      },
      {
        when: { stream: true },
        answer,
        slow: { firstChunkMs: 1200, chunkMs: 40 },
      },
    ],
  };

  try {
    stack = await startStack({ scenario });
    writeFileSync(path.join(stack.projectDir, "notes.md"), "short note\n");

    await openProjectSession(page, stack);

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    await page.evaluate(() => {
      let mounted = false;
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (
              node instanceof Element &&
              (node.matches('[data-part="run-progress"]') ||
                node.querySelector('[data-part="run-progress"]') !== null)
            ) {
              mounted = true;
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      (
        globalThis as unknown as {
          __stopWatchingRunProgress: () => boolean;
        }
      ).__stopWatchingRunProgress = () => {
        observer.disconnect();
        return mounted;
      };
    });
    await composer.click();
    await page.keyboard.type("Read notes.md briefly");
    await page.getByRole("button", { name: "Send", exact: true }).click();

    await expect(page.getByText(answer)).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-part="run-progress"]')).toHaveCount(0);
    const everMounted = await page.evaluate(() => {
      const stop = (
        globalThis as unknown as {
          __stopWatchingRunProgress?: () => boolean;
        }
      ).__stopWatchingRunProgress;
      if (stop === undefined) {
        throw new Error("Run Progress MutationObserver was not installed");
      }
      return stop();
    });
    expect(everMounted).toBe(false);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
