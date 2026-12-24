/**
 * Live proof for the three-scope Memory system.
 *
 * The helper starts one isolated stack with the memory scene, then drives the
 * real API and settings page. It writes evidence under
 * `.e2e/verify/evidence/<stamp>-memory/` and keeps the run directory.
 *
 * Usage:
 *   vp exec tsx docs/verify-aify-zero/scripts/memory.ts
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { AgentUserTurn } from "@workspace/agent-client";
import { eq } from "drizzle-orm";

import { startStack, waitFor } from "../../../e2e/harness";
import type { Stack } from "../../../e2e/harness";
import { rpcClient } from "../../../e2e/outbox-helpers";
import {
  closeDb,
  createDb,
  session_memory_state_table,
  session_table,
} from "../../../packages/db/src/index.js";
import { configurePlaywrightEnv } from "../../../scripts/playwright-env.js";

configurePlaywrightEnv();
// Configure the browser paths before `@playwright/test` loads.
const { chromium, expect } = await import("@playwright/test");

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SCENARIO = "docs/verify-aify-zero/scenes/memory.json";
const MODEL = { providerId: "fake", modelId: "fake-fast" } as const;
const SOURCE_SESSION = "memory-recall-source";
const TARGET_SESSION = "memory-tools-live";
const PROJECT_SIBLING_SESSION = "memory-project-sibling";
const FOREIGN_PROJECT_SESSION = "memory-foreign-project";
const PROJECT_RECALL_SESSION = "memory-project-recall";
const IDLE_SESSION = "memory-idle-source";
const UI_DELETE_PATH = "UI-DELETE.md";
const SOURCE_TURN =
  "The lighthouse password is marigold-742. Keep it for later.";
const INITIAL_INDEX =
  "# Memory\n\n- [Baseline](seed.md)\n- seed: marigold-742\n";
const PROJECT_SOURCE_PROMPT =
  "PROJECT_SOURCE_TOKEN: the shared architecture uses project-orchid-815 for storage.";
const FOREIGN_PROJECT_PROMPT =
  "FOREIGN_PROJECT_TOKEN: the foreign project uses foreign-cedar-999 for storage.";
const PROJECT_RECALL_PROMPT =
  "PROJECT_RECALL_TOKEN Use Project recall for the shared architecture fact, and check that the foreign project secret is not visible. Report what you found.";
const TTL_REFRESH_PROMPT =
  "TTL_REFRESH_TOKEN Continue after the memory index changed while the session was idle for more than 60 minutes.";
const IDLE_PROMPT =
  "IDLE_AUTO_TOKEN Remember that the release checklist needs two approvals from the on-call operators, and each approval names the migration owner plus the rollback owner before any production change starts, so every deployment leaves a clear audit trail for the next reviewer and the overnight team.";

type ToolResultPart = {
  readonly type?: string;
  readonly output?: {
    readonly code?: string;
    readonly output?: unknown;
    readonly metadata?: unknown;
  };
};

type EventLine = {
  readonly type?: string;
  readonly payload?: {
    readonly step?: {
      readonly content?: readonly ToolResultPart[];
    };
  };
};

const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
const evidenceDir = join(
  REPO_ROOT,
  ".e2e",
  "verify",
  "evidence",
  `${stamp}-memory`
);
mkdirSync(evidenceDir, { recursive: true });

const record = (line: string): void => {
  console.log(`[memory-verify] ${line}`);
};

const saveJson = (name: string, value: unknown): void => {
  writeFileSync(join(evidenceDir, name), `${JSON.stringify(value, null, 2)}\n`);
};

const assert = (condition: boolean, message: string): void => {
  if (!condition) {
    throw new Error(message);
  }
};

const userTurn = (id: string, text: string): AgentUserTurn => {
  const createdAt = Date.now();
  return {
    id,
    type: "user",
    createdAt,
    status: "done",
    content: [
      {
        id: `${id}-step`,
        type: "user",
        createdAt,
        status: "done",
        content: [{ type: "text", text, createdAt }],
      },
    ],
  };
};

const memoryTokens = (
  breakdown: Awaited<
    ReturnType<ReturnType<typeof rpcClient>["session"]["getContextBreakdown"]>
  >
): number | undefined =>
  breakdown.breakdown?.categories.find((category) => category.key === "memory")
    ?.tokens;

let stack: Stack | undefined;
let database: ReturnType<typeof createDb> | undefined;
try {
  stack = await startStack({ scenario: SCENARIO });
  record(`stack started (${SCENARIO})`);
  const liveStack = stack;
  const liveDatabase = createDb({
    url: `file:${join(dirname(liveStack.dataDir), "db", "app.db")}`,
  });
  database = liveDatabase;
  const client = rpcClient(liveStack);
  const { origin } = new URL(liveStack.loginUrl);

  await client.setting.update({
    defaultModel: MODEL,
    memoryEnabled: true,
    memoryAutoDream: true,
  });
  const project = await client.project.create({
    name: "Memory verify",
    primaryDir: liveStack.projectDir,
    additionalDirs: [],
  });
  if (project === null) {
    throw new Error("The Memory verify project was not created.");
  }
  const foreignProjectDir = join(
    dirname(liveStack.projectDir),
    "foreign-project"
  );
  mkdirSync(foreignProjectDir, { recursive: true });
  const foreignProject = await client.project.create({
    name: "Foreign memory",
    primaryDir: foreignProjectDir,
    additionalDirs: [],
  });
  if (foreignProject === null) {
    throw new Error("The Foreign memory project was not created.");
  }
  const { bot: siblingBot } = await client.bot.create({
    name: "Memory sibling Bot",
    defaultModel: MODEL,
  });
  await client.memory.writeFile({
    scope: "operator",
    path: "MEMORY.md",
    content: INITIAL_INDEX,
  });
  await client.memory.writeFile({
    scope: "operator",
    path: "seed.md",
    content: "baseline seed\n",
  });
  await client.memory.writeFile({
    scope: "bot",
    scopeId: "default",
    path: "default-bot.md",
    content: "# Default Bot note\n",
  });
  await client.memory.writeFile({
    scope: "bot",
    scopeId: siblingBot.id,
    path: "sibling-bot.md",
    content: "# Sibling Bot note\n",
  });
  await client.memory.writeFile({
    scope: "project",
    scopeId: project.id,
    path: "project-primary.md",
    content: "# Primary project note\n",
  });
  await client.memory.writeFile({
    scope: "project",
    scopeId: foreignProject.id,
    path: "project-foreign.md",
    content: "# Foreign project note\n",
  });

  const waitSettled = async (sessionId: string, minTurns: number) =>
    await waitFor(
      async () => {
        const { session } = await client.session.getSession({ sessionId });
        if (session === null || session.activeStreamId !== null) {
          return;
        }
        const turns = await client.session.listSessionTurns({ sessionId });
        const last = turns.at(-1);
        return turns.length >= minTurns &&
          last?.status === "done" &&
          last.type === "assistant"
          ? turns
          : undefined;
      },
      `session ${sessionId} to settle`,
      90_000
    );

  const readToolResults = (sessionId: string): ToolResultPart[] =>
    readFileSync(
      join(liveStack.dataDir, "sessions", sessionId, "events.jsonl"),
      "utf-8"
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as EventLine)
      .filter((event) => event.type === "step.settle")
      .flatMap((event) => event.payload?.step?.content ?? [])
      .filter(
        (part) => typeof part.type === "string" && part.type.startsWith("tool-")
      );

  await client.session.createSession({
    sessionId: PROJECT_SIBLING_SESSION,
    model: MODEL,
    botId: siblingBot.id,
    projectId: project.id,
    turns: [userTurn("memory-project-source-turn", PROJECT_SOURCE_PROMPT)],
  });
  await waitSettled(PROJECT_SIBLING_SESSION, 2);
  await client.session.createSession({
    sessionId: FOREIGN_PROJECT_SESSION,
    model: MODEL,
    projectId: foreignProject.id,
    turns: [userTurn("memory-foreign-project-turn", FOREIGN_PROJECT_PROMPT)],
  });
  await waitSettled(FOREIGN_PROJECT_SESSION, 2);
  record("project-scoped recall source sessions settled");

  await client.session.createSession({
    sessionId: PROJECT_RECALL_SESSION,
    model: MODEL,
    projectId: project.id,
    turns: [userTurn("memory-project-recall-turn", PROJECT_RECALL_PROMPT)],
  });
  await waitSettled(PROJECT_RECALL_SESSION, 2);
  const projectToolResults = readToolResults(PROJECT_RECALL_SESSION);
  const projectSearchResults = projectToolResults.filter(
    (part) => part.type === "tool-search-transcripts"
  );
  assert(
    projectSearchResults.length === 2,
    "Project recall did not run both scoped searches"
  );
  const [sharedSearch, isolationSearch] = projectSearchResults;
  if (sharedSearch === undefined || isolationSearch === undefined) {
    throw new Error("Project recall did not return both search results");
  }
  assert(
    sharedSearch?.output?.code === "ok",
    "Project recall did not return a successful shared-project search"
  );
  assert(
    isolationSearch?.output?.code === "ok",
    "Project recall did not return a successful isolation search"
  );
  const sharedOutput = sharedSearch.output?.output as
    | { readonly hits?: readonly { readonly sessionId?: string }[] }
    | undefined;
  assert(
    (sharedOutput?.hits ?? []).some(
      (hit) => hit.sessionId === PROJECT_SIBLING_SESSION
    ),
    "Project recall did not cross Bot boundaries inside the attached Project"
  );
  const isolationOutput = isolationSearch.output?.output as
    | {
        readonly hits?: readonly { readonly sessionId?: string }[];
        readonly total?: number;
      }
    | undefined;
  assert(
    isolationOutput?.total === 0 && (isolationOutput.hits ?? []).length === 0,
    "Project recall leaked a session from another Project"
  );
  saveJson("01-project-recall.json", {
    projectId: project.id,
    foreignProjectId: foreignProject.id,
    siblingBotId: siblingBot.id,
    sharedSearch,
    isolationSearch,
  });
  record("Project recall verified across Bots and kept foreign Projects out");

  await client.session.createSession({
    sessionId: SOURCE_SESSION,
    model: MODEL,
    turns: [userTurn("memory-source-turn", SOURCE_TURN)],
  });
  await waitSettled(SOURCE_SESSION, 2);
  record("recall source session settled");

  await client.session.createSession({
    sessionId: TARGET_SESSION,
    model: MODEL,
    turns: [
      userTurn(
        "memory-tools-turn",
        "Use the Memory tools and recall tools, then report what you verified."
      ),
    ],
  });
  await waitSettled(TARGET_SESSION, 2);
  record("Memory tools turn settled");

  const toolResults = readToolResults(TARGET_SESSION);
  const toolResult = (name: string) =>
    toolResults.find((part) => part.type === `tool-${name}`)?.output;
  for (const name of [
    "memory-list",
    "memory-read",
    "memory-write",
    "memory-edit",
    "memory-delete",
    "search-transcripts",
    "read-transcript",
  ]) {
    assert(
      toolResult(name)?.code === "ok",
      `${name} did not return a successful tool result`
    );
  }
  assert(
    JSON.stringify(toolResult("memory-list")?.output).includes("MEMORY.md"),
    "memory-list did not return the operator index"
  );
  assert(
    JSON.stringify(toolResult("search-transcripts")?.output).includes(
      SOURCE_SESSION
    ),
    "search-transcripts did not find the seeded session"
  );
  assert(
    JSON.stringify(toolResult("read-transcript")?.output).includes(
      "marigold-742"
    ),
    "read-transcript did not return the seeded content"
  );
  saveJson("01-tool-results.json", toolResults);
  const operatorState = await client.memory.state({ scope: "operator" });
  assert(
    !operatorState.files.some((file) => file.path === "seed.md"),
    "memory-delete did not remove seed.md"
  );
  saveJson("01-operator-state.json", operatorState);

  const live = await client.memory.readFile({
    scope: "operator",
    path: "LIVE.md",
  });
  assert(
    live.content.includes("marigold-743"),
    "memory-edit did not update LIVE.md"
  );
  saveJson("01-memory-tools.json", live);

  const firstBreakdown = await waitFor(
    async () => {
      const result = await client.session.getContextBreakdown({
        sessionId: TARGET_SESSION,
      });
      return memoryTokens(result) === undefined ? undefined : result;
    },
    "the Memory Context Breakdown to appear",
    30_000
  );
  const firstMemoryTokens = memoryTokens(firstBreakdown);
  assert(
    firstMemoryTokens !== undefined && firstMemoryTokens > 0,
    "the Context Breakdown has no Memory category"
  );
  saveJson("02-context-breakdown.json", firstBreakdown);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      locale: "en-US",
      viewport: { width: 1280, height: 900 },
    });
    const failedMemoryResponses: { status: number; url: string }[] = [];
    page.on("response", (response) => {
      if (
        response.url().includes("/api/rpc/memory/") &&
        response.status() >= 400
      ) {
        failedMemoryResponses.push({
          status: response.status(),
          url: response.url(),
        });
      }
    });
    await page.goto(liveStack.loginUrl);
    await expect(
      page.getByText("New Session", { exact: true }).first()
    ).toBeVisible({ timeout: 20_000 });
    await page.goto(`${origin}/settings/memory`);
    await expect(page.getByText("Memory", { exact: true }).first()).toBeVisible(
      {
        timeout: 20_000,
      }
    );
    await page.screenshot({
      path: join(evidenceDir, "01-memory-settings.png"),
      fullPage: true,
    });

    await page.goto(`${origin}/sessions/${TARGET_SESSION}`);
    await page.getByRole("button", { name: "Context window usage" }).click();
    const contextPanel = page.getByRole("dialog", { name: "Context Window" });
    await expect(contextPanel.getByText("Memory", { exact: true })).toBeVisible(
      {
        timeout: 20_000,
      }
    );
    await page.screenshot({
      path: join(evidenceDir, "02-context-breakdown.png"),
      fullPage: true,
    });
    await page.keyboard.press("Escape");

    await page.goto(`${origin}/settings/memory`);
    const exportDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export Markdown" }).click();
    const download = await exportDownload;
    const exportPath = await download.path();
    if (exportPath !== null) {
      const exported = readFileSync(exportPath, "utf-8");
      assert(
        exported.includes("marigold-743"),
        "the downloaded Markdown export does not include LIVE.md"
      );
      writeFileSync(join(evidenceDir, "exported-memory.md"), exported);
    }

    const enlargedIndex = `${INITIAL_INDEX}\n${Array.from(
      { length: 30 },
      (_, index) => `- refreshed line ${index}: ${"memory ".repeat(12)}`
    ).join("\n")}\n`;
    await client.memory.writeFile({
      scope: "operator",
      path: "MEMORY.md",
      content: enlargedIndex,
    });
    await client.session.createSession({
      sessionId: TARGET_SESSION,
      model: MODEL,
      turns: [userTurn("memory-second-turn", "Continue the memory check.")],
    });
    await waitSettled(TARGET_SESSION, 4);
    const secondBreakdown = await client.session.getContextBreakdown({
      sessionId: TARGET_SESSION,
    });
    assert(
      memoryTokens(secondBreakdown) === firstMemoryTokens,
      "the active session refreshed its frozen Memory Snapshot after a file write"
    );
    saveJson("03-frozen-breakdown.json", secondBreakdown);

    await client.session.setApprovalPolicy({
      sessionId: TARGET_SESSION,
      approvalPolicy: "auto",
    });
    await client.session.createSession({
      sessionId: TARGET_SESSION,
      model: MODEL,
      turns: [
        userTurn("memory-third-turn", "Continue after the policy change."),
      ],
    });
    await waitSettled(TARGET_SESSION, 6);
    const refreshedBreakdown = await client.session.getContextBreakdown({
      sessionId: TARGET_SESSION,
    });
    assert(
      memoryTokens(refreshedBreakdown) !== firstMemoryTokens,
      "the Memory Snapshot did not refresh after the prefix digest changed"
    );
    saveJson("04-refreshed-breakdown.json", refreshedBreakdown);

    await client.memory.writeFile({
      scope: "operator",
      path: "MEMORY.md",
      content: INITIAL_INDEX,
    });
    const idleSince = new Date(Date.now() - 61 * 60 * 1000);
    await liveDatabase
      .update(session_memory_state_table)
      .set({
        snapshotFrozenAt: idleSince,
        snapshotLastUsedAt: idleSince,
      })
      .where(eq(session_memory_state_table.sessionId, TARGET_SESSION));
    await client.session.createSession({
      sessionId: TARGET_SESSION,
      model: MODEL,
      turns: [userTurn("memory-ttl-turn", TTL_REFRESH_PROMPT)],
    });
    await waitSettled(TARGET_SESSION, 8);
    const ttlBreakdown = await client.session.getContextBreakdown({
      sessionId: TARGET_SESSION,
    });
    const refreshedMemoryTokens = memoryTokens(refreshedBreakdown);
    const ttlMemoryTokens = memoryTokens(ttlBreakdown);
    assert(
      ttlMemoryTokens !== undefined &&
        ttlMemoryTokens !== refreshedMemoryTokens,
      "the Memory Snapshot did not refresh after the 60 minute idle TTL"
    );
    const [ttlState] = await liveDatabase
      .select()
      .from(session_memory_state_table)
      .where(eq(session_memory_state_table.sessionId, TARGET_SESSION))
      .limit(1);
    const frozenAt = ttlState?.snapshotFrozenAt;
    if (
      !(frozenAt instanceof Date) ||
      frozenAt.getTime() <= idleSince.getTime()
    ) {
      throw new Error(
        "the idle TTL refresh did not stamp a new frozen snapshot"
      );
    }
    saveJson("08-ttl-refresh.json", {
      backdatedAt: idleSince.toISOString(),
      refreshedMemoryTokens,
      ttlMemoryTokens,
      snapshotFrozenAt: frozenAt.toISOString(),
      snapshotLastUsedAt: ttlState?.snapshotLastUsedAt?.toISOString() ?? null,
      ttlBreakdown,
    });
    record("60 minute idle TTL refreshed the frozen Memory Snapshot");

    await page.goto(`${origin}/settings/memory`);
    await page.getByRole("radio", { exact: true, name: "Bot" }).click();
    const botPicker = page.getByRole("combobox", { name: "Memory target" });
    const { bots: listedBots } = await client.bot.list();
    const defaultBot = listedBots.find((bot) => bot.id === "default");
    if (defaultBot === undefined) {
      throw new Error("The Default Bot was not listed.");
    }
    await expect(botPicker).toContainText(defaultBot.name);
    await expect(
      page.getByText("default-bot.md", { exact: true })
    ).toBeVisible();
    await botPicker.click();
    await page
      .getByRole("option", { exact: true, name: "Memory sibling Bot" })
      .click();
    await expect(botPicker).toContainText(siblingBot.name);
    await expect(
      page.getByText("sibling-bot.md", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("default-bot.md", { exact: true })
    ).toBeHidden();

    await page.getByRole("radio", { exact: true, name: "Project" }).click();
    const projectPicker = page.getByRole("combobox", { name: "Memory target" });
    await expect(projectPicker).toBeVisible();
    await projectPicker.click();
    await page
      .getByRole("option", { exact: true, name: "Foreign memory" })
      .click();
    await expect(projectPicker).toContainText("Foreign memory");
    await expect(
      page.getByText("project-foreign.md", { exact: true })
    ).toBeVisible();
    await projectPicker.click();
    await page
      .getByRole("option", { exact: true, name: "Memory verify" })
      .click();
    await expect(projectPicker).toContainText("Memory verify");
    await expect(
      page.getByText("project-primary.md", { exact: true })
    ).toBeVisible();
    await page.screenshot({
      path: join(evidenceDir, "05-multi-target.png"),
      fullPage: true,
    });
    saveJson("05-multi-target.json", {
      selectedBot: siblingBot.id,
      selectedProject: project.id,
      foreignProject: foreignProject.id,
    });
    record("Bot and Project target pickers selected multiple targets");

    await page.goto(`${origin}/settings/memory`);
    const liveRow = page
      .locator('[data-slot="item"]')
      .filter({ hasText: "LIVE.md" });
    await expect(liveRow).toHaveCount(1);
    await liveRow.getByRole("button", { name: "Open" }).click();
    const liveEditor = page.locator('textarea[aria-label="LIVE.md"]');
    await expect(liveEditor).toHaveValue(/marigold-743/u);
    const moveScope = page.getByRole("combobox", { name: "Move to scope" });
    await moveScope.click();
    await page.getByRole("option", { exact: true, name: "Project" }).click();
    await expect(moveScope).toContainText("Project");
    const moveTarget = page.getByRole("combobox", { name: "Move to target" });
    await moveTarget.click();
    await page
      .getByRole("option", { exact: true, name: "Memory verify" })
      .click();
    await expect(moveTarget).toContainText("Memory verify");
    const beforeMove = await client.memory.state({ scope: "operator" });
    assert(
      beforeMove.files.some((file) => file.path === "LIVE.md"),
      "LIVE.md is not in operator scope before the move"
    );
    failedMemoryResponses.length = 0;
    await page.getByRole("button", { exact: true, name: "Move" }).click();
    const movedState = await waitFor(
      async () => {
        const state = await client.memory.state({
          scope: "project",
          scopeId: project.id,
        });
        return state.files.some((file) => file.path === "LIVE.md")
          ? state
          : undefined;
      },
      "the moved LIVE.md to appear in the primary Project",
      30_000
    );
    await expect(liveRow).toHaveCount(0);
    await page.waitForTimeout(750);
    assert(
      failedMemoryResponses.length === 0,
      `the UI Move produced failed Memory requests: ${JSON.stringify(failedMemoryResponses)}`
    );
    const moved = await client.memory.readFile({
      scope: "project",
      scopeId: project.id,
      path: "LIVE.md",
    });
    assert(
      moved.content.includes("marigold-743"),
      "the moved project file has the wrong content"
    );
    saveJson("05-move.json", {
      from: beforeMove,
      movedState,
      projectId: project.id,
      moved,
      failedMemoryResponses,
    });

    const exportResult = await client.memory.exportMarkdown({});
    assert(
      exportResult.markdown.includes("LIVE.md") &&
        exportResult.markdown.includes("marigold-743"),
      "the Markdown export does not include the moved note"
    );
    writeFileSync(join(evidenceDir, "api-export.md"), exportResult.markdown);

    await page.goto(`${origin}/settings/memory`);
    await page.getByRole("button", { name: "Dream Now" }).click();
    const manualRun = await waitFor(
      async () => {
        const result = await client.memory.listRuns({ scope: "operator" });
        const [run] = result.runs;
        return run !== undefined &&
          run.trigger === "manual" &&
          run.status === "done"
          ? run
          : undefined;
      },
      "manual Dreaming to finish",
      90_000
    );
    const dream = await client.memory.readFile({
      scope: "operator",
      path: "DREAM.md",
    });
    assert(
      dream.content.includes("manual-dream-write"),
      "manual Dreaming did not write DREAM.md"
    );
    saveJson("06-dreaming.json", { run: manualRun, dream });
    await page.screenshot({
      path: join(evidenceDir, "03-dreaming.png"),
      fullPage: true,
    });
    await page.getByRole("radio", { name: "Dreaming History" }).click();
    await expect(page.getByText("Manual", { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await page.screenshot({
      path: join(evidenceDir, "03-dreaming-history.png"),
      fullPage: true,
    });

    const side = await client.session.createSideSession({
      sessionId: TARGET_SESSION,
    });
    const sideTurnList = await client.session.listSessionTurns({
      sessionId: side.sessionId,
    });
    const sideTurns = sideTurnList.length;
    await client.session.createSession({
      sessionId: side.sessionId,
      model: MODEL,
      turns: [
        userTurn("memory-readonly-turn", "Check the read-only Memory tools."),
      ],
    });
    await waitFor(
      async () => {
        const { session } = await client.session.getSession({
          sessionId: side.sessionId,
        });
        if (session === null || session.activeStreamId !== null) {
          return;
        }
        const turns = await client.session.listSessionTurns({
          sessionId: side.sessionId,
        });
        const last = turns.at(-1);
        return turns.length > sideTurns &&
          last?.status === "done" &&
          last.type === "assistant"
          ? turns
          : undefined;
      },
      "the read-only Side Session to settle",
      60_000
    );
    const toolNames: string[] = [];
    for (const name of readdirSync(
      join(liveStack.dataDir, "sessions", side.sessionId, "requests")
    )) {
      let value: unknown;
      try {
        value = JSON.parse(
          readFileSync(
            join(
              liveStack.dataDir,
              "sessions",
              side.sessionId,
              "requests",
              name
            ),
            "utf-8"
          )
        );
      } catch {
        continue;
      }
      if (!Array.isArray(value)) {
        continue;
      }
      for (const item of value as unknown[]) {
        if (item === null || typeof item !== "object") {
          continue;
        }
        const { name: toolName } = item as { name?: unknown };
        if (typeof toolName === "string") {
          toolNames.push(toolName);
        }
      }
    }
    assert(
      toolNames.includes("memory-read") &&
        toolNames.includes("search-transcripts"),
      "the read-only session has no Memory read tools"
    );
    assert(
      !["memory-write", "memory-edit", "memory-delete"].some((name) =>
        toolNames.includes(name)
      ),
      "the read-only session exposes a Memory write tool"
    );
    saveJson("07-readonly-tools.json", toolNames);

    await client.memory.writeFile({
      scope: "operator",
      path: UI_DELETE_PATH,
      content: "# Disposable note\n\nDelete this note through Settings.\n",
    });
    await page.goto(`${origin}/settings/memory`);
    const deleteRow = page
      .locator('[data-slot="item"]')
      .filter({ hasText: UI_DELETE_PATH });
    await expect(deleteRow).toHaveCount(1);
    await deleteRow.getByRole("button", { name: "Open" }).click();
    const deleteEditor = page.locator(
      `textarea[aria-label="${UI_DELETE_PATH}"]`
    );
    await expect(deleteEditor).toHaveValue(/Disposable note/u);
    failedMemoryResponses.length = 0;
    await page.getByRole("button", { name: "Delete file" }).click();
    const afterDelete = await waitFor(
      async () => {
        const state = await client.memory.state({ scope: "operator" });
        return state.files.some((file) => file.path === UI_DELETE_PATH)
          ? undefined
          : state;
      },
      "the disposable UI note to disappear from operator memory",
      30_000
    );
    await expect(deleteRow).toHaveCount(0);
    await page.waitForTimeout(750);
    assert(
      failedMemoryResponses.length === 0,
      `deleting a note produced failed Memory requests: ${JSON.stringify(failedMemoryResponses)}`
    );
    await expect(page.getByText("Request failed", { exact: true })).toHaveCount(
      0
    );
    saveJson("10-ui-delete.json", {
      deletedPath: UI_DELETE_PATH,
      failedMemoryResponses,
      remainingFiles: afterDelete.files.map((file) => file.path),
    });
    await page.screenshot({
      path: join(evidenceDir, "07-delete-success.png"),
      fullPage: true,
    });
    record("UI delete removed the note without a false 404 toast");

    await client.session.createSession({
      sessionId: IDLE_SESSION,
      model: MODEL,
      turns: [userTurn("memory-idle-source-turn", IDLE_PROMPT)],
    });
    await waitSettled(IDLE_SESSION, 2);
    const agedSessionAt = new Date(Date.now() - 16 * 60 * 1000);
    await liveDatabase
      .update(session_table)
      .set({ updatedAt: agedSessionAt })
      .where(eq(session_table.id, IDLE_SESSION));
    record("idle source session aged; waiting for the automatic scanner");
    const idleRun = await waitFor(
      async () => {
        const { runs } = await client.memory.listRuns({ limit: 50 });
        return runs.find(
          (run) =>
            run.trigger === "idle" &&
            run.sessionIds.includes(IDLE_SESSION) &&
            run.status !== "running"
        );
      },
      "automatic idle Dreaming to finish",
      180_000
    );
    assert(
      idleRun.status === "done",
      `automatic idle Dreaming ended as ${idleRun.status}: ${idleRun.error ?? "no error"}`
    );
    const idleFile = await client.memory.readFile({
      scope: "operator",
      path: "IDLE.md",
    });
    assert(
      idleFile.content.includes("idle-dreamed-491"),
      "automatic idle Dreaming did not write IDLE.md"
    );
    saveJson("09-idle-dreaming.json", {
      agedSessionAt: agedSessionAt.toISOString(),
      idleFile,
      run: idleRun,
    });
    await page.goto(`${origin}/settings/memory?scope=bot&id=default`);
    await expect(page.getByText("Memory", { exact: true }).first()).toBeVisible(
      {
        timeout: 20_000,
      }
    );
    await page.getByRole("radio", { name: "Dreaming History" }).click();
    await expect(page.getByText("Idle", { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await page.screenshot({
      path: join(evidenceDir, "06-idle-dreaming-history.png"),
      fullPage: true,
    });
    record("automatic idle Dreaming verified");

    record(`evidence=${evidenceDir}`);
    record("PASS memory");
  } finally {
    await browser.close();
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (database !== undefined) {
    closeDb(database);
  }
  if (stack !== undefined) {
    await stack.stop({ keep: true });
  }
}
