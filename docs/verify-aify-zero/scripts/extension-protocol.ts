/**
 * Live proof for the runtime extension protocol (AIFY0-263).
 *
 * The feature spans five observations that no single recorded scene reaches,
 * because each needs its own fake-provider script. This helper starts one
 * stack per case, drives the real page or the real oRPC stream, and writes one
 * screenshot or frame dump per case. It does not edit the record it reads.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/extension-protocol.ts
 *   vp exec tsx docs/verify-aify-zero/scripts/extension-protocol.ts --case wire
 *
 * Cases: plain, approval, failed-tool, title-failure, wire.
 * Evidence: .e2e/verify/evidence/<stamp>/extension-protocol/<case>/.
 * Exit: 0 when every runnable check passes, 1 when one fails. A `BLOCKED`
 * check names a surface this build cannot produce and does not fail the pass.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createORPCClient,
  eventIteratorToUnproxiedDataStream,
} from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { Page } from "@playwright/test";
import { generateSessionId } from "@workspace/agent-client";
import type { AppRouterClient } from "@workspace/server/routers/index";

import { postRpc, startStack } from "../../../e2e/harness";
import type { Stack } from "../../../e2e/harness";
import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

configurePlaywrightEnv();
// Configure the browser paths before `@playwright/test` loads.
const { chromium } = await import("@playwright/test");

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const GUIDE_DIR = join(REPO_ROOT, "docs", "verify-aify-zero");
const SCENES = join(GUIDE_DIR, "scenes");
const FIXTURES = join(GUIDE_DIR, "fixtures");
const APPROVAL_FIXTURE = join(REPO_ROOT, "e2e", "fixtures", "approval-mcp.mjs");

/** The Composer's accessible name is its own placeholder text. */
const COMPOSER_NAME = "What would you like to know?";

const CASES = [
  "plain",
  "approval",
  "failed-tool",
  "title-failure",
  "wire",
] as const;
type CaseName = (typeof CASES)[number];

const argv = process.argv.slice(2);
const valueOf = (name: string): string | undefined => {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
};

const requested = valueOf("case");
if (requested !== undefined && !CASES.includes(requested as CaseName)) {
  throw new Error(
    `unknown case "${requested}"; known cases: ${CASES.join(", ")}`
  );
}
const selected: readonly CaseName[] =
  requested === undefined ? CASES : [requested as CaseName];

const stamp =
  valueOf("stamp") ?? new Date().toISOString().replace(/[:.]/gu, "-");
const evidenceRoot = resolvePath(
  valueOf("out") ??
    join(REPO_ROOT, ".e2e", "verify", "evidence", stamp, "extension-protocol")
);
mkdirSync(evidenceRoot, { recursive: true });

type Status = "PASS" | "FAIL" | "BLOCKED";
type Check = { id: string; status: Status; detail: string };

/** One extension part as the record stores it. */
type RecordedPart = {
  type?: string;
  visibility?: string;
  state?: string;
  data?: { title?: string };
  toolName?: string;
  pluginId?: string;
  output?: { code?: string };
  approval?: {
    approved?: boolean;
    outcome?: { allowRuleScope?: string };
  };
};

/** One step as the record stores it. */
type RecordedStep = {
  type?: string;
  pluginId?: string;
  kind?: string;
  status?: string;
  content?: RecordedPart[];
};

/** One line of `events.jsonl`. */
type EventLine = {
  type?: string;
  payload?: { step?: RecordedStep };
};

const checks: Check[] = [];
let caseDir = evidenceRoot;

const record = (id: string, status: Status, detail: string): void => {
  checks.push({ id, status, detail });
  console.log(`[${status}] ${id} :: ${detail}`);
};

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

/** A stream frame carries a turn event under `run.event`; the wrapper's own
 * `ready`, `run.start`, and `run.end` carry none. */
const innerOf = (frame: Record<string, unknown>): Record<string, unknown> =>
  (frame.type === "run.event"
    ? (frame as { event?: Record<string, unknown> }).event
    : frame) ?? {};

const shot = async (page: Page, name: string): Promise<void> => {
  const path = join(caseDir, name);
  await page.screenshot({ path, fullPage: true });
  console.log(`[shot] ${path}`);
};

type RpcAnswer = { json?: Record<string, unknown> };

const callRpc = async (
  stack: Stack,
  route: string,
  body: unknown
): Promise<unknown> => {
  const answer = await postRpc(stack, route, body);
  if (answer.status !== 200) {
    throw new Error(
      `${route} answered ${answer.status}: ${JSON.stringify(answer.json)}`
    );
  }
  return (answer.json as RpcAnswer).json;
};

/** Give the Default Bot one MCP server; the session reads it at assembly. */
const setMcpServer = async (
  stack: Stack,
  input: {
    id: string;
    name: string;
    command: string;
    args: readonly string[];
    autoApprove: boolean;
  }
): Promise<void> => {
  const answer = await fetch(`${stack.apiUrl}/api/rpc/bot/update`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${stack.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      json: {
        botId: "default",
        mcp: {
          globalMode: "selected",
          globalServerIds: [],
          servers: [
            {
              id: input.id,
              name: input.name,
              enabled: true,
              autoApprove: input.autoApprove,
              exposure: "direct",
              transport: {
                type: "stdio",
                command: input.command,
                args: [...input.args],
                env: {},
              },
            },
          ],
        },
      },
    }),
  });
  if (!answer.ok) {
    throw new Error(
      `bot/update answered ${answer.status}: ${await answer.text()}`
    );
  }
};

const newestSession = async (
  stack: Stack
): Promise<{ id: string; title?: string }> => {
  const listed = (await callRpc(stack, "session/listSessions", {
    direction: "desc",
  })) as { sessions?: { id: string; title?: string }[] };
  const [session] = listed.sessions ?? [];
  if (session === undefined) {
    throw new Error("the API lists no session yet");
  }
  return session;
};

const waitForSession = async (
  stack: Stack
): Promise<{ id: string; title?: string }> => {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      return await newestSession(stack);
    } catch {
      await sleep(250);
    }
  }
  throw new Error("timed out waiting for the session row");
};

const turnContent = async (
  stack: Stack,
  sessionId: string
): Promise<RecordedStep[]> => {
  const turns = (await callRpc(stack, "session/listSessionTurns", {
    sessionId,
  })) as { content?: RecordedStep[] }[];
  return turns.flatMap((turn) => turn.content ?? []);
};

const eventsPath = (stack: Stack, sessionId: string): string =>
  join(stack.dataDir, "sessions", sessionId, "events.jsonl");

const readEvents = (stack: Stack, sessionId: string): EventLine[] =>
  readFileSync(eventsPath(stack, sessionId), "utf-8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as EventLine);

const openDraftSession = async (page: Page, stack: Stack): Promise<void> => {
  await page.goto(stack.loginUrl);
  await page.getByText("New Session", { exact: true }).first().click();
  await page
    .getByRole("textbox", { name: COMPOSER_NAME })
    .waitFor({ state: "visible", timeout: 30_000 });
};

const send = async (page: Page, text: string): Promise<void> => {
  const composer = page.getByRole("textbox", { name: COMPOSER_NAME });
  await composer.click();
  await page.keyboard.type(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
};

const openChain = async (page: Page): Promise<void> => {
  await page
    .locator('[data-slot="assistant-message"]')
    .first()
    .getByRole("button", { name: /^Worked for / })
    .first()
    .click();
  await sleep(500);
};

/** A silent title step is recorded, never drawn, and never counted. */
const runPlain = async (page: Page, stack: Stack): Promise<void> => {
  await openDraftSession(page, stack);
  await send(page, "A plain question");
  await page
    .getByText("A plain reply with no tools.", { exact: true })
    .waitFor({ timeout: 60_000 });
  await page
    .locator('[data-slot="assistant-message"][data-turn-status="done"]')
    .first()
    .waitFor({ timeout: 60_000 });

  const assistant = page.locator('[data-slot="assistant-message"]').first();
  const chainHeaders = await assistant
    .getByRole("button", { name: /^Worked for / })
    .count();
  const stepRows = await assistant
    .locator('[data-slot="agent-step-row"]')
    .count();
  record(
    "plain.no-step-chain",
    chainHeaders === 0 && stepRows === 0 ? "PASS" : "FAIL",
    `chain headers: ${chainHeaders}; step rows: ${stepRows}`
  );

  // A reload clears the marker, so a title that appears while it lives came
  // from the stream (`extension.part.end`), not from a second page load.
  await page.evaluate(() => {
    (window as unknown as { __verifyMarker?: string }).__verifyMarker = "alive";
  });
  await page
    .getByText("Plain reply title", { exact: true })
    .first()
    .waitFor({ timeout: 30_000 });
  const marker = await page.evaluate(
    () => (window as unknown as { __verifyMarker?: string }).__verifyMarker
  );
  record(
    "plain.title-live",
    marker === "alive" ? "PASS" : "FAIL",
    `page marker after the title changed: ${String(marker)}`
  );

  const silentText =
    (await page.getByText("builtin.title", { exact: false }).count()) +
    (await page.getByText("session-title", { exact: false }).count());
  record(
    "plain.silent-not-drawn",
    silentText === 0 ? "PASS" : "FAIL",
    `title extension text on the page: ${silentText}`
  );
  await shot(page, "01-plain-reply.png");

  const session = await waitForSession(stack);
  const content = await turnContent(stack, session.id);
  const extensionSteps = content.filter(
    (step) => step?.type === "extension" && step.pluginId === "builtin.title"
  );
  const parts = extensionSteps.flatMap((step) =>
    (step.content ?? []).filter((entry) => entry?.type === "extension")
  );
  record(
    "plain.record-silent-part",
    extensionSteps.length === 1 &&
      extensionSteps[0]?.kind === "session-title" &&
      parts.length === 1 &&
      parts[0]?.visibility === "silent" &&
      parts[0]?.state === "done"
      ? "PASS"
      : "FAIL",
    `extension steps: ${extensionSteps.length}; parts: ${JSON.stringify(
      parts.map((part) => ({
        visibility: part.visibility,
        state: part.state,
      }))
    )}`
  );

  const events = readEvents(stack, session.id);
  const types = events.map((line) => line.type);
  const settled = events.filter(
    (line) =>
      line.type === "step.settle" &&
      line.payload?.step?.type === "extension" &&
      line.payload?.step?.pluginId === "builtin.title"
  );
  record(
    "plain.log-settled-step",
    settled.length === 1 ? "PASS" : "FAIL",
    `settled extension steps: ${settled.length}`
  );
  record(
    "plain.log-no-legacy-or-frames",
    !types.includes("session.title.end") &&
      !types.includes("session.title.start") &&
      !types.some(
        (type) => type !== undefined && type.startsWith("extension.part.")
      )
      ? "PASS"
      : "FAIL",
    `event types: ${types.join(", ")}`
  );
  writeFileSync(
    join(caseDir, "events.jsonl"),
    `${events.map((line) => JSON.stringify(line)).join("\n")}\n`
  );
};

/** A granted approval echoes its scope, in the record and in both languages. */
const runApproval = async (page: Page, stack: Stack): Promise<void> => {
  await setMcpServer(stack, {
    id: "guard-mcp",
    name: "guard",
    command: process.execPath,
    args: [APPROVAL_FIXTURE],
    autoApprove: false,
  });
  await openDraftSession(page, stack);
  await send(page, "Destroy one record");

  const allowSession = page
    .getByRole("button", { name: /Always allow .* in this session/ })
    .first();
  await allowSession.waitFor({ timeout: 90_000 });
  const actionRaw = await allowSession.textContent();
  const actionText = (actionRaw ?? "").trim();
  record(
    "approval.card-offers-session",
    actionText.toLowerCase().includes("in this session") ? "PASS" : "FAIL",
    `card action: ${JSON.stringify(actionText)}`
  );
  await allowSession.click();
  await page
    .getByText("The record is destroyed.", { exact: true })
    .waitFor({ timeout: 60_000 });

  await openChain(page);
  await page
    .locator('[data-slot="assistant-message"]')
    .first()
    .getByRole("button", { name: /guard · destroy/ })
    .first()
    .click();
  await sleep(800);
  const granted = page.getByText(/Approved · This session/).first();
  record(
    "approval.scope-en",
    (await granted.isVisible().catch(() => false)) ? "PASS" : "FAIL",
    "the stored record reads 'Approved · This session'"
  );
  await shot(page, "01-approved-session-scope.png");

  // The scope is read from the record, so it must read in the reader's language.
  await page.evaluate(() => localStorage.setItem("lang", "zh-CN"));
  await page.reload();
  const row = page
    .getByRole("button", { name: /Approval scope title/ })
    .first();
  await row.waitFor({ timeout: 30_000 });
  await row.click();
  await page
    .locator('[data-slot="assistant-message"]')
    .first()
    .getByRole("button", { name: /^(Worked for|用时)/ })
    .first()
    .click();
  await sleep(500);
  await page
    .locator('[data-slot="assistant-message"]')
    .first()
    .locator('[data-slot="agent-step-row"]')
    .filter({ hasText: "destroy" })
    .first()
    .click();
  await sleep(800);
  const zhGranted = page.getByText(/已批准 · 当前会话/).first();
  record(
    "approval.scope-zh",
    (await zhGranted.isVisible().catch(() => false)) ? "PASS" : "FAIL",
    "the stored record reads '已批准 · 当前会话' in zh-CN"
  );
  await shot(page, "02-approved-scope-zh.png");

  const session = await waitForSession(stack);
  const content = await turnContent(stack, session.id);
  const approval = content
    .flatMap((step) => step.content ?? [])
    .map((entry) => entry?.approval)
    .find((entry) => entry !== undefined);
  record(
    "approval.recorded-outcome",
    approval?.approved === true &&
      approval?.outcome?.allowRuleScope === "session"
      ? "PASS"
      : "FAIL",
    `recorded outcome: ${JSON.stringify(approval?.outcome)}`
  );
  writeFileSync(
    join(caseDir, "turn-content.json"),
    `${JSON.stringify(content, undefined, 2)}\n`
  );
};

/** A runtime tool that throws draws the failed row, not a success. */
const runFailedTool = async (page: Page, stack: Stack): Promise<void> => {
  await setMcpServer(stack, {
    id: "failing-mcp",
    name: "guard",
    command: process.execPath,
    args: [join(FIXTURES, "failing-mcp.mjs")],
    autoApprove: true,
  });
  await openDraftSession(page, stack);
  await send(page, "Destroy one record");
  await page
    .getByText("One call failed and one call returned.", { exact: true })
    .waitFor({ timeout: 90_000 });
  await openChain(page);

  // Two calls of the same part type, one failure and one success. The page
  // must tell them apart: both in the same state is the drift this case
  // catches.
  const rowOf = async (
    tool: string
  ): Promise<"failed" | "complete" | "absent"> => {
    const failed = page
      .locator('[data-slot="agent-step-row"][data-status="failed"]')
      .filter({ hasText: tool });
    if ((await failed.count()) > 0) {
      return "failed";
    }
    const complete = page
      .locator('[data-slot="agent-step-row"][data-status="complete"]')
      .filter({ hasText: tool });
    return (await complete.count()) > 0 ? "complete" : "absent";
  };
  const destroyStatus = await rowOf("destroy");
  const echoStatus = await rowOf("echo");
  record(
    "failed-tool.rows-differ",
    destroyStatus === "failed" && echoStatus === "complete" ? "PASS" : "FAIL",
    `destroy row: ${destroyStatus}; echo row: ${echoStatus}`
  );

  const failedRow = page
    .locator('[data-slot="agent-step-row"][data-status="failed"]')
    .filter({ hasText: "destroy" })
    .first();
  if ((await failedRow.count()) > 0) {
    await failedRow.click();
    await sleep(800);
  }
  await shot(page, "01-failed-dynamic-tool.png");

  const session = await waitForSession(stack);
  const content = await turnContent(stack, session.id);
  const dynamicParts = content
    .flatMap((step) => step.content ?? [])
    .filter((entry) => entry?.type === "dynamic-tool");
  const byTool = new Map(
    dynamicParts.map((entry) => [String(entry.toolName), entry])
  );
  const destroyPart = byTool.get("guard__destroy");
  const echoPart = byTool.get("guard__echo");
  record(
    "failed-tool.record-shape",
    dynamicParts.length === 2 &&
      destroyPart?.state === "output-available" &&
      destroyPart?.output?.code === "error" &&
      echoPart?.state === "output-available" &&
      echoPart?.output?.code === "ok"
      ? "PASS"
      : "FAIL",
    `recorded parts: ${JSON.stringify(
      dynamicParts.map((entry) => ({
        toolName: entry.toolName,
        pluginId: entry.pluginId,
        state: entry.state,
        code: entry.output?.code,
      }))
    )}`
  );
  writeFileSync(
    join(caseDir, "turn-content.json"),
    `${JSON.stringify(content, undefined, 2)}\n`
  );
};

/** A title that fails while the turn runs retracts, and leaves no half step. */
const runTitleFailure = async (page: Page, stack: Stack): Promise<void> => {
  await openDraftSession(page, stack);
  await send(page, "Answer while the title fails");
  await page
    .getByText("Answered while the title failed.", { exact: true })
    .waitFor({ timeout: 60_000 });
  await page
    .locator('[data-slot="assistant-message"][data-turn-status="done"]')
    .first()
    .waitFor({ timeout: 60_000 });

  const assistant = page.locator('[data-slot="assistant-message"]').first();
  const chainHeaders = await assistant
    .getByRole("button", { name: /^Worked for / })
    .count();
  const stepRows = await assistant
    .locator('[data-slot="agent-step-row"]')
    .count();
  record(
    "title-failure.no-residue",
    chainHeaders === 0 && stepRows === 0 ? "PASS" : "FAIL",
    `chain headers: ${chainHeaders}; step rows: ${stepRows}`
  );
  record(
    "title-failure.title-stays-placeholder",
    (await page.getByText("Untitled", { exact: true }).count()) > 0
      ? "PASS"
      : "FAIL",
    "the failed title left the placeholder in place"
  );
  await shot(page, "01-title-failure.png");

  const session = await waitForSession(stack);
  // The absence checks below mean nothing unless the title request really
  // failed. The API process logs that failure into the run directory, so copy
  // the line into the evidence folder and assert it is there.
  const apiLogPath = resolvePath(stack.dataDir, "..", "logs", "api.log");
  const failureLines = readFileSync(apiLogPath, "utf-8")
    .split("\n")
    .filter((line) => line.includes("failed to generate session title"));
  writeFileSync(join(caseDir, "api.log"), `${failureLines.join("\n")}\n`);
  record(
    "title-failure.trigger-recorded",
    failureLines.some((line) => line.includes("400")) ? "PASS" : "FAIL",
    `title failure log lines: ${failureLines.length}`
  );

  const events = readEvents(stack, session.id);
  const halfStep = events.filter(
    (line) =>
      line.type === "step.settle" && line.payload?.step?.type === "extension"
  );
  record(
    "title-failure.empty-step-not-persisted",
    halfStep.length === 0 ? "PASS" : "FAIL",
    `settled extension steps: ${halfStep.length}`
  );

  const content = await turnContent(stack, session.id);
  const recorded = content.filter((step) => step?.type === "extension");
  record(
    "title-failure.record-clean",
    recorded.length === 0 ? "PASS" : "FAIL",
    `recorded extension steps: ${recorded.length}`
  );
  writeFileSync(
    join(caseDir, "events.jsonl"),
    `${events.map((line) => JSON.stringify(line)).join("\n")}\n`
  );
};

/** The real oRPC stream carries the extension frames, and persists none. */
const runWire = async (): Promise<void> => {
  const stack = await startStack({
    scenario: join(SCENES, "extension-plain-title.json"),
  });
  const client: AppRouterClient = createORPCClient(
    new RPCLink({
      headers: { authorization: `Bearer ${stack.token}` },
      url: `${stack.apiUrl}/api/rpc`,
    })
  );
  const sessionId = generateSessionId();
  const frames: Record<string, unknown>[] = [];
  const now = Date.now();
  const turn = {
    id: `turn-${now}`,
    type: "user" as const,
    createdAt: now,
    status: "done" as const,
    content: [
      {
        id: `step-${now}`,
        type: "user" as const,
        createdAt: now,
        status: "done" as const,
        content: [
          {
            id: `text-${now}`,
            type: "text" as const,
            text: "One plain question over oRPC",
            state: "done" as const,
            createdAt: now,
          },
        ],
      },
    ],
  };

  try {
    // Subscribe first: a session with no row may already hold a subscriber.
    const stream = await client.session.streamSessionEvents({ sessionId });
    const reader = eventIteratorToUnproxiedDataStream(stream).getReader();
    const readLoop = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            return;
          }
          frames.push(value as Record<string, unknown>);
        }
      } catch (error) {
        frames.push({ readError: String(error) });
      }
    })();

    await client.session.createSession({
      sessionId,
      turns: [turn],
      model: { providerId: "fake", modelId: "fake-fast" },
    });

    const deadline = Date.now() + 60_000;
    const titleEnd = () =>
      frames
        .map(innerOf)
        .find(
          (frame) =>
            frame.type === "extension.part.end" &&
            frame.pluginId === "builtin.title"
        );
    while (titleEnd() === undefined && Date.now() < deadline) {
      await sleep(200);
    }
    await sleep(1500);
    try {
      await reader.cancel();
    } catch {
      // The stream may already be closed by the server.
    }
    await readLoop;

    const inner = frames.map(innerOf);
    record(
      "wire.subscriber-frames",
      frames.length > 0 ? "PASS" : "FAIL",
      `frames received: ${frames.length}`
    );
    record(
      "wire.extension-step-start",
      inner.some(
        (frame) =>
          frame.type === "step.start" &&
          frame.stepType === "extension" &&
          frame.pluginId === "builtin.title"
      )
        ? "PASS"
        : "FAIL",
      "step.start named the extension step for builtin.title"
    );
    record(
      "wire.part-upsert-end",
      inner.some(
        (frame) =>
          frame.type === "extension.part.upsert" &&
          frame.pluginId === "builtin.title"
      ) && titleEnd() !== undefined
        ? "PASS"
        : "FAIL",
      "extension.part.upsert and extension.part.end arrived live"
    );
    record(
      "wire.run-settled",
      frames.some((frame) => frame.type === "run.end") ? "PASS" : "FAIL",
      "the stream carried run.end"
    );

    // The plain scene triggers no plugin hook. Zero frames stays BLOCKED
    // because this case does not exercise the mounted producer. A frame means
    // the check found a producer it does not yet know how to judge for
    // delivery plus zero persistence, so it fails closed.
    const transient = inner.filter((frame) => frame.type === "extension");
    record(
      "wire.transient-frames",
      transient.length === 0 ? "BLOCKED" : "FAIL",
      transient.length === 0
        ? "this plain scene triggers no plugin hook, so the check cannot prove the transient frame"
        : `unexpected transient frames: ${transient.length}; the plain scene should not trigger a plugin hook`
    );

    const lines = readEvents(stack, sessionId);
    record(
      "wire.frames-not-persisted",
      lines.length > 0 &&
        !lines.some((line) => String(line.type).startsWith("extension"))
        ? "PASS"
        : "FAIL",
      `persisted lines: ${lines.length}; no extension frame`
    );
    record(
      "wire.settled-step-persisted",
      lines.some(
        (line) =>
          line.type === "step.settle" &&
          line.payload?.step?.type === "extension"
      )
        ? "PASS"
        : "FAIL",
      "the log keeps the settled extension step"
    );

    writeFileSync(
      join(caseDir, "frames.json"),
      `${JSON.stringify({ frames }, undefined, 2)}\n`
    );
    writeFileSync(
      join(caseDir, "events.jsonl"),
      `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`
    );
  } finally {
    await stack.stop({ keep: true });
  }
};

const runCase = async (name: CaseName): Promise<void> => {
  caseDir = join(evidenceRoot, name);
  mkdirSync(caseDir, { recursive: true });
  console.log(`[case] ${name}`);

  if (name === "wire") {
    await runWire();
    return;
  }

  const scenarioByName: Record<string, string> = {
    plain: "extension-plain-title.json",
    approval: "extension-approval-scope.json",
    "failed-tool": "extension-failed-dynamic-tool.json",
    "title-failure": "extension-title-failure.json",
  };
  const scenarioFile = scenarioByName[name];
  if (scenarioFile === undefined) {
    throw new Error(`no scene for case "${name}"`);
  }
  const stack = await startStack({ scenario: join(SCENES, scenarioFile) });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") {
      console.log(`[console] ${message.text()}`);
    }
  });

  try {
    if (name === "plain") {
      await runPlain(page, stack);
    } else if (name === "approval") {
      await runApproval(page, stack);
    } else if (name === "failed-tool") {
      await runFailedTool(page, stack);
    } else {
      await runTitleFailure(page, stack);
    }
  } finally {
    await browser.close();
    await stack.stop({ keep: true });
  }
};

const main = async (): Promise<void> => {
  console.log(`[verify] extension protocol; cases: ${selected.join(", ")}`);
  console.log(`[verify] evidence=${evidenceRoot}`);

  for (const name of selected) {
    await runCase(name);
  }

  const failed = checks.filter((check) => check.status === "FAIL");
  const blocked = checks.filter((check) => check.status === "BLOCKED");
  writeFileSync(
    join(evidenceRoot, "summary.json"),
    `${JSON.stringify({ stamp, checks }, undefined, 2)}\n`
  );
  console.log(
    `[summary] ${checks.length - failed.length - blocked.length}/${checks.length} passed, ` +
      `${failed.length} failed, ${blocked.length} blocked`
  );
  process.exit(failed.length === 0 ? 0 : 1);
};

void main();
