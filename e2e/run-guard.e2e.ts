/**
 * Run Guard end to end: its budget controls persist, a budget stop waits for
 * Continue, and a stopped built-in Subagent reports through a localized notice.
 */
import { expect, test } from "@playwright/test";
import type { Scenario } from "@workspace/agent/testing";

import { PROJECT_NAME, postRpc, startStack } from "./harness";
import type { Stack } from "./harness";
import { openSidebarSection } from "./sidebar";

const COMPOSER_NAME = "What would you like to know?";
const FAKE_MODEL = /fake-fast/u;

const resultOf = (response: { json: unknown }): unknown =>
  (response.json as { json?: unknown }).json;

test.setTimeout(180_000);

test("Run Guard budgets save, reject invalid values, and keep Bot and Automation overrides", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;

  try {
    stack = await startStack();
    await page.goto(stack.loginUrl);
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings\/general$/u);

    const mainBudget = page.getByRole("spinbutton", {
      name: "Main session budget",
    });
    await expect(mainBudget).toHaveValue("");
    await mainBudget.fill("5");
    await expect(mainBudget).toHaveAttribute("aria-invalid", "true");
    await expect(
      page.getByRole("button", { name: "Save", exact: true })
    ).toHaveCount(0);

    await mainBudget.fill("10");
    await expect(mainBudget).not.toHaveAttribute("aria-invalid", "true");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Save", exact: true })
    ).toHaveCount(0);

    await page.reload();
    await expect(mainBudget).toHaveValue("10");
    const savedSettings = resultOf(await postRpc(stack, "setting/get", {})) as
      | { runGuard?: { mainBudgetTokens?: number } }
      | undefined;
    expect(savedSettings?.runGuard?.mainBudgetTokens).toBe(10_000);

    await mainBudget.fill("");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Save", exact: true })
    ).toHaveCount(0);
    await page.reload();
    await expect(mainBudget).toHaveValue("");
    const unlimitedSettings = resultOf(
      await postRpc(stack, "setting/get", {})
    ) as { runGuard?: { mainBudgetTokens?: number | null } } | undefined;
    expect(unlimitedSettings?.runGuard?.mainBudgetTokens).toBeNull();

    const bots = (
      resultOf(await postRpc(stack, "bot/list", {})) as
        | { bots?: { id: string }[] }
        | undefined
    )?.bots;
    const botId =
      bots?.find((bot) => bot.id === "default")?.id ?? bots?.[0]?.id;
    if (botId === undefined) {
      throw new Error("the Default Bot is missing");
    }

    await page.goto(
      new URL(`/bots/${botId}/settings/model`, stack.loginUrl).href
    );
    const override = page.getByRole("switch", {
      name: "Override global Run Guard",
    });
    await expect(override).not.toBeChecked();
    await override.click();

    const botMainBudget = page.getByRole("spinbutton", {
      name: "Main session budget",
    });
    await expect(botMainBudget).toBeVisible();
    await botMainBudget.fill("5");
    await expect(botMainBudget).toHaveAttribute("aria-invalid", "true");
    await expect(
      page.getByRole("button", { name: "Save", exact: true })
    ).toHaveCount(0);

    await botMainBudget.fill("25");
    const botAutomationBudget = page.getByRole("spinbutton", {
      name: "Automation budget",
    });
    const botSubagentBudget = page.getByRole("spinbutton", {
      name: "Subagent budget",
    });
    await botAutomationBudget.fill("5");
    await expect(botAutomationBudget).toHaveAttribute("aria-invalid", "true");
    await expect(
      page.getByRole("button", { name: "Save", exact: true })
    ).toHaveCount(0);
    await botAutomationBudget.fill("30");
    await botSubagentBudget.fill("40");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Save", exact: true })
    ).toHaveCount(0);

    await page.reload();
    await expect(botMainBudget).toHaveValue("25");
    await expect(botAutomationBudget).toHaveValue("30");
    await expect(botSubagentBudget).toHaveValue("40");
    const savedBot = resultOf(await postRpc(stack, "bot/get", { botId })) as
      | {
          bot?: {
            runGuard?: {
              mainBudgetTokens?: number;
              automationBudgetTokens?: number;
              subagentBudgetTokens?: number;
            } | null;
          };
        }
      | undefined;
    expect({
      main: savedBot?.bot?.runGuard?.mainBudgetTokens,
      automation: savedBot?.bot?.runGuard?.automationBudgetTokens,
      subagent: savedBot?.bot?.runGuard?.subagentBudgetTokens,
    }).toStrictEqual({
      main: 25_000,
      automation: 30_000,
      subagent: 40_000,
    });

    await override.click();
    await expect(botMainBudget).toHaveCount(0);
    await page.reload();
    await expect(override).not.toBeChecked();

    await page.goto(new URL("/automations/new", stack.loginUrl).href);
    await page
      .getByRole("textbox", { name: "Prompt" })
      .fill("Check the build.");
    await page.locator("#automation-model").click();
    await page.getByRole("option", { name: FAKE_MODEL }).click();

    const budget = page.locator("#automation-run-budget");
    await expect(budget).toContainText("Inherit Bot / global");
    await budget.click();
    await page.getByRole("option", { name: "Unlimited" }).click();
    await expect(budget).toContainText("Unlimited");
    await expect(page.getByRole("spinbutton", { name: "Custom" })).toHaveCount(
      0
    );

    await budget.click();
    await page.getByRole("option", { name: "Custom" }).click();
    const automationBudget = page.getByRole("spinbutton", {
      name: "Custom",
    });
    await automationBudget.fill("5");
    await expect(automationBudget).toHaveAttribute("aria-invalid", "true");
    await expect(
      page.getByRole("button", { name: "Create", exact: true })
    ).toBeDisabled();

    await automationBudget.fill("20");
    await expect(automationBudget).not.toHaveAttribute("aria-invalid", "true");
    await expect(
      page.getByRole("button", { name: "Create", exact: true })
    ).toBeEnabled();
    await page.getByRole("button", { name: "Create", exact: true }).click();

    await expect(page).toHaveURL(/\/automations\/[0-9a-f-]+$/u);
    const automationId = page.url().split("/").at(-1);
    if (automationId === undefined) {
      throw new Error("the Automation page has no id");
    }
    await expect(budget).toContainText("Custom");
    await expect(automationBudget).toHaveValue("20");
    await page.reload();
    await expect(budget).toContainText("Custom");
    await expect(automationBudget).toHaveValue("20");
    const savedAutomation = resultOf(
      await postRpc(stack, "automation/get", { automationId })
    ) as
      | {
          automation?: { runGuard?: { budgetTokens?: number | null } | null };
        }
      | undefined;
    expect(savedAutomation?.automation?.runGuard?.budgetTokens).toBe(20_000);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("Run Guard stops a budgeted turn and Continue resumes without a new user bubble", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const message = "Run this guarded turn";
  const stoppedAnswer = "This answer crossed the budget.";
  const continuedAnswer = "Continued after the guard.";
  const scenario: Scenario = {
    name: "run-guard-continue",
    models: ["fake-fast"],
    rules: [
      {
        when: { stream: false },
        answer: "Run Guard session",
        usage: { inputTokens: 100, outputTokens: 10 },
      },
      {
        when: { stream: true },
        answer: stoppedAnswer,
        usage: { inputTokens: 11_000, outputTokens: 0 },
      },
      {
        when: { stream: true },
        answer: continuedAnswer,
        usage: { inputTokens: 100, outputTokens: 20 },
      },
    ],
  };

  try {
    stack = await startStack({ scenario });
    await page.goto(stack.loginUrl);
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();
    const saved = await postRpc(stack, "setting/update", {
      runGuard: {
        mainBudgetTokens: 10_000,
        automationBudgetTokens: 300_000,
        subagentBudgetTokens: 200_000,
        maxStepsFuse: 500,
      },
    });
    expect(saved.status).toBe(200);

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
    await composer.click();
    await page.keyboard.type(message);
    await page.getByRole("button", { name: "Send", exact: true }).click();

    await expect(
      page.locator(
        '[data-slot="assistant-message"][data-turn-status="interrupted"]'
      )
    ).toHaveCount(1);
    await expect(
      page.getByText("Run Guard reached the Equivalent Tokens budget.")
    ).toHaveCount(2);
    await expect(
      page.locator('[data-part="run-guard-interrupted-bar"]')
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Continue", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("log").getByText(message)).toHaveCount(1);

    await page.getByRole("button", { name: "Continue", exact: true }).click();

    await expect(
      page.locator('[data-slot="assistant-message"][data-turn-status="done"]')
    ).toHaveCount(1);
    await expect(page.getByText(continuedAnswer)).toBeVisible();
    await expect(
      page.locator(
        '[data-slot="assistant-message"][data-turn-status="interrupted"]'
      )
    ).toHaveCount(1);
    await expect(page.getByRole("log").getByText(message)).toHaveCount(1);
    await expect(
      page.locator('[data-part="run-guard-interrupted-bar"]')
    ).toHaveCount(0);

    await page.reload();
    await expect(
      page.locator('[data-slot="assistant-message"][data-turn-status="done"]')
    ).toHaveCount(1);
    await expect(
      page.locator(
        '[data-slot="assistant-message"][data-turn-status="interrupted"]'
      )
    ).toHaveCount(1);
    await expect(page.getByRole("log").getByText(message)).toHaveCount(1);
    await expect(page.getByText(continuedAnswer)).toBeVisible();
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});

test("a Run Guard stopped built-in Subagent notice is localized on screen", async ({
  page,
}) => {
  let stack: Stack | undefined;
  let failed = false;
  const prompt = "Start a subagent that loops";
  const parentAnswer = "Started AGENT-1. It will report when it is done.";
  const noticeAnswer = "I saw the subagent stop.";
  const scenario: Scenario = {
    name: "run-guard-subagent",
    models: ["fake-fast"],
    rules: [
      { when: { stream: false }, answer: "Subagent guard" },
      {
        when: {
          stream: true,
          bodyContains: "launched by a parent agent",
        },
        answer: "The child had already found the router.",
        usage: { inputTokens: 11_000, outputTokens: 0 },
      },
      {
        when: { stream: true, bodyContains: "settled: interrupted" },
        answer: noticeAnswer,
        usage: { inputTokens: 100, outputTokens: 10 },
      },
      {
        when: { stream: true, bodyContains: "settled: interrupted" },
        answer: noticeAnswer,
        usage: { inputTokens: 100, outputTokens: 10 },
      },
      {
        when: { stream: true },
        toolCall: {
          id: "call_run_guard_subagent",
          name: "create-subagent",
          args: {
            subagent_type: "explore",
            description: "Find the router",
            prompt: "Find where the HTTP router is defined.",
          },
        },
      },
      {
        when: { stream: true },
        answer: parentAnswer,
        usage: { inputTokens: 100, outputTokens: 10 },
      },
      {
        when: { stream: true },
        answer: noticeAnswer,
        usage: { inputTokens: 100, outputTokens: 10 },
      },
    ],
  };

  try {
    stack = await startStack({ scenario });
    await page.goto(stack.loginUrl);
    await openSidebarSection(page, "Projects");
    await expect(page.getByText("No projects", { exact: true })).toBeVisible();
    const saved = await postRpc(stack, "setting/update", {
      runGuard: {
        mainBudgetTokens: null,
        automationBudgetTokens: 300_000,
        subagentBudgetTokens: 10_000,
        maxStepsFuse: 500,
      },
    });
    expect(saved.status).toBe(200);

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
    await composer.click();
    await page.keyboard.type(prompt);
    await page.getByRole("button", { name: "Send", exact: true }).click();

    await expect(page.getByText("Subagent stopped")).toBeVisible();
    await expect(
      page.getByText("Run Guard reached the Equivalent Tokens budget.")
    ).toBeVisible();
    await expect(
      page.getByText("Stopped by Run Guard", { exact: false })
    ).toHaveCount(0);
    await expect(
      page.getByText("Reached the Equivalent Tokens budget (11k / 10k).", {
        exact: false,
      })
    ).toHaveCount(0);

    await page.evaluate(() => {
      localStorage.setItem("lang", "zh-CN");
    });
    await page.reload();

    await expect(page.getByText("子代理已拦停")).toBeVisible();
    await expect(
      page.getByText("运行护栏达到等效 Token 单次预算上限。")
    ).toBeVisible();
    await expect(
      page.getByText("Stopped by Run Guard", { exact: false })
    ).toHaveCount(0);
    await expect(
      page.getByText("Reached the Equivalent Tokens budget", { exact: false })
    ).toHaveCount(0);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
});
