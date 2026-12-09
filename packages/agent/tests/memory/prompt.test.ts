import type { ApprovalPolicy } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { createSessionAgent } from "../../src/agent-factory.js";
import { AgentSession } from "../../src/agent-session.js";
import { computeContextBreakdown } from "../../src/context-breakdown/compute.js";
import { renderSections } from "../../src/extensions/manager.js";
import type { ToolCallHookEvent } from "../../src/hooks-manager.js";
import {
  MemoryExtension,
  renderMemoryBlock,
} from "../../src/memory/extension.js";
import type {
  MemoryPort,
  TranscriptRecallPort,
} from "../../src/memory/types.js";
import type { AgentStore } from "../../src/storage/index.js";
import {
  renderSubagentInstructions,
  selectSubagentTools,
} from "../../src/subagent/create.js";
import { SUBAGENT_DEFINITIONS } from "../../src/subagent/definitions.js";
import { evaluateToolApproval } from "../../src/tool-approval.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import { unusedSubagents } from "../helpers/unused-subagents.js";

const memoryPort = (index: string | null): MemoryPort => ({
  list: () =>
    Promise.resolve(
      index === null
        ? []
        : [
            {
              path: "MEMORY.md",
              kind: "index",
              bytes: index.length,
              updatedAt: 0,
            },
          ]
    ),
  read: () =>
    Promise.resolve({
      path: "MEMORY.md",
      content: index ?? "",
      truncated: false,
      totalLines: 1,
      bytes: index?.length ?? 0,
    }),
  snapshotIndex: () => Promise.resolve(index),
  write: () =>
    Promise.resolve({ path: "MEMORY.md", created: false, bytes: 0, lines: 0 }),
  edit: () => Promise.resolve({ replacements: 1, bytes: 0 }),
  remove: () => Promise.resolve({ removed: true }),
});

const recall: TranscriptRecallPort = {
  search: () => Promise.resolve({ hits: [], total: 0 }),
  read: () =>
    Promise.resolve({ title: "", turns: [], total: 0, nextOffset: null }),
};

const makeAgent = async (
  mode: "read" | "write",
  index: string | null = "# Memory\n- use tabs",
  approvalPolicy: ApprovalPolicy = "edit",
  memory: MemoryPort = memoryPort(index)
) => {
  const extension = new MemoryExtension({
    id: "memory",
    mode,
    memory,
    recall,
  });

  return await createSessionAgent({
    sessionId: "session-1",
    store: {} as AgentStore,
    session: new AgentSession({ turns: [] }),
    model: { ref: testModel() },
    resolveModel: testResolveModel,
    projectDirs: ["/tmp"],
    sessionDir: "/tmp/session-1",
    sandbox: testSandbox("/tmp", "/tmp/session-1"),
    subagentFactory: unusedSubagents(),
    approvalPolicy,
    extensions: [extension],
  });
};

describe("the Bot Memory prompt section", () => {
  test("runs after This session at priority 110", async () => {
    const agent = await makeAgent("write");
    const ids = agent.extensions.listSections().map((section) => section.id);

    expect(ids).toContain("memory:index");
    const rendered = renderSections(agent.context.instructionsSections);
    expect(rendered.indexOf("## This session")).toBeLessThan(
      rendered.indexOf("## Bot Memory")
    );
  });

  test("injects the index snapshot and write guidance in a main session", async () => {
    const agent = await makeAgent("write");
    const rendered = renderSections(agent.context.instructionsSections);

    expect(rendered).toContain('<memory_index path="MEMORY.md">');
    expect(rendered).toContain("use tabs");
    expect(rendered).toContain("memory-write");
  });

  test("reads the index once per Run and renders that snapshot every time", async () => {
    let reads = 0;
    const changing: MemoryPort = {
      ...memoryPort(null),
      snapshotIndex: () => {
        reads += 1;
        return Promise.resolve(`# Memory\n- version ${reads}`);
      },
    };
    const agent = await makeAgent("write", null, "edit", changing);

    const first = renderSections(agent.context.instructionsSections);
    // A write during the Run must not change the prompt of that Run.
    const second = renderSections(agent.context.instructionsSections);

    expect(reads).toBe(1);
    expect(first).toContain("- version 1");
    expect(second).toBe(first);
  });

  test("tells a subagent that it reads memory only", async () => {
    const agent = await makeAgent("write");
    const rendered = renderSubagentInstructions(
      agent.context.instructionsSections,
      "child",
      ["memory-read"]
    );

    expect(rendered).toContain("reads memory only");
    expect(rendered).not.toContain("Use memory-write");
  });

  test("renders an empty index as a missing file", () => {
    expect(renderMemoryBlock({ index: null, mode: "write" })).toContain(
      "MEMORY.md does not exist yet."
    );
  });
});

describe("the Bot Memory tools", () => {
  test("a main session gets the write tools", async () => {
    const agent = await makeAgent("write");
    const names = Object.keys(agent.tools);

    expect(names).toStrictEqual(
      expect.arrayContaining([
        "memory-list",
        "memory-read",
        "memory-write",
        "memory-edit",
        "memory-delete",
        "search-transcripts",
        "read-transcript",
      ])
    );
  });

  test("a read-only session gets no write tool", async () => {
    const agent = await makeAgent("read");
    const names = Object.keys(agent.tools);

    expect(names).toStrictEqual(
      expect.arrayContaining(["memory-read", "search-transcripts"])
    );
    expect(names).not.toContain("memory-write");
    expect(names).not.toContain("memory-edit");
    expect(names).not.toContain("memory-delete");
  });

  test("the exploration and planning subagents keep the read tools", async () => {
    const agent = await makeAgent("write");
    const explore = SUBAGENT_DEFINITIONS.find(
      (definition) => definition.name === "explore"
    );
    expect(explore).toBeTruthy();
    const childTools = selectSubagentTools(agent.tools, explore!);

    expect(childTools["memory-read"]).toBeDefined();
    expect(childTools["search-transcripts"]).toBeDefined();
    expect(childTools["memory-write"]).toBeUndefined();
  });

  test("a built-in subagent never inherits a write tool", async () => {
    const agent = await makeAgent("write");
    const childTools = selectSubagentTools(agent.tools, {
      name: "general",
      description: "general",
      instructions: "work",
    });

    expect(childTools["memory-read"]).toBeDefined();
    expect(childTools["memory-write"]).toBeUndefined();
    expect(childTools["memory-edit"]).toBeUndefined();
    expect(childTools["memory-delete"]).toBeUndefined();
  });
});

const request = (toolName: string): ToolCallHookEvent => ({
  sessionId: "session-1",
  turnId: "turn-1",
  stepId: "step-1",
  toolCallId: "call-1",
  toolName,
  input: {},
  messages: [],
});

describe("the Approval Policy and Bot Memory", () => {
  test("a readonly session allows memory writes and refuses workspace writes", async () => {
    const agent = await makeAgent("write", undefined, "readonly");

    await expect(
      evaluateToolApproval(agent.toolApprovalPattern, request("memory-write"))
    ).resolves.toBeUndefined();
    await expect(
      evaluateToolApproval(agent.toolApprovalPattern, request("write-file"))
    ).resolves.toMatchObject({ decision: "deny" });
  });
});

describe("the Context Breakdown with Bot Memory", () => {
  test("reports a sixth memory category", () => {
    const prompt = [
      "base instructions",
      "## This session\n\n- Session directory: /tmp",
      "## Bot Memory\n\n- item",
    ].join("\n\n");
    const breakdown = computeContextBreakdown({
      totalTokens: 1000,
      prompt,
      sections: [
        {
          id: "environment:session",
          text: "## This session\n\n- Session directory: /tmp",
        },
        { id: "memory:index", text: "## Bot Memory\n\n- item" },
      ],
      declaredToolsJson: "[]",
      messages: [],
      hasCompactionSummary: false,
    });

    const keys = breakdown?.categories.map((category) => category.key);

    expect(keys).toContain("memory");
    expect(
      breakdown?.categories.reduce((sum, category) => sum + category.tokens, 0)
    ).toBe(1000);
  });
});
