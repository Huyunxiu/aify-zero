/**
 * Live verification driver for Run Guard.
 *
 * Starts four fresh real stacks (temp HOME/DB, fake provider, real API, Vite
 * web) through e2e/harness.ts and drives them through Chromium. It writes
 * evidence under .e2e/verify/evidence/<stamp>-run-guard/ and keeps stack logs
 * in .e2e/runs/.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/run-guard.ts
 */
// Live RPC and provider read-backs are untyped JSON. This driver checks each
// field it reads at runtime.
/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-call, typescript/no-unsafe-return */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Browser, BrowserContext, Page } from "@playwright/test";
import type { Scenario } from "@workspace/agent/testing";

import { postRpc, startStack } from "../../../e2e/harness";
import type { Stack } from "../../../e2e/harness";
import { openSidebarSection } from "../../../e2e/sidebar";
import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

configurePlaywrightEnv();
// Configure the browser paths before `@playwright/test` loads.
const { chromium, expect: baseExpect } = await import("@playwright/test");

const ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));
const STAMP = new Date().toISOString().replace(/[:.]/gu, "-");
const EVIDENCE = join(ROOT, ".e2e", "verify", "evidence", `run-guard-${STAMP}`);
mkdirSync(EVIDENCE, { recursive: true });
const PROGRESS = join(EVIDENCE, "progress.log");
const expect = baseExpect.configure({ timeout: 20_000 });

const COMPOSER_NAME = "What would you like to know?";
const PROJECT_NAME = "E2E project";

type CheckResult = {
  readonly id: string;
  readonly name: string;
  readonly status: "PASS" | "FAIL";
  readonly details?: unknown;
  readonly error?: string;
};

const results: CheckResult[] = [];
let activePage: Page | undefined;

const log = (line: string): void => {
  const entry = `[${new Date().toISOString()}] ${line}`;
  appendFileSync(PROGRESS, `${entry}\n`);
  console.log(entry);
};

const writeJson = (name: string, value: unknown): string => {
  const path = join(EVIDENCE, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
};

const writeText = (name: string, value: string): string => {
  const path = join(EVIDENCE, name);
  writeFileSync(path, value);
  return path;
};

const screenshot = async (page: Page, name: string): Promise<string> => {
  const path = join(EVIDENCE, name);
  await page.screenshot({ path, fullPage: true });
  log(`SHOT ${path}`);
  return path;
};

const bodyText = async (page: Page): Promise<string> =>
  (await page.locator("body").textContent()) ?? "";

const check = async (
  id: string,
  name: string,
  drive: () => Promise<unknown> | unknown
): Promise<unknown> => {
  try {
    const details = await drive();
    results.push({ details, id, name, status: "PASS" });
    log(`PASS ${id} ${name}`);
    return details;
  } catch (error) {
    const text =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    results.push({ error: text, id, name, status: "FAIL" });
    log(`FAIL ${id} ${name}: ${text}`);
    if (activePage !== undefined) {
      try {
        await activePage.screenshot({
          path: join(EVIDENCE, `fail-${id}.png`),
          fullPage: true,
        });
      } catch {
        // The page may already be closed.
      }
      try {
        writeText(`fail-${id}.txt`, await bodyText(activePage));
      } catch {
        // The page may already be closed.
      }
    }
    return undefined;
  }
};

const appUrl = (stack: Stack, path: string): string =>
  new URL(path, stack.loginUrl).href;

const rpcOf =
  (stack: Stack) =>
  async (route: string, body: unknown): Promise<any> => {
    const response = await postRpc(stack, route, body);
    if (response.status !== 200) {
      throw new Error(
        `RPC ${route} returned HTTP ${response.status}: ${JSON.stringify(response.json).slice(0, 800)}`
      );
    }
    return (response.json as { json?: unknown }).json;
  };

const newPage = async (
  browser: Browser,
  tag: string
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { height: 900, width: 1280 },
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    log(`[${tag}] pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") {
      log(`[${tag}] console.error: ${message.text()}`);
    }
  });
  return { context, page };
};

const openApp = async (page: Page, stack: Stack): Promise<void> => {
  await page.goto(stack.loginUrl);
  await openSidebarSection(page, "Projects");
  await expect(page.getByText("No projects", { exact: true })).toBeVisible({
    timeout: 90_000,
  });
};

const createProjectAndSession = async (
  page: Page,
  stack: Stack
): Promise<void> => {
  await page.goto(appUrl(stack, "/"));
  await openSidebarSection(page, "Projects");
  await expect(page.getByRole("button", { name: "New project" })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByPlaceholder("My project").fill(PROJECT_NAME);
  await page
    .getByPlaceholder("/Users/me/code/my-project")
    .fill(stack.projectDir);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(
    page.getByText(PROJECT_NAME, { exact: true }).first()
  ).toBeVisible({ timeout: 30_000 });
  await page.getByText(PROJECT_NAME, { exact: true }).first().hover();
  await page
    .getByRole("button", { name: "New session in this project" })
    .click();
  await expect(page.getByRole("textbox", { name: COMPOSER_NAME })).toBeVisible({
    timeout: 30_000,
  });
};

const sendMessage = async (page: Page, text: string): Promise<void> => {
  const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
  await composer.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};

const readSessionState = async (
  rpc: (route: string, body: unknown) => Promise<any>,
  sessionId: string
): Promise<any> => {
  const session = await rpc("session/getSession", { sessionId });
  const turns = await rpc("session/listSessionTurns", { sessionId });
  const transcript = await rpc("session/listSessionTranscript", {
    limit: 100,
    sessionId,
  });
  return { session, transcript, turns };
};

const summarizeTurns = (
  turns: readonly any[]
): readonly Record<string, unknown>[] =>
  turns.map((turn) => ({
    id: turn.id,
    interruptDetail: turn.interruptDetail,
    interruptReason: turn.interruptReason,
    parentId: turn.parentId,
    status: turn.status,
    type: turn.type,
  }));

const collectSessionIds = (
  value: unknown,
  into = new Set<string>()
): Set<string> => {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectSessionIds(item, into);
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "sessionId" && typeof item === "string") {
        into.add(item);
      } else {
        collectSessionIds(item, into);
      }
    }
  }
  return into;
};

/* -------------------------------------------------------------------------- */
/* Scenario 1: Global Settings, Bot settings, Automation budget controls      */
/* -------------------------------------------------------------------------- */

async function scenarioSettings(browser: Browser): Promise<void> {
  let stack: Stack | undefined;
  let context: BrowserContext | undefined;
  try {
    stack = await startStack();
    log(`STACK settings api=${stack.apiUrl} data=${stack.dataDir}`);
    const opened = await newPage(browser, "settings");
    ({ context } = opened);
    const { page } = opened;
    activePage = page;
    const rpc = rpcOf(stack);
    await openApp(page, stack);

    await check(
      "1.1",
      "Global Settings General: invalid blocks Save, 10k saves + reload persists, Unlimited clears; setting/get read-back",
      async () => {
        await page.getByRole("button", { name: "Settings" }).click();
        await expect(page).toHaveURL(/\/settings\/general$/u);
        const main = page.getByRole("spinbutton", {
          name: "Main session budget",
        });
        const automation = page.getByRole("spinbutton", {
          name: "Automation budget",
        });
        const subagent = page.getByRole("spinbutton", {
          name: "Subagent budget",
        });
        await expect(main).toHaveValue("");
        const initial = {
          automation: await automation.inputValue(),
          main: await main.inputValue(),
          subagent: await subagent.inputValue(),
        };
        await main.fill("5");
        await expect(main).toHaveAttribute("aria-invalid", "true");
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        const invalidShot = await screenshot(page, "01-global-invalid.png");

        await main.fill("10");
        await expect(main).not.toHaveAttribute("aria-invalid", "true");
        const save = page.getByRole("button", { name: "Save", exact: true });
        await expect(save).toBeVisible();
        await save.click();
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        await page.reload();
        await expect(main).toHaveValue("10");
        const saved = await rpc("setting/get", {});
        if (saved?.runGuard?.mainBudgetTokens !== 10_000) {
          throw new Error(
            `setting/get mainBudgetTokens after save: ${JSON.stringify(saved?.runGuard)}`
          );
        }
        const savedShot = await screenshot(page, "02-global-saved-10k.png");

        await main.fill("");
        await expect(save).toBeVisible();
        await save.click();
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        await page.reload();
        await expect(main).toHaveValue("");
        const cleared = await rpc("setting/get", {});
        if (cleared?.runGuard?.mainBudgetTokens !== null) {
          throw new Error(
            `setting/get mainBudgetTokens after clear: ${JSON.stringify(cleared?.runGuard)}`
          );
        }
        const clearedShot = await screenshot(page, "03-global-unlimited.png");
        const readbackPath = writeJson("readback-settings.json", {
          cleared: cleared?.runGuard,
          initial,
          saved: saved?.runGuard,
        });
        return {
          cleared: cleared?.runGuard,
          initial,
          readbackPath,
          saved: saved?.runGuard,
          screenshots: [invalidShot, savedShot, clearedShot],
        };
      }
    );

    await check(
      "1.2",
      "Bot Model & Prompt: override toggle, three budgets, invalid blocks Save, save + reload + bot/get, toggle off + reload",
      async () => {
        const botList = await rpc("bot/list", {});
        const bots = (botList?.bots ?? []) as { id: string }[];
        const botId =
          bots.find((bot) => bot.id === "default")?.id ?? bots[0]?.id;
        if (botId === undefined) {
          throw new Error(
            `bot/list returned no bots: ${JSON.stringify(botList)}`
          );
        }
        await page.goto(appUrl(stack!, `/bots/${botId}/settings/model`));
        const override = page.getByRole("switch", {
          name: "Override global Run Guard",
        });
        await expect(override).not.toBeChecked();
        const inheritShot = await screenshot(page, "04-bot-inherit.png");

        await override.click();
        await expect(override).toBeChecked();
        await expect
          .poll(
            async () => {
              const body = await rpc("bot/get", { botId });
              return body?.bot?.runGuard ?? null;
            },
            { timeout: 15_000 }
          )
          .not.toBeNull();
        const main = page.getByRole("spinbutton", {
          name: "Main session budget",
        });
        const automation = page.getByRole("spinbutton", {
          name: "Automation budget",
        });
        const subagent = page.getByRole("spinbutton", {
          name: "Subagent budget",
        });
        await expect(main).toBeVisible();

        await main.fill("5");
        await expect(main).toHaveAttribute("aria-invalid", "true");
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        const invalidMainShot = await screenshot(
          page,
          "05-bot-invalid-main.png"
        );

        await main.fill("25");
        await automation.fill("5");
        await expect(automation).toHaveAttribute("aria-invalid", "true");
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);

        await automation.fill("30");
        await subagent.fill("5");
        await expect(subagent).toHaveAttribute("aria-invalid", "true");
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        const invalidSubagentShot = await screenshot(
          page,
          "06-bot-invalid-subagent.png"
        );

        await subagent.fill("40");
        await expect(subagent).not.toHaveAttribute("aria-invalid", "true");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        await page.reload();
        await expect(override).toBeChecked();
        await expect(
          page.getByRole("spinbutton", { name: "Main session budget" })
        ).toHaveValue("25");
        await expect(
          page.getByRole("spinbutton", { name: "Automation budget" })
        ).toHaveValue("30");
        await expect(
          page.getByRole("spinbutton", { name: "Subagent budget" })
        ).toHaveValue("40");
        const savedBot = await rpc("bot/get", { botId });
        const guard = savedBot?.bot?.runGuard;
        const values = {
          automation: guard?.automationBudgetTokens,
          main: guard?.mainBudgetTokens,
          subagent: guard?.subagentBudgetTokens,
        };
        if (
          values.main !== 25_000 ||
          values.automation !== 30_000 ||
          values.subagent !== 40_000
        ) {
          throw new Error(
            `bot/get runGuard after save: ${JSON.stringify(guard)}`
          );
        }
        const savedShot = await screenshot(page, "07-bot-saved.png");

        await override.click();
        await expect(override).not.toBeChecked();
        await expect(
          page.getByRole("spinbutton", { name: "Main session budget" })
        ).toHaveCount(0);
        await page.reload();
        await expect(override).not.toBeChecked();
        await expect(
          page.getByRole("spinbutton", { name: "Main session budget" })
        ).toHaveCount(0);
        const clearedBot = await rpc("bot/get", { botId });
        if ((clearedBot?.bot?.runGuard ?? null) !== null) {
          throw new Error(
            `bot/get runGuard after toggle off: ${JSON.stringify(clearedBot?.bot?.runGuard)}`
          );
        }
        const clearedShot = await screenshot(
          page,
          "08-bot-inherit-restored.png"
        );
        const readbackPath = writeJson("readback-bot.json", {
          botId,
          cleared: clearedBot?.bot?.runGuard ?? null,
          saved: guard,
        });
        return {
          botId,
          readbackPath,
          screenshots: [
            inheritShot,
            invalidMainShot,
            invalidSubagentShot,
            savedShot,
            clearedShot,
          ],
          values,
        };
      }
    );

    await check(
      "1.3",
      "Automation: inherit / unlimited / custom modes, invalid blocks Create, custom 20k saves + reload persists, automation/get read-back, appears in overview",
      async () => {
        await page.goto(appUrl(stack!, "/automations/new"));
        await page
          .getByRole("textbox", { name: "Prompt" })
          .fill("Check the build.");
        await page.locator("#automation-model").click();
        await page.getByRole("option", { name: /fake-fast/u }).click();

        const budget = page.locator("#automation-run-budget");
        await expect(budget).toContainText("Inherit Bot / global");
        const inheritShot = await screenshot(page, "09-automation-inherit.png");
        await budget.click();
        await page.getByRole("option", { name: "Unlimited" }).click();
        await expect(budget).toContainText("Unlimited");
        await expect(
          page.getByRole("spinbutton", { name: "Custom" })
        ).toHaveCount(0);
        const unlimitedShot = await screenshot(
          page,
          "10-automation-unlimited.png"
        );

        await budget.click();
        await page.getByRole("option", { name: "Custom" }).click();
        const custom = page.getByRole("spinbutton", { name: "Custom" });
        await expect(custom).toBeVisible();
        await custom.fill("5");
        await expect(custom).toHaveAttribute("aria-invalid", "true");
        await expect(
          page.getByRole("button", { name: "Create", exact: true })
        ).toBeDisabled();
        const invalidShot = await screenshot(
          page,
          "11-automation-custom-invalid.png"
        );

        await custom.fill("20");
        await expect(custom).not.toHaveAttribute("aria-invalid", "true");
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
        await expect(custom).toHaveValue("20");
        await page.reload();
        await expect(budget).toContainText("Custom");
        await expect(
          page.getByRole("spinbutton", { name: "Custom" })
        ).toHaveValue("20");
        const saved = await rpc("automation/get", { automationId });
        if (saved?.automation?.runGuard?.budgetTokens !== 20_000) {
          throw new Error(
            `automation/get runGuard: ${JSON.stringify(saved?.automation?.runGuard)}`
          );
        }
        const savedShot = await screenshot(
          page,
          "12-automation-custom-saved.png"
        );
        await page.goto(appUrl(stack!, "/automations"));
        await page
          .getByText("Check the build.")
          .first()
          .waitFor({ state: "visible", timeout: 30_000 });
        const overviewShot = await screenshot(
          page,
          "13-automations-overview.png"
        );
        const readbackPath = writeJson("readback-automation.json", {
          automation: saved?.automation,
        });
        return {
          automationId,
          readbackPath,
          screenshots: [
            inheritShot,
            unlimitedShot,
            invalidShot,
            savedShot,
            overviewShot,
          ],
        };
      }
    );

    await check(
      "1.4",
      "zh-CN: Settings General Run Guard labels + invalid copy, Bot and Automation budget labels localized, no raw English budget copy",
      async () => {
        await page.goto(appUrl(stack!, "/settings/general"));
        await page.evaluate(() => {
          localStorage.setItem("lang", "zh-CN");
        });
        await page.reload();
        const main = page.getByRole("spinbutton", {
          name: "主会话单次预算",
        });
        const automation = page.getByRole("spinbutton", {
          name: "自动化单次预算",
        });
        const subagent = page.getByRole("spinbutton", {
          name: "子代理单次预算",
        });
        await expect(main).toHaveValue("");
        await expect(automation).toHaveValue("300");
        await expect(subagent).toHaveValue("200");
        await expect(page.getByText("运行护栏", { exact: true })).toBeVisible();
        const settingsBody = await bodyText(page);
        for (const raw of [
          "Run Guard",
          "Main session budget",
          "Automation budget",
          "Subagent budget",
        ]) {
          if (settingsBody.includes(raw)) {
            throw new Error(
              `zh-CN General settings shows raw English "${raw}"`
            );
          }
        }
        await main.fill("5");
        await expect(main).toHaveAttribute("aria-invalid", "true");
        await expect(
          page.getByRole("button", { name: "保存", exact: true })
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        const invalidShot = await screenshot(
          page,
          "14-zh-settings-run-guard-invalid.png"
        );
        await main.fill("");
        await expect(
          page.getByRole("button", { name: "保存", exact: true })
        ).toHaveCount(0);
        const settingsShot = await screenshot(
          page,
          "15-zh-settings-general.png"
        );

        const botList = await rpc("bot/list", {});
        const bots = (botList?.bots ?? []) as { id: string }[];
        const botId =
          bots.find((bot) => bot.id === "default")?.id ?? bots[0]?.id;
        await page.goto(appUrl(stack!, `/bots/${botId}/settings/model`));
        const zhOverride = page.getByRole("switch", {
          name: "覆盖全局设置",
        });
        await expect(zhOverride).not.toBeChecked();
        const botBody = await bodyText(page);
        for (const raw of ["Run Guard", "Override global Run Guard"]) {
          if (botBody.includes(raw)) {
            throw new Error(`zh-CN Bot settings shows raw English "${raw}"`);
          }
        }
        const botShot = await screenshot(page, "16-zh-bot-run-guard.png");

        await page.goto(appUrl(stack!, "/automations/new"));
        await expect(page.locator("#automation-run-budget")).toContainText(
          "跟随 Bot / 全局"
        );
        const automationBody = await bodyText(page);
        for (const raw of [
          "Equivalent Tokens budget",
          "Inherit Bot / global",
        ]) {
          if (automationBody.includes(raw)) {
            throw new Error(`zh-CN Automation form shows raw English "${raw}"`);
          }
        }
        const automationShot = await screenshot(
          page,
          "17-zh-automation-budget.png"
        );
        return {
          screenshots: [invalidShot, settingsShot, botShot, automationShot],
          values: { automation: "300", main: "", subagent: "200" },
        };
      }
    );
  } finally {
    activePage = undefined;
    await context?.close();
    await stack?.stop({ keep: true });
  }
}

/* -------------------------------------------------------------------------- */
/* Scenario 2: main session budget stop + Continue + zh-CN + ordinary message */
/* -------------------------------------------------------------------------- */

async function scenarioMain(browser: Browser): Promise<void> {
  let stack: Stack | undefined;
  let context: BrowserContext | undefined;
  const message = "Run this guarded turn";
  const stoppedAnswer = "This answer crossed the budget.";
  const continuedAnswer = "Continued after the guard.";
  const ordinaryAnswer = "Ordinary follow-up works.";
  const follow = "Send an ordinary follow-up";
  const scenario: Scenario = {
    name: "run-guard-main-budget",
    models: ["fake-fast"],
    rules: [
      {
        when: { stream: false },
        answer: "Budgeted session",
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
      {
        when: { stream: true },
        answer: ordinaryAnswer,
        usage: { inputTokens: 100, outputTokens: 10 },
      },
    ],
  };
  let sessionId = "";

  try {
    stack = await startStack({ scenario });
    log(`STACK main api=${stack.apiUrl} data=${stack.dataDir}`);
    const opened = await newPage(browser, "main");
    ({ context } = opened);
    const { page } = opened;
    activePage = page;
    const rpc = rpcOf(stack);
    await openApp(page, stack);

    await check(
      "2.1",
      "Global Settings General saves main budget 10k through the UI; setting/get read-back = 10000",
      async () => {
        await page.getByRole("button", { name: "Settings" }).click();
        await expect(page).toHaveURL(/\/settings\/general$/u);
        const main = page.getByRole("spinbutton", {
          name: "Main session budget",
        });
        await main.fill("10");
        const save = page.getByRole("button", { name: "Save", exact: true });
        await save.click();
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        const settings = await rpc("setting/get", {});
        if (settings?.runGuard?.mainBudgetTokens !== 10_000) {
          throw new Error(
            `setting/get after UI save: ${JSON.stringify(settings?.runGuard)}`
          );
        }
        const shot = await screenshot(page, "20-main-budget-saved.png");
        return { runGuard: settings.runGuard, screenshots: [shot] };
      }
    );

    await check(
      "2.2",
      "Send through the real composer with main budget 10k: interrupted status/notice + Continue bar + one user bubble; persisted session/turn/transcript read-back has reason budget and detail",
      async () => {
        await createProjectAndSession(page, stack!);
        await sendMessage(page, message);
        const interrupted = page.locator(
          '[data-slot="assistant-message"][data-turn-status="interrupted"]'
        );
        await expect(interrupted).toHaveCount(1, { timeout: 90_000 });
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
        const shot = await screenshot(page, "21-main-interrupted-en.png");
        const domPath = writeText(
          "dom-main-interrupted-en.txt",
          await bodyText(page)
        );

        const list = await rpc("session/listSessions", { direction: "desc" });
        const sessions = (list?.sessions ?? []) as { id: string }[];
        if (sessions.length !== 1) {
          throw new Error(
            `expected one main session, got ${JSON.stringify(sessions.map((s) => s.id))}`
          );
        }
        sessionId = sessions[0]!.id;
        const state = await readSessionState(rpc, sessionId);
        const userTurns = state.turns.filter(
          (turn: any) => turn.type === "user"
        );
        const assistantTurns = state.turns.filter(
          (turn: any) => turn.type === "assistant"
        );
        const interruptedTurns = assistantTurns.filter(
          (turn: any) => turn.status === "interrupted"
        );
        if (userTurns.length !== 1) {
          throw new Error(`expected 1 user turn, got ${userTurns.length}`);
        }
        if (interruptedTurns.length !== 1) {
          throw new Error(
            `expected 1 interrupted assistant turn, got ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        const [iturn] = interruptedTurns;
        if (iturn.interruptReason !== "budget") {
          throw new Error(
            `interruptReason: ${JSON.stringify(iturn.interruptReason)}`
          );
        }
        if (
          iturn.interruptDetail !==
          "Reached the Equivalent Tokens budget (11k / 10k)."
        ) {
          throw new Error(
            `interruptDetail: ${JSON.stringify(iturn.interruptDetail)}`
          );
        }
        if (state.session?.session?.status !== "interrupted") {
          throw new Error(
            `session status: ${JSON.stringify(state.session?.session?.status)}`
          );
        }
        const items = state.transcript.items as any[];
        const interruptedItem = items.find(
          (item) => item.type === "assistant" && item.status === "interrupted"
        );
        if (interruptedItem === undefined) {
          throw new Error(
            `no interrupted transcript item: ${JSON.stringify(items.map((i) => ({ id: i.id, status: i.status, type: i.type })))}`
          );
        }
        if (
          interruptedItem.detail?.interruptReason !== "budget" ||
          interruptedItem.detail?.interruptDetail !==
            "Reached the Equivalent Tokens budget (11k / 10k)."
        ) {
          throw new Error(
            `transcript item detail: ${JSON.stringify(interruptedItem.detail)}`
          );
        }
        const userItems = items.filter((item) => item.type === "user");
        if (userItems.length !== 1) {
          throw new Error(
            `expected 1 user transcript item, got ${JSON.stringify(items.map((i) => ({ id: i.id, status: i.status, type: i.type })))}`
          );
        }
        const readback = writeJson("readback-main-interrupted.json", state);
        return {
          domPath,
          readback,
          screenshots: [shot],
          sessionId,
          sessionStatus: state.session?.session?.status,
          transcriptItems: items.map((i) => ({
            id: i.id,
            parentId: i.parentId,
            status: i.status,
            type: i.type,
          })),
          turns: summarizeTurns(state.turns),
          userTurnCount: userTurns.length,
        };
      }
    );

    await check(
      "2.3",
      "Reload after guard stop: interrupted turn, localized notice, Continue bar, and one user bubble persist (en-US)",
      async () => {
        await page.reload();
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="interrupted"]'
          )
        ).toHaveCount(1, { timeout: 60_000 });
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
        const shot = await screenshot(
          page,
          "22-main-interrupted-reloaded-en.png"
        );
        return { screenshots: [shot] };
      }
    );

    await check(
      "2.4",
      "zh-CN: interrupted copy + 继续运行 bar localized, Settings Run Guard localized with invalid aria-invalid blocking 保存, no raw English kernel strings",
      async () => {
        await page.evaluate(() => {
          localStorage.setItem("lang", "zh-CN");
        });
        await page.reload();
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="interrupted"]'
          )
        ).toHaveCount(1, { timeout: 60_000 });
        await expect(
          page.locator('[data-part="run-guard-interrupted-bar"]')
        ).toContainText("运行护栏达到等效 Token 单次预算上限。");
        await expect(
          page.locator('[data-part="assistant-interrupted-notice"]')
        ).toContainText("运行护栏达到等效 Token 单次预算上限。");
        await expect(
          page.getByRole("button", { name: "继续运行", exact: true })
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Continue", exact: true })
        ).toHaveCount(0);
        await expect(page.getByRole("log").getByText(message)).toHaveCount(1);
        const interruptedBody = await bodyText(page);
        for (const raw of [
          "Run Guard",
          "Stopped by Run Guard",
          "Reached the Equivalent Tokens budget",
          "[run-guard",
          "Run Guard:",
        ]) {
          if (interruptedBody.includes(raw)) {
            throw new Error(
              `zh-CN interrupted session shows raw English "${raw}"`
            );
          }
        }
        const domPath = writeText(
          "dom-main-interrupted-zh.txt",
          interruptedBody
        );
        const interruptedShot = await screenshot(
          page,
          "23-main-interrupted-zh.png"
        );

        const localSessionUrl = page.url();
        await page.goto(appUrl(stack!, "/settings/general"));
        const zhMain = page.getByRole("spinbutton", {
          name: "主会话单次预算",
        });
        const zhAutomation = page.getByRole("spinbutton", {
          name: "自动化单次预算",
        });
        const zhSubagent = page.getByRole("spinbutton", {
          name: "子代理单次预算",
        });
        await expect(zhMain).toHaveValue("10");
        await expect(zhAutomation).toHaveValue("300");
        await expect(zhSubagent).toHaveValue("200");
        await expect(page.getByText("运行护栏", { exact: true })).toBeVisible();
        const settingsBody = await bodyText(page);
        for (const raw of [
          "Run Guard",
          "Main session budget",
          "Automation budget",
          "Subagent budget",
        ]) {
          if (settingsBody.includes(raw)) {
            throw new Error(`zh-CN settings shows raw English "${raw}"`);
          }
        }
        await zhMain.fill("5");
        await expect(zhMain).toHaveAttribute("aria-invalid", "true");
        await expect(
          page.getByRole("button", { name: "保存", exact: true })
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        const settingsInvalidShot = await screenshot(
          page,
          "24-zh-settings-run-guard-invalid.png"
        );
        await zhMain.fill("10");
        await expect(
          page.getByRole("button", { name: "保存", exact: true })
        ).toHaveCount(0);

        await page.goto(localSessionUrl);
        await expect(
          page.locator('[data-part="run-guard-interrupted-bar"]')
        ).toBeVisible({ timeout: 30_000 });
        await expect(
          page.getByRole("button", { name: "继续运行", exact: true })
        ).toBeVisible();
        return {
          domPath,
          screenshots: [interruptedShot, settingsInvalidShot],
          zhSettings: { automation: "300", main: "10", subagent: "200" },
        };
      }
    );

    await check(
      "2.5",
      "Click 继续运行: new done assistant turn appears, interrupted turn and single user message remain, interrupted bar gone; API transcript chains continued.parentId = interrupted.id and keeps reason/detail",
      async () => {
        await page
          .getByRole("button", { name: "继续运行", exact: true })
          .click();
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="done"]'
          )
        ).toHaveCount(1, { timeout: 90_000 });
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
        const shot = await screenshot(page, "25-main-continued-zh.png");

        const state = await readSessionState(rpc, sessionId);
        const userTurns = state.turns.filter(
          (turn: any) => turn.type === "user"
        );
        const assistantTurns = state.turns.filter(
          (turn: any) => turn.type === "assistant"
        );
        const interruptedTurns = assistantTurns.filter(
          (turn: any) => turn.status === "interrupted"
        );
        const doneTurns = assistantTurns.filter(
          (turn: any) => turn.status === "done"
        );
        if (userTurns.length !== 1) {
          throw new Error(
            `expected 1 user turn after Continue, got ${userTurns.length}`
          );
        }
        if (interruptedTurns.length !== 1) {
          throw new Error(
            `interrupted turn lost after Continue: ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        if (doneTurns.length !== 1) {
          throw new Error(
            `expected 1 done assistant turn after Continue, got ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        const [iturn] = interruptedTurns;
        if (
          iturn.interruptReason !== "budget" ||
          iturn.interruptDetail !==
            "Reached the Equivalent Tokens budget (11k / 10k)."
        ) {
          throw new Error(
            `interrupted detail changed: ${JSON.stringify({ interruptDetail: iturn.interruptDetail, interruptReason: iturn.interruptReason })}`
          );
        }
        const items = state.transcript.items as any[];
        const interruptedItem = items.find(
          (item) => item.type === "assistant" && item.status === "interrupted"
        );
        if (interruptedItem === undefined) {
          throw new Error("no interrupted transcript item after Continue");
        }
        const continuedItem = items.find(
          (item) => item.type === "assistant" && item.status === "done"
        );
        if (continuedItem === undefined) {
          throw new Error(
            `no done transcript item after Continue: ${JSON.stringify(items.map((i) => ({ id: i.id, parentId: i.parentId, status: i.status, type: i.type })))}`
          );
        }
        if (continuedItem.parentId !== interruptedItem.id) {
          throw new Error(
            `Continue parent chain mismatch: continued.parentId=${JSON.stringify(continuedItem.parentId)} interrupted.id=${JSON.stringify(interruptedItem.id)}`
          );
        }
        const continuedTurn = state.turns.find(
          (turn: any) => turn.id === continuedItem.id
        );
        if (
          continuedTurn === undefined ||
          !JSON.stringify(continuedTurn).includes(continuedAnswer)
        ) {
          throw new Error("done turn does not hold the continued answer");
        }
        const userItems = items.filter((item) => item.type === "user");
        if (userItems.length !== 1) {
          throw new Error(
            `expected 1 user transcript item after Continue, got ${userItems.length}`
          );
        }
        const readback = writeJson("readback-main-after-continue.json", state);
        return {
          readback,
          screenshots: [shot],
          transcriptItems: items.map((i) => ({
            id: i.id,
            parentId: i.parentId,
            status: i.status,
            type: i.type,
          })),
          turns: summarizeTurns(state.turns),
          userTurnCount: userTurns.length,
        };
      }
    );

    await check(
      "2.6",
      "Reload after Continue: done + interrupted turns both persist, user message still 1, no interrupted bar; API state unchanged",
      async () => {
        await page.reload();
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="done"]'
          )
        ).toHaveCount(1, { timeout: 60_000 });
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="interrupted"]'
          )
        ).toHaveCount(1);
        await expect(page.getByText(continuedAnswer)).toBeVisible();
        await expect(page.getByRole("log").getByText(message)).toHaveCount(1);
        await expect(
          page.locator('[data-part="run-guard-interrupted-bar"]')
        ).toHaveCount(0);
        const shot = await screenshot(
          page,
          "26-main-after-continue-reloaded-zh.png"
        );

        const state = await readSessionState(rpc, sessionId);
        const userTurns = state.turns.filter(
          (turn: any) => turn.type === "user"
        );
        const assistantTurns = state.turns.filter(
          (turn: any) => turn.type === "assistant"
        );
        if (userTurns.length !== 1) {
          throw new Error(`user turns after reload: ${userTurns.length}`);
        }
        if (
          assistantTurns.filter((turn: any) => turn.status === "interrupted")
            .length !== 1
        ) {
          throw new Error(
            `interrupted turn after reload: ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        if (
          assistantTurns.filter((turn: any) => turn.status === "done")
            .length !== 1
        ) {
          throw new Error(
            `done turn after reload: ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        const items = state.transcript.items as any[];
        const interruptedItem = items.find(
          (item) => item.type === "assistant" && item.status === "interrupted"
        );
        const continuedItem = items.find(
          (item) => item.type === "assistant" && item.status === "done"
        );
        if (
          interruptedItem === undefined ||
          continuedItem === undefined ||
          continuedItem.parentId !== interruptedItem.id
        ) {
          throw new Error("parent chain lost after reload");
        }
        const readback = writeJson("readback-main-after-reload.json", state);
        return {
          readback,
          screenshots: [shot],
          turns: summarizeTurns(state.turns),
        };
      }
    );

    await check(
      "2.7",
      "Adjacent regression: switch to en-US and send an ordinary follow-up in the same session; it completes and persists alongside the interrupted turn and one prior continued done turn",
      async () => {
        await page.evaluate(() => {
          localStorage.setItem("lang", "en-US");
        });
        await page.reload();
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="done"]'
          )
        ).toHaveCount(1, { timeout: 60_000 });
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="interrupted"]'
          )
        ).toHaveCount(1);

        await sendMessage(page, follow);
        await expect(page.getByText(ordinaryAnswer)).toBeVisible({
          timeout: 60_000,
        });
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="done"]'
          )
        ).toHaveCount(2);
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="interrupted"]'
          )
        ).toHaveCount(1);
        await expect(page.getByRole("log").getByText(follow)).toHaveCount(1);
        await expect(page.getByRole("log").getByText(message)).toHaveCount(1);
        const shot = await screenshot(page, "27-main-ordinary-followup-en.png");

        const state = await readSessionState(rpc, sessionId);
        const userTurns = state.turns.filter(
          (turn: any) => turn.type === "user"
        );
        const assistantTurns = state.turns.filter(
          (turn: any) => turn.type === "assistant"
        );
        if (userTurns.length !== 2) {
          throw new Error(
            `user turns after ordinary message: ${userTurns.length}`
          );
        }
        if (
          assistantTurns.filter((turn: any) => turn.status === "interrupted")
            .length !== 1
        ) {
          throw new Error("interrupted turn lost after ordinary message");
        }
        if (
          assistantTurns.filter((turn: any) => turn.status === "done")
            .length !== 2
        ) {
          throw new Error(
            `done turns: ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        if (!JSON.stringify(state.turns).includes(ordinaryAnswer)) {
          throw new Error("ordinary answer not persisted");
        }
        const readback = writeJson("readback-main-after-ordinary.json", state);
        return {
          readback,
          screenshots: [shot],
          turns: summarizeTurns(state.turns),
        };
      }
    );
  } finally {
    activePage = undefined;
    await context?.close();
    await stack?.stop({ keep: true });
  }
}

/* -------------------------------------------------------------------------- */
/* Scenario 3: built-in subagent guard + localized Completion Notice          */
/* -------------------------------------------------------------------------- */

async function scenarioSubagent(browser: Browser): Promise<void> {
  let stack: Stack | undefined;
  let context: BrowserContext | undefined;
  const prompt = "Start a subagent that loops";
  const parentAnswer = "Started AGENT-1. It will report when it is done.";
  const noticeAnswer = "I saw the subagent stop.";
  const childReport = "The child had already found the router.";
  const scenario: Scenario = {
    name: "run-guard-subagent",
    models: ["fake-fast"],
    rules: [
      {
        when: { stream: false },
        answer: "Subagent guard",
        usage: { inputTokens: 100, outputTokens: 10 },
      },
      {
        when: {
          bodyContains: "launched by a parent agent",
          stream: true,
        },
        answer: childReport,
        usage: { inputTokens: 11_000, outputTokens: 0 },
      },
      {
        when: { bodyContains: "settled: interrupted", stream: true },
        answer: noticeAnswer,
        usage: { inputTokens: 100, outputTokens: 10 },
      },
      {
        when: { bodyContains: "settled: interrupted", stream: true },
        answer: noticeAnswer,
        usage: { inputTokens: 100, outputTokens: 10 },
      },
      {
        when: { stream: true },
        toolCall: {
          args: {
            description: "Find the router",
            prompt: "Find where the HTTP router is defined.",
            subagent_type: "explore",
          },
          id: "call_run_guard_subagent",
          name: "create-subagent",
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
  let parentId = "";
  let childId = "";

  try {
    stack = await startStack({ scenario });
    log(`STACK subagent api=${stack.apiUrl} data=${stack.dataDir}`);
    const opened = await newPage(browser, "subagent");
    ({ context } = opened);
    const { page } = opened;
    activePage = page;
    const rpc = rpcOf(stack);
    await openApp(page, stack);

    await check(
      "3.1",
      "Global Settings General saves subagent budget 10k through the UI; setting/get read-back",
      async () => {
        await page.getByRole("button", { name: "Settings" }).click();
        await expect(page).toHaveURL(/\/settings\/general$/u);
        const subagent = page.getByRole("spinbutton", {
          name: "Subagent budget",
        });
        await subagent.fill("10");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(
          page.getByRole("button", { name: "Save", exact: true })
        ).toHaveCount(0);
        const settings = await rpc("setting/get", {});
        if (settings?.runGuard?.subagentBudgetTokens !== 10_000) {
          throw new Error(
            `setting/get subagentBudgetTokens: ${JSON.stringify(settings?.runGuard)}`
          );
        }
        const shot = await screenshot(page, "30-global-subagent-10k.png");
        return { runGuard: settings.runGuard, screenshots: [shot] };
      }
    );

    await check(
      "3.2",
      "Built-in subagent run: child text exceeds 10k budget; en-US Completion Notice shows Subagent stopped + localized Run Guard summary + child report, with no English kernel copy",
      async () => {
        await createProjectAndSession(page, stack!);
        await sendMessage(page, prompt);
        await expect(
          page.getByText("Subagent stopped", { exact: true })
        ).toBeVisible({ timeout: 120_000 });
        await expect(
          page
            .getByText("Run Guard reached the Equivalent Tokens budget.")
            .first()
        ).toBeVisible();
        await expect(page.getByText(childReport).first()).toBeVisible();
        await expect(
          page.getByText("Subagent finished", { exact: true })
        ).toHaveCount(0);
        const body = await bodyText(page);
        for (const raw of [
          "Stopped by Run Guard",
          "Reached the Equivalent Tokens budget (11k / 10k).",
          "Run Guard: budget",
          "[run-guard:",
        ]) {
          if (body.includes(raw)) {
            throw new Error(
              `en-US subagent notice shows raw kernel text "${raw}"`
            );
          }
        }
        const domPath = writeText("dom-subagent-interrupted-en.txt", body);
        const marker = page.getByText("Subagent stopped", { exact: true });
        await marker.scrollIntoViewIfNeeded();
        const shot = await screenshot(page, "31-subagent-interrupted-en.png");
        return { domPath, screenshots: [shot] };
      }
    );

    await check(
      "3.3",
      "Persisted state: child session/turn interrupted with budget + 11k/10k detail and child report; parent notice turn stores marker + report; transcript subagent status interrupted; fake provider received the child request",
      async () => {
        const list = await rpc("session/listSessions", { direction: "desc" });
        const sessions = (list?.sessions ?? []) as { id: string }[];
        if (sessions.length !== 1) {
          throw new Error(
            `expected one main session, got ${JSON.stringify(sessions.map((s) => s.id))}`
          );
        }
        parentId = sessions[0]!.id;
        const parentTurns = await rpc("session/listSessionTurns", {
          sessionId: parentId,
        });
        const parentTranscript = await rpc("session/listSessionTranscript", {
          limit: 100,
          sessionId: parentId,
        });
        const statuses = parentTranscript?.subagentStatuses ?? {};
        let childIds = Object.keys(statuses);
        if (childIds.length === 0) {
          childIds = [...collectSessionIds(parentTurns)].filter(
            (id) => id !== parentId
          );
        }
        if (childIds.length !== 1) {
          throw new Error(
            `expected one child session id, got ${JSON.stringify(childIds)} statuses=${JSON.stringify(statuses)}`
          );
        }
        childId = childIds[0]!;

        const childState = await readSessionState(rpc, childId);
        const childTurns = childState.turns as any[];
        const childAssistant = childTurns.filter(
          (turn) => turn.type === "assistant"
        );
        const childInterrupted = childAssistant.filter(
          (turn) => turn.status === "interrupted"
        );
        if (childInterrupted.length !== 1) {
          throw new Error(
            `child assistant turns: ${JSON.stringify(summarizeTurns(childTurns))} statuses=${JSON.stringify(statuses)}`
          );
        }
        const [cTurn] = childInterrupted;
        if (
          cTurn.interruptReason !== "budget" ||
          cTurn.interruptDetail !==
            "Reached the Equivalent Tokens budget (11k / 10k)."
        ) {
          throw new Error(
            `child interrupt fields: ${JSON.stringify({ interruptDetail: cTurn.interruptDetail, interruptReason: cTurn.interruptReason })}`
          );
        }
        if (!JSON.stringify(childTurns).includes(childReport)) {
          throw new Error("child persisted turn does not include its report");
        }
        if (childState.session?.session?.status !== "interrupted") {
          throw new Error(
            `child session status: ${JSON.stringify(childState.session?.session?.status)}`
          );
        }
        const parentJson = JSON.stringify(parentTurns);
        for (const expected of [
          "[run-guard:budget]",
          "settled: interrupted",
          childReport,
        ]) {
          if (!parentJson.includes(expected)) {
            throw new Error(
              `parent persisted turns do not contain ${JSON.stringify(expected)}`
            );
          }
        }
        const childRequests = stack!.fake.requests.filter((request) =>
          JSON.stringify(request.body ?? {}).includes(
            "launched by a parent agent"
          )
        );
        if (childRequests.length !== 1) {
          throw new Error(
            `expected 1 fake-provider child request, got ${childRequests.length}`
          );
        }
        const parentReadback = writeJson("readback-subagent-parent.json", {
          parentId,
          transcript: parentTranscript,
          turns: parentTurns,
        });
        const childReadback = writeJson(
          "readback-subagent-child.json",
          childState
        );
        return {
          childId,
          childReadback,
          childSessionStatus: childState.session?.session?.status,
          childTurns: summarizeTurns(childTurns),
          fakeProviderChildRequests: childRequests.length,
          parentReadback,
          parentTurns: summarizeTurns(parentTurns),
          subagentStatuses: statuses,
        };
      }
    );

    await check(
      "3.4",
      "zh-CN switch + reload: 子代理已拦停, localized guard summary and child report visible, no English labels/kernel copy; API state unchanged after reload",
      async () => {
        await page.evaluate(() => {
          localStorage.setItem("lang", "zh-CN");
        });
        await page.reload();
        await expect(
          page.getByText("子代理已拦停", { exact: true })
        ).toBeVisible({ timeout: 60_000 });
        await expect(
          page.getByText("运行护栏达到等效 Token 单次预算上限。").first()
        ).toBeVisible();
        await expect(page.getByText(childReport).first()).toBeVisible();
        const body = await bodyText(page);
        for (const raw of [
          "Subagent stopped",
          "Subagent finished",
          "Stopped by Run Guard",
          "Reached the Equivalent Tokens budget",
          "Run Guard:",
          "[run-guard",
        ]) {
          if (body.includes(raw)) {
            throw new Error(`zh-CN subagent notice shows raw English "${raw}"`);
          }
        }
        const domPath = writeText("dom-subagent-interrupted-zh.txt", body);
        const marker = page.getByText("子代理已拦停", { exact: true });
        await marker.scrollIntoViewIfNeeded();
        const shot = await screenshot(page, "32-subagent-interrupted-zh.png");

        const parentAgain = await rpc("session/getSession", {
          sessionId: parentId,
        });
        const parentTurnsAgain = await rpc("session/listSessionTurns", {
          sessionId: parentId,
        });
        const childAgain = await rpc("session/getSession", {
          sessionId: childId,
        });
        if (childAgain?.session?.status !== "interrupted") {
          throw new Error(
            `child status after zh reload: ${JSON.stringify(childAgain?.session?.status)}`
          );
        }
        const parentAgainJson = JSON.stringify(parentTurnsAgain);
        for (const expected of ["[run-guard:budget]", childReport]) {
          if (!parentAgainJson.includes(expected)) {
            throw new Error(
              `parent state after zh reload lacks ${JSON.stringify(expected)}`
            );
          }
        }
        const readback = writeJson("readback-subagent-after-zh-reload.json", {
          child: childAgain,
          parent: parentAgain,
          parentTurns: parentTurnsAgain,
        });
        return { domPath, readback, screenshots: [shot] };
      }
    );
  } finally {
    activePage = undefined;
    await context?.close();
    await stack?.stop({ keep: true });
  }
}

/* -------------------------------------------------------------------------- */
/* Scenario 4: dead-loop radar live + nudge wire evidence + Continue          */
/* -------------------------------------------------------------------------- */

async function scenarioLoop(browser: Browser): Promise<void> {
  let stack: Stack | undefined;
  let context: BrowserContext | undefined;
  const message = "Loop on the same read";
  const continuedAnswer = "Continued after the loop guard.";
  const loopDetail =
    "Repeated the same tool call (read-file) 3 times in a row.";
  const scenario: Scenario = {
    name: "run-guard-loop",
    models: ["fake-fast"],
    rules: [
      {
        when: { stream: false },
        answer: "Loop guard session",
        usage: { inputTokens: 100, outputTokens: 10 },
      },
      ...[1, 2, 3, 4].map((index) => ({
        when: { stream: true as const },
        toolCall: {
          args: { path: "notes.md" },
          id: `call_loop_${String(index)}`,
          name: "read-file",
        },
      })),
      {
        when: { stream: true },
        answer: continuedAnswer,
        usage: { inputTokens: 100, outputTokens: 20 },
      },
    ],
  };
  let sessionId = "";

  try {
    stack = await startStack({ scenario });
    log(`STACK loop api=${stack.apiUrl} data=${stack.dataDir}`);
    const opened = await newPage(browser, "loop");
    ({ context } = opened);
    const { page } = opened;
    activePage = page;
    const rpc = rpcOf(stack);
    await openApp(page, stack);

    await check(
      "4.1",
      "Dead-loop radar live: four identical built-in read-file calls are nudged once then interrupted with reason loop; observable blocked until Continue",
      async () => {
        await createProjectAndSession(page, stack!);
        await sendMessage(page, message);
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="interrupted"]'
          )
        ).toHaveCount(1, { timeout: 90_000 });
        await expect(
          page.getByText("Run Guard stopped a repeated tool loop.")
        ).toHaveCount(2);
        await expect(
          page.locator('[data-part="run-guard-interrupted-bar"]')
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Continue", exact: true })
        ).toBeVisible();
        await expect(page.getByRole("log").getByText(message)).toHaveCount(1);
        const shot = await screenshot(page, "40-loop-interrupted-en.png");
        const domPath = writeText(
          "dom-loop-interrupted-en.txt",
          await bodyText(page)
        );

        const list = await rpc("session/listSessions", { direction: "desc" });
        const sessions = (list?.sessions ?? []) as { id: string }[];
        if (sessions.length !== 1) {
          throw new Error(
            `expected one main session, got ${JSON.stringify(sessions.map((s) => s.id))}`
          );
        }
        sessionId = sessions[0]!.id;
        const state = await readSessionState(rpc, sessionId);
        const assistantTurns = state.turns.filter(
          (turn: any) => turn.type === "assistant"
        );
        const interrupted = assistantTurns.filter(
          (turn: any) => turn.status === "interrupted"
        );
        const userTurns = state.turns.filter(
          (turn: any) => turn.type === "user"
        );
        if (userTurns.length !== 1) {
          throw new Error(`expected 1 user turn, got ${userTurns.length}`);
        }
        if (interrupted.length !== 1) {
          throw new Error(
            `expected 1 interrupted assistant turn, got ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        if (
          interrupted[0].interruptReason !== "loop" ||
          interrupted[0].interruptDetail !== loopDetail
        ) {
          throw new Error(
            `loop interrupt fields: ${JSON.stringify({ interruptDetail: interrupted[0].interruptDetail, interruptReason: interrupted[0].interruptReason })}`
          );
        }
        if (state.session?.session?.status !== "interrupted") {
          throw new Error(
            `session status: ${JSON.stringify(state.session?.session?.status)}`
          );
        }
        const items = state.transcript.items as any[];
        const interruptedItem = items.find(
          (item) => item.type === "assistant" && item.status === "interrupted"
        );
        if (
          interruptedItem === undefined ||
          interruptedItem.detail?.interruptReason !== "loop" ||
          interruptedItem.detail?.interruptDetail !== loopDetail
        ) {
          throw new Error(
            `transcript loop item: ${JSON.stringify(interruptedItem?.detail)}`
          );
        }
        const readback = writeJson("readback-loop-interrupted.json", state);
        return {
          domPath,
          readback,
          screenshots: [shot],
          sessionId,
          sessionStatus: state.session?.session?.status,
          transcriptItems: items.map((i) => ({
            id: i.id,
            parentId: i.parentId,
            status: i.status,
            type: i.type,
          })),
          turns: summarizeTurns(state.turns),
        };
      }
    );

    await check(
      "4.2",
      "Hidden nudge on the provider wire: exactly one [Run Guard warning] in the 4th stream request, only inside the last tool result (call_loop_3), absent from earlier requests; system prompt identical before/after the nudge",
      () => {
        const streamRequests = stack!.fake.requests.filter(
          (request) => request.stream
        );
        if (streamRequests.length < 4) {
          throw new Error(
            `expected at least 4 stream requests, got ${streamRequests.length} (total ${stack!.fake.requests.length})`
          );
        }
        const earlier = streamRequests
          .slice(0, 3)
          .map((request) => JSON.stringify(request.body ?? {}));
        if (earlier.some((raw) => raw.includes("[Run Guard warning]"))) {
          throw new Error(
            "the Run Guard warning appeared before the third repeat"
          );
        }
        const fourth = streamRequests[3]!;
        const raw = JSON.stringify(fourth.body ?? {});
        const occurrences = raw.split("[Run Guard warning]").length - 1;
        if (occurrences !== 1) {
          throw new Error(
            `expected exactly 1 Run Guard warning in the 4th stream request, got ${occurrences}`
          );
        }
        const messages = (fourth.body as { messages?: any[] })?.messages ?? [];
        const carriers = messages.filter((entry) =>
          JSON.stringify(entry).includes("[Run Guard warning]")
        );
        if (carriers.length !== 1) {
          throw new Error(
            `expected the warning in exactly 1 message, got ${carriers.length}`
          );
        }
        const [carrier] = carriers;
        if (
          carrier.role !== "tool" ||
          !JSON.stringify(carrier).includes("call_loop_3")
        ) {
          throw new Error(
            `warning carrier is not the call_loop_3 tool result: role=${String(carrier.role)}`
          );
        }
        const firstSystem = systemOf(streamRequests[0]?.body);
        const fourthSystem = systemOf(fourth.body);
        if (firstSystem === "[]") {
          throw new Error("no system/developer message found to compare");
        }
        if (firstSystem !== fourthSystem) {
          throw new Error("system prompt changed after the Run Guard nudge");
        }
        const providerCheck = {
          firstRequestLength: JSON.stringify(streamRequests[0]?.body ?? {})
            .length,
          fourthRequestWarningCarrier: {
            mentionsCall3: JSON.stringify(carrier).includes("call_loop_3"),
            preview: JSON.stringify(carrier).slice(0, 600),
            role: carrier.role,
          },
          fourthRequestWarningOccurrences: occurrences,
          systemPromptBytes: firstSystem.length,
          systemPromptEqualBeforeAfterNudge: firstSystem === fourthSystem,
          streamRequestCount: streamRequests.length,
          totalProviderRequests: stack!.fake.requests.length,
        };
        const readback = writeJson("readback-loop-provider.json", {
          providerCheck,
          requestFourMessages: messages,
        });
        return { providerCheck, readback, screenshots: [] };
      }
    );

    await check(
      "4.3",
      "zh-CN reload shows 运行护栏检测到工具死循环 copy in the notice and 继续运行 bar; Continue resumes with done turn, one user bubble, interrupted turn kept, parent chain persisted",
      async () => {
        await page.evaluate(() => {
          localStorage.setItem("lang", "zh-CN");
        });
        await page.reload();
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="interrupted"]'
          )
        ).toHaveCount(1, { timeout: 60_000 });
        await expect(
          page.locator('[data-part="run-guard-interrupted-bar"]')
        ).toContainText("运行护栏检测到工具死循环，已停下等待处理。");
        await expect(
          page.locator('[data-part="assistant-interrupted-notice"]')
        ).toContainText("运行护栏检测到工具死循环，已停下等待处理。");
        await expect(
          page.getByRole("button", { name: "继续运行", exact: true })
        ).toBeVisible();
        const interruptedBody = await bodyText(page);
        for (const raw of [
          "Run Guard",
          "Repeated the same tool call",
          "[Run Guard warning]",
          "Run Guard stopped a repeated tool loop.",
        ]) {
          if (interruptedBody.includes(raw)) {
            throw new Error(`zh-CN loop session shows raw English "${raw}"`);
          }
        }
        const interruptedShot = await screenshot(
          page,
          "41-loop-interrupted-zh.png"
        );

        await page
          .getByRole("button", { name: "继续运行", exact: true })
          .click();
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="done"]'
          )
        ).toHaveCount(1, { timeout: 90_000 });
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
        const continuedShot = await screenshot(
          page,
          "42-loop-continued-zh.png"
        );

        const state = await readSessionState(rpc, sessionId);
        const userTurns = state.turns.filter(
          (turn: any) => turn.type === "user"
        );
        const assistantTurns = state.turns.filter(
          (turn: any) => turn.type === "assistant"
        );
        const interruptedTurns = assistantTurns.filter(
          (turn: any) => turn.status === "interrupted"
        );
        const doneTurns = assistantTurns.filter(
          (turn: any) => turn.status === "done"
        );
        if (userTurns.length !== 1) {
          throw new Error(
            `expected 1 user turn after loop Continue, got ${userTurns.length}`
          );
        }
        if (
          interruptedTurns.length !== 1 ||
          interruptedTurns[0].interruptReason !== "loop" ||
          interruptedTurns[0].interruptDetail !== loopDetail
        ) {
          throw new Error(
            `loop interrupted turn changed: ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        if (doneTurns.length !== 1) {
          throw new Error(
            `expected 1 done turn after loop Continue, got ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        const items = state.transcript.items as any[];
        const interruptedItem = items.find(
          (item) => item.type === "assistant" && item.status === "interrupted"
        );
        const continuedItem = items.find(
          (item) => item.type === "assistant" && item.status === "done"
        );
        if (
          interruptedItem === undefined ||
          continuedItem === undefined ||
          continuedItem.parentId !== interruptedItem.id
        ) {
          throw new Error("loop Continue parent chain mismatch");
        }
        if (!JSON.stringify(state.turns).includes(continuedAnswer)) {
          throw new Error("loop continued answer not persisted");
        }
        const readback = writeJson("readback-loop-after-continue.json", state);
        return {
          readback,
          screenshots: [interruptedShot, continuedShot],
          turns: summarizeTurns(state.turns),
        };
      }
    );

    await check(
      "4.4",
      "Reload after loop Continue: done + interrupted turns both persist, one user message, no bar; API state unchanged",
      async () => {
        await page.reload();
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="done"]'
          )
        ).toHaveCount(1, { timeout: 60_000 });
        await expect(
          page.locator(
            '[data-slot="assistant-message"][data-turn-status="interrupted"]'
          )
        ).toHaveCount(1);
        await expect(page.getByText(continuedAnswer)).toBeVisible();
        await expect(page.getByRole("log").getByText(message)).toHaveCount(1);
        await expect(
          page.locator('[data-part="run-guard-interrupted-bar"]')
        ).toHaveCount(0);
        const shot = await screenshot(page, "43-loop-reloaded-zh.png");
        const state = await readSessionState(rpc, sessionId);
        const userTurns = state.turns.filter(
          (turn: any) => turn.type === "user"
        );
        const assistantTurns = state.turns.filter(
          (turn: any) => turn.type === "assistant"
        );
        if (userTurns.length !== 1) {
          throw new Error(`user turns after loop reload: ${userTurns.length}`);
        }
        if (
          assistantTurns.filter((turn: any) => turn.status === "interrupted")
            .length !== 1 ||
          assistantTurns.filter((turn: any) => turn.status === "done")
            .length !== 1
        ) {
          throw new Error(
            `loop turns after reload: ${JSON.stringify(summarizeTurns(state.turns))}`
          );
        }
        const readback = writeJson("readback-loop-after-reload.json", state);
        return {
          readback,
          screenshots: [shot],
          turns: summarizeTurns(state.turns),
        };
      }
    );
  } finally {
    activePage = undefined;
    await context?.close();
    await stack?.stop({ keep: true });
  }
}

const systemOf = (body: unknown): string =>
  JSON.stringify(
    ((body as { messages?: { role?: string }[] })?.messages ?? []).filter(
      (entry) => entry.role === "system" || entry.role === "developer"
    )
  );

async function run(): Promise<void> {
  log(`RUN GUARD VERIFY START evidence=${EVIDENCE}`);
  const browser = await chromium.launch();
  try {
    await scenarioSettings(browser);
    await scenarioMain(browser);
    await scenarioSubagent(browser);
    await scenarioLoop(browser);
  } finally {
    await browser.close();
    writeJson("results.json", { evidence: EVIDENCE, results });
    const failed = results.filter((result) => result.status === "FAIL");
    log(
      `RUN GUARD VERIFY DONE total=${results.length} passed=${results.filter((r) => r.status === "PASS").length} failed=${failed.length}`
    );
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  }
}

void run();
