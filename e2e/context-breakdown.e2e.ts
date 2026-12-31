/**
 * The Context Breakdown in a real browser.
 *
 * A run of two turns fills the Context Popover with the parts of the window,
 * and the statistics Popover with the speed and cache chart. The case proves what a
 * unit render cannot: the request reaches the endpoint, the composition grid
 * and the rows arrive, a category opens on click, the pointer moves the chart
 * from one turn to the other, and both themes draw the palette tokens.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { PROJECT_NAME, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

/** The Composer is reachable by its own placeholder (`composer/editor.tsx`). */
const COMPOSER_NAME = "What would you like to know?";

/** The chart is named by its label; the card follows the pointer. */
const CHART_NAME = "Output speed and cache hit rate of the recent turns";

test("the Context Breakdown and the speed chart in both themes", async ({
  page,
}) => {
  let stack: Stack | undefined;

  try {
    stack = await startStack({
      scenario: {
        models: ["fake-fast"],
        name: "context-breakdown",
        rules: [
          // Title generation is not a stream; split it off so it does not eat
          // the rule of the first answer.
          { answer: "Context view", when: { stream: false } },
          {
            answer: "The first answer streams a few words to fill the window.",
            slow: { chunkMs: 4 },
            usage: { inputTokens: 900, outputTokens: 40 },
            when: { stream: true },
          },
          {
            answer: "The second answer streams a few more words for the chart.",
            slow: { chunkMs: 4 },
            usage: { inputTokens: 1400, outputTokens: 60 },
            when: { stream: true },
          },
        ],
      },
    });

    // The project guide is one Context File of the breakdown.
    writeFileSync(
      path.join(stack.projectDir, "AGENTS.md"),
      "Read the project guide first.\n"
    );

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

    const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
    const sendButton = page.getByRole("button", { name: "Send" });

    await composer.click();
    await page.keyboard.type("First question");
    await sendButton.click();
    await expect(
      page.getByText("The first answer streams a few words to fill the window.")
    ).toBeVisible();

    await composer.click();
    await page.keyboard.type("Second question");
    await sendButton.click();
    await expect(
      page.getByText(
        "The second answer streams a few more words for the chart."
      )
    ).toBeVisible();

    await page.getByRole("button", { name: "Context window usage" }).click();
    // The pointer may land on a row as the panel opens; park it first.
    await page.mouse.move(0, 0);
    // The context Popover is one surface; the session panel names other Files.
    const contextPanel = page.getByRole("dialog", { name: "Context Window" });
    await expect(contextPanel.getByText("System Prompt")).toBeVisible();
    await expect(
      contextPanel.getByText("Files", { exact: true })
    ).toBeVisible();
    await expect(contextPanel.getByText("Conversation")).toBeVisible();
    await expect(contextPanel.getByText("Unused")).toBeVisible();

    // The big number and the footer follow the pointer before a pick.
    const selected = contextPanel.locator('[data-slot="context-selected"]');
    await expect(selected).toContainText("Tools");
    await expect(
      contextPanel.getByText(/Tools · .* of the window/u)
    ).toBeVisible();
    await contextPanel.getByRole("button", { name: /System Prompt/u }).hover();
    await expect(selected).toContainText("System Prompt");
    await expect(
      contextPanel.getByText(/System Prompt · .* of the window/u)
    ).toBeVisible();
    // Every other row fades while the pointer names this one.
    await expect(contextPanel.locator("li.opacity-40")).toHaveCount(6);
    await page.mouse.move(0, 0);
    await expect(selected).toContainText("Tools");
    await expect(contextPanel.locator("li.opacity-40")).toHaveCount(0);

    // A block carries the same preview as its row.
    const grid = contextPanel.locator('[data-slot="context-grid"]');
    await grid.locator("span").first().hover();
    await expect(selected).toContainText("System Prompt");
    await expect(contextPanel.locator("li.opacity-40")).toHaveCount(6);
    await page.mouse.move(0, 0);
    await expect(contextPanel.locator("li.opacity-40")).toHaveCount(0);

    // One category stays open at a time; Files names its guide by file.
    await contextPanel.getByRole("button", { name: /Files/u }).click();
    await expect(contextPanel.getByText("AGENTS.md").first()).toBeVisible();

    // A second pick of the open row closes its details.
    await contextPanel.getByRole("button", { name: /Files/u }).click();
    await expect(contextPanel.getByText("AGENTS.md")).toHaveCount(0);
    await contextPanel.getByRole("button", { name: /Files/u }).click();
    await expect(contextPanel.getByText("AGENTS.md").first()).toBeVisible();

    // The speed chart lives behind the performance button.
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Session statistics" }).click();
    const performancePanel = page.getByRole("dialog", {
      name: "Session statistics",
    });
    await expect(performancePanel.getByText("Turns / Steps")).toBeVisible();

    // The latest turn is the reading until the pointer names another.
    const chart = page.locator(`figure[aria-label="${CHART_NAME}"]`);
    await chart.scrollIntoViewIfNeeded();
    await expect(performancePanel.getByText("Turn 2")).toBeVisible();
    const box = await chart.boundingBox();
    if (box === null) {
      throw new Error("the chart has no box");
    }
    // The chart keeps a small margin so an edge dot draws whole. Move the
    // pointer inside the plot area, not into that margin.
    await page.mouse.move(box.x + 6, box.y + box.height / 2);
    await expect(performancePanel.getByText("Turn 1")).toBeVisible();
    await expect(performancePanel.getByText("Output 40")).toBeVisible();
    await page.mouse.move(box.x + box.width - 6, box.y + box.height / 2);
    await expect(performancePanel.getByText("Turn 2")).toBeVisible();
    await expect(performancePanel.getByText("Output 60")).toBeVisible();

    // The palette carries both modes; the same rows must read in the dark.
    await page.evaluate(() => {
      localStorage.setItem("theme", "dark");
    });
    await page.reload();
    await page.getByRole("button", { name: "Context window usage" }).click();
    await page.mouse.move(0, 0);
    const darkContext = page.getByRole("dialog", { name: "Context Window" });
    await expect(darkContext.getByText("System Prompt")).toBeVisible();
    await expect(darkContext.getByText("Unused")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Session statistics" }).click();
    const darkPanel = page.getByRole("dialog", { name: "Session statistics" });
    const darkChart = page.locator(`figure[aria-label="${CHART_NAME}"]`);
    await darkChart.scrollIntoViewIfNeeded();
    await expect(darkPanel.getByText("Turns / Steps")).toBeVisible();
    await expect(darkChart).toBeVisible();
  } finally {
    await stack?.stop();
  }
});
