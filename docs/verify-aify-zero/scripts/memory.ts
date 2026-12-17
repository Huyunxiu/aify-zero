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
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, expect } from "@playwright/test";
import type { AgentUserTurn } from "@workspace/agent-client";

import { startStack, waitFor } from "../../../e2e/harness";
import type { Stack } from "../../../e2e/harness";
import { rpcClient } from "../../../e2e/outbox-helpers";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SCENARIO = "docs/verify-aify-zero/scenes/memory.json";
const MODEL = { providerId: "fake", modelId: "fake-fast" } as const;
const SOURCE_SESSION = "memory-recall-source";
const TARGET_SESSION = "memory-tools-live";
const SOURCE_TURN =
  "The lighthouse password is marigold-742. Keep it for later.";
const INITIAL_INDEX =
  "# Memory\n\n- [Baseline](seed.md)\n- seed: marigold-742\n";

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
try {
  stack = await startStack({ scenario: SCENARIO });
  record(`stack started (${SCENARIO})`);
  const client = rpcClient(stack);
  const { origin } = new URL(stack.loginUrl);

  await client.setting.update({
    defaultModel: MODEL,
    memoryEnabled: true,
    memoryAutoDream: true,
  });
  const project = await client.project.create({
    name: "Memory verify",
    primaryDir: stack.projectDir,
    additionalDirs: [],
  });
  if (project === null) {
    throw new Error("The Memory verify project was not created.");
  }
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

  type EventLine = {
    readonly type?: string;
    readonly payload?: {
      readonly step?: {
        readonly content?: readonly {
          readonly type?: string;
          readonly output?: {
            readonly code?: string;
            readonly output?: unknown;
            readonly metadata?: unknown;
          };
        }[];
      };
    };
  };
  const events = readFileSync(
    join(stack.dataDir, "sessions", TARGET_SESSION, "events.jsonl"),
    "utf-8"
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as EventLine);
  const toolResults = events
    .filter((event) => event.type === "step.settle")
    .flatMap((event) => event.payload?.step?.content ?? [])
    .filter(
      (part) => typeof part.type === "string" && part.type.startsWith("tool-")
    );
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
    await page.goto(stack.loginUrl);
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

    const beforeMove = await client.memory.state({ scope: "operator" });
    assert(
      beforeMove.files.some((file) => file.path === "LIVE.md"),
      "LIVE.md is not in operator scope before the move"
    );
    await client.memory.moveFile({
      fromScope: "operator",
      fromPath: "LIVE.md",
      toScope: "project",
      toScopeId: project.id,
    });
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
      projectId: project.id,
      moved,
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
    await page.getByRole("button", { name: "Dreaming History" }).click();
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
      join(stack.dataDir, "sessions", side.sessionId, "requests")
    )) {
      let value: unknown;
      try {
        value = JSON.parse(
          readFileSync(
            join(stack.dataDir, "sessions", side.sessionId, "requests", name),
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

    record(`evidence=${evidenceDir}`);
    record("PASS memory");
  } finally {
    await browser.close();
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (stack !== undefined) {
    await stack.stop({ keep: true });
  }
}
