import type {
  AgentAssistantPart,
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentToolSet,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import {
  buildChainEntries,
  describeActiveStep,
  extractPendingApprovals,
  extractSurfacedSubagents,
  shouldLoadStepsOnExpand,
  splitAssistantSteps,
} from "../src/blocks/assistant-entries";
import type { TurnStepsState } from "../src/lib/session-client";

const textPart = (text: string, createdAt = 1) => ({
  type: "text" as const,
  text,
  createdAt,
  state: "done" as const,
});

const streamingTurn = (
  content: AgentAssistantTurn<AgentToolSet>["content"]
): AgentAssistantTurn<AgentToolSet> => ({
  id: "t1",
  type: "assistant",
  createdAt: 1,
  status: "streaming",
  content,
});

const assistantStepWith = (
  id: string,
  content: AgentAssistantStep<AgentToolSet>["content"],
  createdAt = 1
): AgentAssistantStep<AgentToolSet> => ({
  id,
  type: "assistant",
  request: unrecordedRequestOf("test-model"),
  createdAt,
  status: "done",
  content,
});

const toolPart = (overrides?: Record<string, unknown>) =>
  ({
    type: "tool-bash",
    toolCallId: "call-1",
    rawInput: "",
    state: "input-available",
    input: {},
    ...overrides,
  }) as AgentAssistantPart<AgentToolSet>;

describe(splitAssistantSteps, () => {
  test("keeps earlier text as notes and puts only the last non-empty text in answerPart", () => {
    const split = splitAssistantSteps([
      assistantStepWith("s1", [textPart("first note")]),
      assistantStepWith("s2", [toolPart(), textPart("final answer")]),
    ]);

    expect(split.answerPart).toMatchObject({
      type: "text",
      text: "final answer",
    });
    expect(split.entries.map((entry) => entry.part.type)).toStrictEqual([
      "text",
      "tool-bash",
    ]);
  });

  test("keeps the text as the answer when a tool call follows it", () => {
    const split = splitAssistantSteps([
      assistantStepWith("s1", [textPart("answer"), toolPart()]),
    ]);

    expect(split.answerPart).toMatchObject({ type: "text", text: "answer" });
    expect(split.entries.map((entry) => entry.part.type)).toStrictEqual([
      "tool-bash",
    ]);
  });

  test("ignores whitespace-only text parts when selecting the answer", () => {
    const split = splitAssistantSteps([
      assistantStepWith("s1", [toolPart(), textPart("   \n  ")]),
    ]);

    expect(split.answerPart).toBeUndefined();
    expect(split.entries).toHaveLength(2);
  });
});

describe(extractSurfacedSubagents, () => {
  test("collects started subagents in step order and deduplicates by child sessionId", () => {
    const sub1 = {
      type: "tool-create-subagent",
      toolCallId: "c1",
      rawInput: "",
      state: "output-available",
      input: { subagent_type: "explore", description: "Inspect files" },
      output: {
        code: "ok",
        output: "started",
        metadata: { sessionId: "child-1", status: "running" },
      },
    } as AgentAssistantPart<AgentToolSet>;
    const pendingSub = {
      type: "tool-create-subagent",
      toolCallId: "c2",
      rawInput: "",
      state: "input-available",
      input: { subagent_type: "explore", description: "No id yet" },
    } as AgentAssistantPart<AgentToolSet>;

    const surfaced = extractSurfacedSubagents([
      assistantStepWith("s1", [sub1, pendingSub]),
      assistantStepWith("s2", [sub1]),
    ]);

    expect(surfaced).toHaveLength(1);
    expect(surfaced[0]).toMatchObject({
      subagentSessionId: "child-1",
      title: "Inspect files",
      subagentType: "explore",
    });
  });
});

describe(extractPendingApprovals, () => {
  test("surfaces only non-automatic approval-requested parts", () => {
    const userApproval = toolPart({
      toolCallId: "c-ask",
      state: "approval-requested",
      approval: { id: "ap-1", createdAt: 1 },
    });
    const autoApproval = toolPart({
      toolCallId: "c-auto",
      state: "approval-requested",
      approval: { id: "ap-2", createdAt: 1, isAutomatic: true },
    });

    const pending = extractPendingApprovals([
      assistantStepWith("s1", [userApproval, autoApproval]),
    ]);

    expect(pending).toHaveLength(1);
    expect(pending[0]?.part).toBe(userApproval);
  });
});

describe(describeActiveStep, () => {
  test("describes active tool target or reasoning in the running collapsed header", () => {
    const readTurn: AgentAssistantTurn<AgentToolSet> = {
      id: "t1",
      type: "assistant",
      createdAt: 1,
      status: "streaming",
      content: [
        assistantStepWith("s1", [
          {
            type: "tool-read-file",
            toolCallId: "c1",
            rawInput: "",
            state: "input-available",
            input: { path: "packages/ui/src/blocks/session.tsx" },
          } as AgentAssistantPart<AgentToolSet>,
        ]),
      ],
    };

    const thinkingTurn: AgentAssistantTurn<AgentToolSet> = {
      id: "t2",
      type: "assistant",
      createdAt: 1,
      status: "streaming",
      content: [
        assistantStepWith("s1", [
          {
            type: "reasoning",
            text: "pondering",
            createdAt: 1,
            state: "streaming",
          },
        ]),
      ],
    };

    expect(describeActiveStep(readTurn)).toBe("Read session.tsx");
    expect(describeActiveStep(thinkingTurn)).toBe("Thinking");
  });

  test("describes writing, retry, and compaction while a turn runs", () => {
    const writing = streamingTurn([
      assistantStepWith("s1", [textPart("drafting the answer")]),
    ]);
    const retrying = streamingTurn([
      assistantStepWith("s1", [
        {
          type: "retry",
          index: 1,
          maxRetries: 3,
          reason: "rate limited",
          createdAt: 1,
        },
      ]),
    ]);
    const compacting = streamingTurn([
      {
        id: "c1",
        type: "compaction",
        createdAt: 1,
        status: "streaming",
        request: unrecordedRequestOf("test-model"),
        content: [
          { type: "compaction", id: "p1", state: "streaming", createdAt: 1 },
        ],
      },
    ]);

    expect(describeActiveStep(writing)).toBe("Writing");
    expect(describeActiveStep(retrying)).toBe("Retrying");
    expect(describeActiveStep(compacting)).toBe("Compacting");
  });
});

describe(buildChainEntries, () => {
  test("merges paginated history with newer live steps and excludes answerKey", () => {
    const s0 = assistantStepWith("s0", [textPart("earlier note")]);
    const s1 = assistantStepWith("s1", [toolPart(), textPart("final")]);

    const entries = buildChainEntries([{ stepSeq: 0, step: s0 }], [s1], {
      stepId: "s1",
      partIndex: 1,
    });

    expect(entries.map((entry) => entry.part.type)).toStrictEqual([
      "text",
      "tool-bash",
    ]);
  });
});

describe(shouldLoadStepsOnExpand, () => {
  test("asks for a first page only when an unloaded chain opens", () => {
    const unloaded: TurnStepsState = {
      steps: [],
      loaded: false,
      hasMore: true,
      loading: false,
    };

    expect(shouldLoadStepsOnExpand(true, unloaded)).toBeTruthy();
    expect(shouldLoadStepsOnExpand(false, unloaded)).toBeFalsy();
    expect(
      shouldLoadStepsOnExpand(true, { ...unloaded, loading: true })
    ).toBeFalsy();
    expect(
      shouldLoadStepsOnExpand(true, {
        ...unloaded,
        loaded: true,
        hasMore: false,
      })
    ).toBeFalsy();
    expect(shouldLoadStepsOnExpand(true)).toBeFalsy();
  });
});

describe("the Bot Memory steps", () => {
  test("names a memory read by its file", () => {
    const turn = streamingTurn([
      assistantStepWith("s1", [
        toolPart({
          type: "tool-memory-read",
          input: { path: "topics/style.md" },
        }),
      ]),
    ]);

    expect(describeActiveStep(turn)).toBe("Read memory style.md");
  });

  test("names a transcript search by its words", () => {
    const turn = streamingTurn([
      assistantStepWith("s1", [
        toolPart({
          type: "tool-search-transcripts",
          input: { query: "memory index" },
        }),
      ]),
    ]);

    expect(describeActiveStep(turn)).toBe("Search transcripts: memory index");
  });
});
