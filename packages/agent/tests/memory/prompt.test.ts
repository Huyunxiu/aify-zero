import { createHash } from "node:crypto";

import type { ApprovalPolicy, MemoryScope } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { createSessionAgent } from "../../src/agent-factory.js";
import { AgentSession } from "../../src/agent-session.js";
import { evaluateToolApproval } from "../../src/approval/index.js";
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
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";
import { unusedSubagents } from "../helpers/unused-subagents.js";

const memoryPort = (
  snapshotText: string | null,
  scopes: readonly MemoryScope[] = ["operator", "bot"]
): MemoryPort => {
  const availableScope = (
    target: MemoryScope | undefined = "bot"
  ): MemoryScope => {
    if (!scopes.includes(target)) {
      throw new Error(`Memory scope "${target}" is unavailable.`);
    }
    return target;
  };

  return {
    scopes,
    list: () =>
      Promise.resolve(
        snapshotText === null
          ? []
          : [
              {
                scope: "bot",
                scopeId: "test-bot",
                path: "MEMORY.md",
                kind: "index",
                bytes: snapshotText.length,
                updatedAt: 0,
              },
            ]
      ),
    read: ({ scope }) =>
      Promise.resolve({
        scope: availableScope(scope),
        path: "MEMORY.md",
        content: snapshotText ?? "",
        truncated: false,
        totalLines: 1,
        bytes: snapshotText?.length ?? 0,
      }),
    snapshot: () => Promise.resolve(snapshotText),
    write: ({ scope, path }) =>
      Promise.resolve({
        scope: availableScope(scope),
        path,
        created: false,
        bytes: 0,
        lines: 0,
      }),
    edit: ({ scope }) =>
      Promise.resolve({
        scope: availableScope(scope),
        replacements: 1,
        bytes: 0,
      }),
    remove: ({ scope }) =>
      Promise.resolve({ scope: availableScope(scope), removed: true }),
  };
};

const recall: TranscriptRecallPort = {
  search: () => Promise.resolve({ hits: [], total: 0 }),
  read: () =>
    Promise.resolve({ title: "", turns: [], total: 0, nextOffset: null }),
};

const makeAgent = async (
  mode: "read" | "write",
  snapshotText:
    | string
    | null = '<memory_index scope="bot" path="MEMORY.md">\n# Memory\n- use tabs\n</memory_index>',
  approvalPolicy: ApprovalPolicy = "edit",
  memory: MemoryPort = memoryPort(snapshotText),
  onPreCompact?: (sessionId: string) => Promise<void> | void,
  sessionId = "session-1"
) => {
  const extension = new MemoryExtension({
    id: "memory",
    mode,
    memory,
    recall,
    ...(onPreCompact === undefined ? {} : { onPreCompact }),
  });

  return await createSessionAgent({
    sessionId,
    store: {} as AgentStore,
    session: new AgentSession({ turns: [] }),
    model: { ref: testModel() },
    resolveModel: testResolveModel,
    projectDirs: ["/tmp"],
    sessionDir: `/tmp/${sessionId}`,
    sandbox: testSandbox("/tmp", `/tmp/${sessionId}`),
    subagentFactory: unusedSubagents(),
    approvalPolicy,
    extensions: [extension],
  });
};

describe("the Memory prompt section", () => {
  test("runs after This session at priority 110", async () => {
    const agent = await makeAgent("write");
    const ids = agent.extensions.listSections().map((section) => section.id);

    expect(ids).toContain("memory:index");
    const rendered = renderSections(agent.context.instructionsSections);
    expect(rendered.indexOf("## This session")).toBeLessThan(
      rendered.indexOf("## Memory")
    );
  });

  test("injects the snapshot and scope precedence in a main session", async () => {
    const agent = await makeAgent(
      "write",
      '<memory_index scope="project" path="MEMORY.md">\n- use tabs\n</memory_index>',
      "edit",
      memoryPort(
        '<memory_index scope="project" path="MEMORY.md">\n- use tabs\n</memory_index>',
        ["operator", "bot", "project"]
      )
    );
    const rendered = renderSections(agent.context.instructionsSections);

    expect([
      rendered.includes("operator, bot, project"),
      rendered.includes("PINNED.md > project > bot > operator"),
      rendered.includes("use tabs"),
      rendered.includes("memory-write"),
    ]).toStrictEqual([true, true, true, true]);
  });

  test("reads the snapshot once at init and keeps it identical across renders", async () => {
    let reads = 0;
    const changing: MemoryPort = {
      ...memoryPort(null),
      snapshot: () => {
        reads += 1;
        return Promise.resolve(`# Memory\n- version ${reads}`);
      },
    };
    const agent = await makeAgent("write", null, "edit", changing);

    const first = renderSections(agent.context.instructionsSections);
    const second = renderSections(agent.context.instructionsSections);

    expect(reads).toBe(1);
    expect(first).toContain("- version 1");
    expect(second).toBe(first);
  });

  test("passes the rendered upstream prompt digest to the snapshot reader", async () => {
    let received: { instructionsDigest?: string } | undefined;
    const tracking: MemoryPort = {
      ...memoryPort(null),
      snapshot: (input) => {
        received = input;
        return Promise.resolve(null);
      },
    };
    const agent = await makeAgent("write", null, "edit", tracking);
    const upstream = renderSections(
      agent.extensions
        .listSections()
        .filter(
          (section) =>
            section.id !== "memory:index" &&
            section.excludeFromPrefixDigest !== true
        )
    );

    expect(received?.instructionsDigest).toBe(
      createHash("sha256").update(upstream).digest("hex")
    );
  });

  test("keeps the upstream digest equal across session directories", async () => {
    const digests: string[] = [];
    const tracking: MemoryPort = {
      ...memoryPort(null),
      snapshot: (input) => {
        digests.push(input.instructionsDigest);
        return Promise.resolve(null);
      },
    };
    const first = await makeAgent(
      "write",
      null,
      "edit",
      tracking,
      undefined,
      "session-1"
    );
    const second = await makeAgent(
      "write",
      null,
      "edit",
      tracking,
      undefined,
      "session-2"
    );

    expect(renderSections(first.context.instructionsSections)).toContain(
      "/tmp/session-1"
    );
    expect(renderSections(second.context.instructionsSections)).toContain(
      "/tmp/session-2"
    );
    expect(digests).toHaveLength(2);
    expect(digests[0]).toBe(digests[1]);
  });

  test("tells a subagent that it reads memory only", async () => {
    const agent = await makeAgent("write");
    const rendered = renderSubagentInstructions(
      agent.context.instructionsSections,
      "child",
      ["memory-read"]
    );

    expect(rendered).toContain("reads memory only");
    expect(rendered).not.toContain("memory-write or memory-edit");
  });

  test("renders an empty snapshot as absent and shows dream read-only note for dream caller", () => {
    const mainEmpty = renderMemoryBlock({
      snapshot: null,
      scopes: ["operator", "bot"],
      mode: "write",
    });
    const dreamBlock = renderMemoryBlock({
      snapshot: null,
      scopes: ["operator", "bot"],
      mode: "write",
      caller: "dream",
    });

    expect(mainEmpty).toContain("No Memory Index or Pinned Memory exists yet");
    expect(dreamBlock).toContain("PINNED.md is read-only during Dreaming");
  });

  test("triggers onPreCompact asynchronously without blocking pre_compact", async () => {
    const triggered: string[] = [];
    const agent = await makeAgent(
      "write",
      null,
      "edit",
      memoryPort(null),
      (sessionId) => {
        triggered.push(sessionId);
      }
    );

    await agent.hooks.emit(
      "pre_compact",
      {
        sessionId: "session-1",
        trigger: "pressure",
      },
      {}
    );

    expect(triggered).toStrictEqual(["session-1"]);
  });
});

describe("the Memory tools", () => {
  test("a main session gets the write tools and rejects unavailable project scope", async () => {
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

    const writeTool = agent.tools["memory-write"] as unknown as {
      execute: (input: {
        scope?: MemoryScope;
        path: string;
        content: string;
      }) => Promise<{ code: string; output: string }>;
    };
    const result = await writeTool.execute({
      scope: "project",
      path: "note.md",
      content: "x",
    });
    expect(result.code).toBe("error");
    expect(result.output).toContain("unavailable");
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

describe("the Approval Policy and Memory", () => {
  test("a readonly session allows memory writes and refuses workspace writes", async () => {
    const agent = await makeAgent("write", null, "readonly");

    await expect(
      evaluateToolApproval(agent.toolApprovalPattern, request("memory-write"))
    ).resolves.toBeUndefined();
    await expect(
      evaluateToolApproval(agent.toolApprovalPattern, request("write-file"))
    ).resolves.toMatchObject({ decision: "deny" });
  });
});

describe("the Context Breakdown with Memory", () => {
  test("reports a sixth memory category broken down by scope when snapshot breakdown exists", () => {
    const prompt = [
      "base instructions",
      "## This session\n\n- Session directory: /tmp",
      "## Memory\n\n- item",
    ].join("\n\n");
    const breakdown = computeContextBreakdown({
      totalTokens: 1000,
      prompt,
      sections: [
        {
          id: "environment:session",
          text: "## This session\n\n- Session directory: /tmp",
        },
        { id: "memory:index", text: "## Memory\n\n- item" },
      ],
      declaredToolsJson: "[]",
      messages: [],
      hasCompactionSummary: false,
      memoryBreakdown: {
        operatorTokens: 100,
        botTokens: 200,
        projectTokens: 300,
      },
    });

    const memoryCategory = breakdown?.categories.find(
      (category) => category.key === "memory"
    );
    expect(memoryCategory?.items.map((item) => item.name)).toStrictEqual([
      "project",
      "bot",
      "operator",
    ]);
    expect(
      breakdown?.categories.reduce((sum, category) => sum + category.tokens, 0)
    ).toBe(1000);
  });
});
