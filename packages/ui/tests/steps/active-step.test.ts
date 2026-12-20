import type {
  AgentAssistantPart,
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentExtensionPart,
  AgentToolSet,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import { registerExtensionPartView } from "../../src/blocks/steps/extension";
import {
  describeActiveStep,
  isVisibleStepPart,
  silentStepTypes,
} from "../../src/blocks/steps/registry";
import type { StepPart } from "../../src/blocks/steps/types";

const textPart = (
  text: string,
  createdAt = 1
): AgentAssistantPart<AgentToolSet> => ({
  type: "text",
  text,
  createdAt,
  state: "done",
});

const toolPart = (
  type: string,
  input: Record<string, unknown> = {},
  extra: Record<string, unknown> = {}
): AgentAssistantPart<AgentToolSet> =>
  ({
    type,
    toolCallId: "call-1",
    rawInput: "",
    state: "input-available",
    input,
    ...extra,
  }) as AgentAssistantPart<AgentToolSet>;

const extensionPart = (
  visibility: AgentExtensionPart["visibility"],
  pluginId = "acme.review",
  kind = "card"
): AgentExtensionPart => ({
  type: "extension",
  id: "ext-1",
  pluginId,
  kind,
  version: 1,
  state: "done",
  visibility,
  data: {},
  createdAt: 1,
});

const assistantStepWith = (
  content: AgentAssistantPart<AgentToolSet>[]
): AgentAssistantStep<AgentToolSet> => ({
  id: "s1",
  type: "assistant",
  request: unrecordedRequestOf("test-model"),
  createdAt: 1,
  status: "done",
  content,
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

const activeLabelOf = (
  part: AgentAssistantPart<AgentToolSet>
): string | undefined =>
  describeActiveStep(streamingTurn([assistantStepWith([part])]));

describe(describeActiveStep, () => {
  test("names a file step by its action and target", () => {
    expect(
      activeLabelOf(
        toolPart("tool-read-file", {
          path: "packages/ui/src/blocks/session.tsx",
        })
      )
    ).toBe("Read session.tsx");
    expect(
      activeLabelOf(
        toolPart("tool-write-file", {
          path: "packages/ui/src/blocks/story.tsx",
        })
      )
    ).toBe("Create story.tsx");
    expect(activeLabelOf(toolPart("tool-web-fetch", {}))).toBe("Fetch");
  });

  test("names reasoning, writing, retry, and compaction while a turn runs", () => {
    expect(
      activeLabelOf({
        type: "reasoning",
        text: "pondering",
        createdAt: 1,
        state: "streaming",
      })
    ).toBe("Thinking");
    expect(activeLabelOf(textPart("drafting the answer"))).toBe("Writing");
    expect(
      activeLabelOf({
        type: "retry",
        index: 1,
        maxRetries: 3,
        reason: "rate limited",
        createdAt: 1,
      })
    ).toBe("Retrying");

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
    expect(describeActiveStep(compacting)).toBe("Compacting");
  });

  test("names a Bot Memory step with the same wording its view uses", () => {
    expect(
      activeLabelOf(toolPart("tool-memory-read", { path: "topics/style.md" }))
    ).toBe("Read memory style.md");
    expect(activeLabelOf(toolPart("tool-memory-list", {}))).toBe("List memory");
    expect(
      activeLabelOf(
        toolPart("tool-search-transcripts", { query: "memory index" })
      )
    ).toBe("Search transcripts: memory index");
  });

  test("names a routed call by the tool it actually ran", () => {
    expect(
      activeLabelOf(
        toolPart("tool-call-tool", {
          name: "linear__list_issues",
          input: {},
        })
      )
    ).toBe("linear · list_issues");
  });

  test("names a runtime host call by its server and tool", () => {
    expect(
      activeLabelOf({
        type: "tool-linear__list_issues",
        toolCallId: "call-host",
        rawInput: "",
        state: "input-available",
        input: {},
      } as unknown as AgentAssistantPart<AgentToolSet>)
    ).toBe("linear · list_issues");

    expect(
      activeLabelOf({
        type: "dynamic-tool",
        toolName: "linear__list_issues",
        toolCallId: "call-dynamic",
        rawInput: "",
        state: "input-available",
        input: {},
      })
    ).toBe("linear · list_issues");
  });

  test("returns nothing when only a silent extension remains", () => {
    expect(
      describeActiveStep(
        streamingTurn([assistantStepWith([extensionPart("silent")])])
      )
    ).toBeUndefined();
  });
});

describe("step visibility", () => {
  const visible: [string, AgentAssistantPart<AgentToolSet>][] = [
    ["a text note", textPart("hello")],
    [
      "reasoning",
      {
        type: "reasoning",
        text: "pondering",
        createdAt: 1,
        state: "streaming",
      },
    ],
    [
      "a retry",
      { type: "retry", index: 1, maxRetries: 3, reason: "wait", createdAt: 1 },
    ],
    ["a tool call", toolPart("tool-bash", {})],
    ["a routed call", toolPart("tool-call-tool", { name: "linear__whoami" })],
    [
      "a dynamic tool",
      {
        type: "dynamic-tool",
        toolName: "linear__whoami",
        toolCallId: "call-dynamic",
        rawInput: "",
        state: "input-available",
        input: {},
      },
    ],
    ["a visible extension", extensionPart("visible")],
  ];

  test.each(visible)("shows %s", (_name, part) => {
    expect(isVisibleStepPart(part)).toBeTruthy();
  });

  const hidden: [string, StepPart][] = [
    ["custom content", { type: "custom", kind: "provider.kind" } as StepPart],
    [
      "a legacy session title",
      { type: "session.title", title: "Title" } as StepPart,
    ],
    ["a silent extension", extensionPart("silent")],
    ["a whitespace-only text part", textPart("  \n  ")],
    [
      "an unknown non-tool part",
      { type: "file", url: "file:///tmp/a.png" } as unknown as StepPart,
    ],
  ];

  test.each(hidden)("hides %s", (_name, part) => {
    expect(isVisibleStepPart(part)).toBeFalsy();
  });

  test("keeps only the views that draw nothing in the silent type set", () => {
    expect([...silentStepTypes].toSorted()).toStrictEqual([
      "custom",
      "session.title",
    ]);
  });

  test("shows a silent extension that has its own view", () => {
    const cleanup = registerExtensionPartView(
      "acme.active-step-test",
      "custom-card",
      () => null
    );
    try {
      expect(
        isVisibleStepPart(
          extensionPart("silent", "acme.active-step-test", "custom-card")
        )
      ).toBeTruthy();
    } finally {
      cleanup();
    }
  });
});
