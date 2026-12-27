/**
 * The Context Breakdown, read from the record through the session API.
 *
 * A real run against the fake provider proves that the sections, the skills,
 * the tools, and the messages of one request reach the endpoint, and that the
 * two levels sum to the authoritative Context Occupancy. Seeded branches prove
 * the cases a run does not make cheaply: a Fork that inherits its source step,
 * a compacted history, and a legacy request whose bodies are gone.
 */

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createCompactionTurn } from "@workspace/agent";
import type { McpConnectionHandle, McpServerConfig } from "@workspace/agent";
import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentToolSet,
  ContextBreakdown,
  StepRequest,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { startFakeProvider } from "@workspace/agent/testing";
import type { FakeProvider } from "@workspace/agent/testing";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import type { TestServer } from "./helpers";
import { createTestServer } from "./helpers";

const TEST_MODEL = { providerId: "test-provider", modelId: "test-model" };
const RUN_SESSION = "breakdown-run-session";
const MCP_TOOL_RESULT = { content: [] } as Awaited<
  ReturnType<McpConnectionHandle["callTool"]>
>;

/** One direct server and one deferred server, so the catalog has a real job. */
const mcpServer = (
  name: string,
  exposure: "direct" | "deferred"
): McpServerConfig => ({
  autoApprove: false,
  enabled: true,
  exposure,
  id: `breakdown-${name}`,
  name,
  transport: { args: [], command: "node", env: {}, type: "stdio" },
});

let server: TestServer;
let fakeProvider: FakeProvider;

const text = (content: string, at: number) => ({
  createdAt: at,
  state: "done" as const,
  text: content,
  type: "text" as const,
});

const skillCallPart = (at: number) => ({
  createdAt: at,
  input: { skill: "alpha" },
  output: '<skill_content name="alpha">\nDo alpha well.\n</skill_content>',
  rawInput: JSON.stringify({ skill: "alpha" }),
  state: "output-available" as const,
  toolCallId: "call-skill",
  toolName: "load-skill",
  type: "dynamic-tool" as const,
});

const assistantStep = (
  id: string,
  at: number,
  content: AgentAssistantStep<AgentToolSet>["content"]
): AgentAssistantStep<AgentToolSet> => ({
  content,
  createdAt: at,
  id,
  request: unrecordedRequestOf("test-model"),
  status: "done",
  type: "assistant",
});

const assistantTurn = (
  id: string,
  at: number,
  steps: AgentAssistantStep<AgentToolSet>[],
  contextTokens?: number
): AgentAssistantTurn<AgentToolSet> => ({
  ...(contextTokens === undefined
    ? {}
    : { completedAt: at + 1000, contextTokens }),
  content: steps,
  createdAt: at,
  id,
  status: "done",
  type: "assistant",
});

/** Write one request body and return the digest its step records. */
function saveBody(
  sessionDir: string,
  body: string
): { sha256: string; bytes: number } {
  const sha256 = createHash("sha256").update(body).digest("hex");
  const dir = path.join(sessionDir, "requests");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, sha256), body);
  return { sha256, bytes: Buffer.byteLength(body, "utf-8") };
}

/** The request of a seeded step, with its bodies written beside the session. */
function seededRequest(
  sessionDir: string,
  input: {
    prompt: string;
    sections: readonly { id: string; text: string }[];
    tools: string;
  }
): StepRequest {
  return {
    approvalPolicy: "unrestricted",
    model: TEST_MODEL.modelId,
    prompt: saveBody(sessionDir, input.prompt),
    sections: input.sections.map((section) => ({
      id: section.id,
      priority: 0,
      sha256: saveBody(sessionDir, section.text).sha256,
    })),
    tools: saveBody(sessionDir, input.tools),
  };
}

const categoryOf = (
  breakdown: ContextBreakdown | null,
  key: string
): ContextBreakdown["categories"][number] | undefined =>
  breakdown?.categories.find((category) => category.key === key);

const itemsOf = (breakdown: ContextBreakdown | null, key: string) =>
  categoryOf(breakdown, key)?.items ?? [];

/** Both levels of the invariant, as one readable assertion. */
function expectExactSums(breakdown: ContextBreakdown | null): void {
  expect(breakdown).not.toBeNull();
  if (breakdown === null) {
    return;
  }
  expect(
    breakdown.categories.reduce((sum, category) => sum + category.tokens, 0)
  ).toBe(breakdown.totalTokens);
  for (const category of breakdown.categories) {
    expect(category.items.reduce((sum, item) => sum + item.tokens, 0)).toBe(
      category.tokens
    );
  }
}

describe("the session Context Breakdown API", () => {
  beforeAll(async () => {
    fakeProvider = await startFakeProvider({
      scenario: {
        models: [TEST_MODEL.modelId],
        name: "context-breakdown",
        // The total is large enough that every row of this request keeps a
        // token after the largest-remainder reduction.
        rules: [
          {
            answer: "Load the skill",
            usage: { inputTokens: 100, outputTokens: 10 },
            when: { stream: false },
          },
          {
            toolCall: { args: { skill: "alpha" }, name: "load-skill" },
            usage: { inputTokens: 200, outputTokens: 30 },
            when: { stream: true },
          },
          {
            answer: "The skill is loaded.",
            usage: { inputTokens: 560, outputTokens: 40 },
            when: { stream: true },
          },
        ],
      },
    });
    server = await createTestServer("aify-context-breakdown-", {
      createMcpConnection: (config) => ({
        callTool: () => Promise.resolve(MCP_TOOL_RESULT),
        close: () => Promise.resolve(),
        listTools: () =>
          Promise.resolve(
            config.name === "directsvc"
              ? [
                  {
                    description: "Search the direct server.",
                    inputSchema: { type: "object" },
                    name: "search",
                  },
                ]
              : [
                  {
                    description: "A tool only the catalog names.",
                    inputSchema: { type: "object" },
                    name: "hidden",
                  },
                ]
          ),
      }),
    });
    vi.stubEnv("HOME", server.dir);

    const { bot } = await server.client.bot.create({
      mcp: {
        globalMode: "selected",
        globalServerIds: [],
        servers: [
          mcpServer("directsvc", "direct"),
          mcpServer("deferredsvc", "deferred"),
        ],
      },
      name: "Breakdown Bot",
    });

    await server.client.setting.update({
      providers: [
        {
          active: true,
          apiKey: "test",
          baseURL: fakeProvider.baseURL,
          id: TEST_MODEL.providerId,
          models: [{ active: true, id: TEST_MODEL.modelId, name: "Test" }],
          name: "Test",
          protocol: "chat-completions",
        },
      ],
    });

    // One context file in the Project and one in the Bot Home: two sources that
    // the prompt renders as two `<project_instructions>` blocks. The files are
    // long enough that both keep a token after the integer reduction. The
    // weights also include the machine's absolute paths, so short files can
    // lose the last token to a path-length change and drop one row.
    const projectDir = path.join(server.dir, "project");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      path.join(projectDir, "AGENTS.md"),
      "Read the project guide first. ".repeat(8)
    );
    const botHome = server.runtime.paths.getBotHomeDir(bot.id);
    mkdirSync(botHome, { recursive: true });
    writeFileSync(
      path.join(botHome, "AGENTS.md"),
      "Prefer small files. ".repeat(12)
    );

    // One Bot skill plus Built-in Plugin Skills (such as artifacts) so the
    // Available Skills index and the load-skill call have real entries to name.
    const skillDir = path.join(
      server.runtime.paths.getBotSkillsDir(bot.id),
      "alpha"
    );
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: alpha\ndescription: Does alpha well.\n---\nDo alpha well.\n"
    );

    const project = await server.client.project.create({
      additionalDirs: [],
      name: "breakdown project",
      primaryDir: projectDir,
    });
    if (project === null) {
      throw new Error("the project was not created");
    }

    const now = Date.now();
    await server.client.session.createSession({
      approvalPolicy: "unrestricted",
      botId: bot.id,
      model: TEST_MODEL,
      projectId: project.id,
      sessionId: RUN_SESSION,
      turns: [
        {
          content: [
            {
              content: [{ createdAt: now, text: "Load alpha.", type: "text" }],
              createdAt: now,
              id: "u1-step",
              status: "done",
              type: "user",
            },
          ],
          createdAt: now,
          id: "u1",
          status: "done",
          type: "user",
        },
      ],
    });

    await vi.waitFor(
      async () => {
        const session = await server.runtime.store.getSessionById(RUN_SESSION);
        if (session?.status !== "done") {
          throw new Error(`the run is not settled yet: ${session?.status}`);
        }
      },
      { interval: 50, timeout: 20_000 }
    );
  }, 40_000);

  afterAll(async () => {
    try {
      await server.close();
    } finally {
      await fakeProvider.close();
    }
  });

  test("answers the categories of a real request, and both levels sum", async () => {
    const { breakdown } = await server.client.session.getContextBreakdown({
      sessionId: RUN_SESSION,
    });

    const skills = itemsOf(breakdown, "skills");

    expectExactSums(breakdown);
    expect(breakdown?.totalTokens).toBe(600);
    expect({
      categories: breakdown?.categories.map((category) => category.key),
      contextFiles: itemsOf(breakdown, "contextFiles").length,
      indexCount: skills.find((item) => item.kind === "skillsIndex")?.count,
      loadedSkill: skills.find((item) => item.kind === "loadedSkill"),
      // The load-skill traffic belongs to Skills, so Messages keep no tool row.
      messageToolCalls: itemsOf(breakdown, "messages").find(
        (item) => item.kind === "toolCalls"
      ),
    }).toStrictEqual({
      categories: [
        "systemPrompt",
        "contextFiles",
        "skills",
        "tools",
        "memory",
        "messages",
      ],
      contextFiles: 2,
      indexCount: 1,
      loadedSkill: expect.objectContaining({ count: 1, name: "alpha" }),
      messageToolCalls: undefined,
    });
  });

  test("reads the built-in sections of the System Prompt", async () => {
    const { breakdown } = await server.client.session.getContextBreakdown({
      sessionId: RUN_SESSION,
    });
    const sections = itemsOf(breakdown, "systemPrompt").filter(
      (item) => item.kind === "instructionsSection"
    );

    expect(
      itemsOf(breakdown, "systemPrompt").find(
        (item) => item.kind === "baseInstructions"
      )
    ).toBeDefined();
    expect(sections.length).toBeGreaterThan(0);
  });

  test("tells a built-in tool group apart from a deferred tool catalog", async () => {
    const { breakdown } = await server.client.session.getContextBreakdown({
      sessionId: RUN_SESSION,
    });
    const tools = itemsOf(breakdown, "tools");

    expect(
      tools.find((item) => item.kind === "builtinTools")?.count
    ).toBeGreaterThan(0);
    // Only the direct server is declared on the step. The deferred one lives in
    // the catalog, so it adds no Tools row and adds a System Prompt section.
    expect(tools.find((item) => item.kind === "mcpServer")).toMatchObject({
      count: 1,
      name: "directsvc",
    });
    expect(tools.some((item) => item.name === "deferredsvc")).toBeFalsy();
    expect(
      itemsOf(breakdown, "systemPrompt").some(
        (item) => item.name === "tool-catalog"
      )
    ).toBeTruthy();
  });

  test("answers null for a session that does not exist", async () => {
    const { breakdown } = await server.client.session.getContextBreakdown({
      sessionId: "no-such-session",
    });

    expect(breakdown).toBeNull();
  });

  test("a Fork reads the source request before it makes a step of its own", async () => {
    const branch = await server.runtime.store.getBranchTurns(RUN_SESSION);
    const sourceTurn = branch.at(-1);
    if (sourceTurn === undefined) {
      throw new Error("the run wrote no turn");
    }
    const { sessionId: forkId } = await server.client.session.forkSession({
      sessionId: RUN_SESSION,
      turnId: sourceTurn.id,
    });

    const { breakdown } = await server.client.session.getContextBreakdown({
      sessionId: forkId,
    });

    expectExactSums(breakdown);
    expect(breakdown?.totalTokens).toBe(600);
    expect(categoryOf(breakdown, "contextFiles")).toBeDefined();
  });

  test("a legacy step whose bodies are gone answers null", async () => {
    const legacyId = "breakdown-legacy-session";
    await server.runtime.store.saveSession({
      id: legacyId,
      metadata: {},
      projectId: null,
      title: "legacy",
    });
    const at = Date.now();
    const step = assistantStep("legacy-step", at, [text("Old answer.", at)]);
    // The digests are real, but the files were never written: the old session
    // recorded the request and lost its bodies.
    step.request = {
      approvalPolicy: "unrestricted",
      model: TEST_MODEL.modelId,
      prompt: { bytes: 10, sha256: "a".repeat(64) },
      sections: [],
      tools: { bytes: 10, sha256: "b".repeat(64) },
    };
    const turn = assistantTurn("legacy-turn", at, [step], 120);
    await server.runtime.store.saveTurn(
      {
        content: turn,
        createdAt: new Date(at),
        id: turn.id,
        metadata: {},
        parentId: null,
        sessionId: legacyId,
        type: "assistant",
      },
      { head: true }
    );

    const { breakdown } = await server.client.session.getContextBreakdown({
      sessionId: legacyId,
    });

    expect(breakdown).toBeNull();
  });

  test("a newest step without bodies answers null, not an older prompt", async () => {
    const mixedId = "breakdown-mixed-session";
    await server.runtime.store.saveSession({
      id: mixedId,
      metadata: {},
      projectId: null,
      title: "mixed",
    });
    const sessionDir = server.runtime.paths.getSessionDir(mixedId);
    const at = Date.now();

    // An older step keeps its bodies, so a walk that skips the newest step
    // would describe a prompt that no longer fills the window.
    const recorded = assistantStep("recorded-step", at, [
      text("Recorded.", at),
    ]);
    recorded.request = seededRequest(sessionDir, {
      prompt: "Old prompt.",
      sections: [],
      tools: "[]",
    });
    const older = assistantTurn("recorded-turn", at, [recorded], 100);
    await server.runtime.store.saveTurn(
      {
        content: older,
        createdAt: new Date(at),
        id: older.id,
        metadata: {},
        parentId: null,
        sessionId: mixedId,
        type: "assistant",
      },
      { head: true }
    );

    const newest = assistantStep("newest-step", at + 1000, [
      text("Newest.", at + 1000),
    ]);
    const current = assistantTurn("newest-turn", at + 1000, [newest], 120);
    await server.runtime.store.saveTurn(
      {
        content: current,
        createdAt: new Date(at + 1000),
        id: current.id,
        metadata: {},
        parentId: older.id,
        sessionId: mixedId,
        type: "assistant",
      },
      { head: true }
    );

    const { breakdown } = await server.client.session.getContextBreakdown({
      sessionId: mixedId,
    });

    expect(breakdown).toBeNull();
  });

  test("a compacted history reads the new checkpoint and drops a compressed skill", async () => {
    const compactedId = "breakdown-compacted-session";
    await server.runtime.store.saveSession({
      id: compactedId,
      metadata: {},
      projectId: null,
      title: "compacted",
    });
    const sessionDir = server.runtime.paths.getSessionDir(compactedId);
    const at = Date.now();

    const before = assistantTurn(
      "compressed-turn",
      at,
      [
        assistantStep("compressed-step", at, [
          text("Earlier answer.", at),
          skillCallPart(at),
        ]),
      ],
      500
    );
    await server.runtime.store.saveTurn(
      {
        content: before,
        createdAt: new Date(at),
        id: before.id,
        metadata: {},
        parentId: null,
        sessionId: compactedId,
        type: "assistant",
      },
      { head: true }
    );

    const request = seededRequest(sessionDir, {
      prompt: "Base.\n\n## Available Skills\n\n- **alpha**: Does alpha well.",
      sections: [
        {
          id: "filesystem-skills:skills",
          text: "## Available Skills\n\n- **alpha**: Does alpha well.",
        },
      ],
      tools: JSON.stringify([
        { description: "", inputSchema: null, name: "read-file" },
      ]),
    });

    const record = {
      createdAt: at + 5000,
      id: "compaction-record",
      model: TEST_MODEL.modelId,
      shadowedSteps: 1,
      shadowedTokens: 500,
      shadowedTurns: 1,
      summary: "The earlier work is summarized.",
      tokensAfter: 60,
      tokensBefore: 500,
      trigger: "manual" as const,
      version: 1 as const,
    };
    const compactionTurn = createCompactionTurn(record);
    await server.runtime.store.saveTurn(
      {
        content: compactionTurn,
        createdAt: new Date(at + 5000),
        id: compactionTurn.id,
        metadata: {},
        parentId: before.id,
        sessionId: compactedId,
        type: "compaction",
      },
      { head: false }
    );

    // The kept turn is the newest fact; the checkpoint sits before it.
    const after = assistantTurn("kept-turn", at + 10_000, [
      {
        ...assistantStep("kept-step", at + 10_000, [
          text("After compaction.", at),
        ]),
        request,
      },
    ]);
    await server.runtime.store.saveTurn(
      {
        content: after,
        createdAt: new Date(at + 10_000),
        id: after.id,
        metadata: {},
        parentId: compactionTurn.id,
        sessionId: compactedId,
        type: "assistant",
      },
      { head: true }
    );

    const { breakdown } = await server.client.session.getContextBreakdown({
      sessionId: compactedId,
    });

    expectExactSums(breakdown);
    // The occupancy follows the compaction record, not the compressed steps.
    expect(breakdown?.totalTokens).toBe(60);
    expect(
      itemsOf(breakdown, "messages").find(
        (item) => item.kind === "compactionSummary"
      )
    ).toBeDefined();
    expect(
      itemsOf(breakdown, "skills").find((item) => item.kind === "loadedSkill")
    ).toBeUndefined();
  });
});
