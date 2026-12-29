import type {
  AgentAssistantTurn,
  AgentToolSet,
  AgentUserTurn,
} from "@workspace/agent-client";
import { unrecordedRequestOf } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ApprovalCard } from "../src/blocks/approval/approval-card";
import { registerExtensionPartView } from "../src/blocks/steps/extension";
import { StepView } from "../src/blocks/steps/registry";
import type { StepPart } from "../src/blocks/steps/types";
import { AssistantMessage } from "../src/blocks/transcript/assistant-message";
import { UserMessage } from "../src/blocks/transcript/user-message";
import { useAgentSession } from "../src/hooks/use-agent-session";
import type { UseAgentSessionResponse } from "../src/hooks/use-agent-session";
import { i18n } from "../src/i18n";
import { createSessionClient } from "../src/lib/session/session-client";
import type { SessionTransport } from "../src/lib/session/session-client";

const flush = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

describe("extension UI registry, fallback, StepSource, signals, and approval outcome (AIFY0-263)", () => {
  afterEach(() => {
    void i18n.changeLanguage("en-US");
  });

  test("renders a registered extension view and falls back cleanly when unregistered", () => {
    const part: StepPart = {
      type: "extension",
      id: "ext-1",
      pluginId: "acme.pr-review",
      kind: "review-card",
      version: 1,
      state: "done",
      visibility: "visible",
      data: { pr: 42 },
      fallback: { title: "PR Review", text: "1 finding in auth.ts" },
      createdAt: 1,
    };

    const unregister = registerExtensionPartView(
      "acme.pr-review",
      "review-card",
      ({ part: viewPart }) => (
        <div data-custom-review>
          {String((viewPart.data as { pr: number }).pr)}
        </div>
      )
    );

    try {
      const customHtml = renderToStaticMarkup(
        <StepView part={part} status="complete" />
      );
      expect(customHtml).toContain("data-custom-review");
      expect(customHtml).toContain("42");
    } finally {
      unregister();
    }

    const fallbackHtml = renderToStaticMarkup(
      <StepView part={part} status="complete" />
    );
    expect(fallbackHtml).not.toContain("data-custom-review");
    expect(fallbackHtml).toContain("PR Review");
    expect(fallbackHtml).toContain("1 finding in auth.ts");

    const silentPart: StepPart = {
      ...part,
      id: "ext-silent",
      visibility: "silent",
    };
    expect(
      renderToStaticMarkup(<StepView part={silentPart} status="complete" />)
    ).toBe("");
  });

  test("does not draw a Step Chain header for plain-text replies with a silent extension step", () => {
    const turn: AgentAssistantTurn<AgentToolSet> = {
      id: "a1",
      type: "assistant",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "s1",
          type: "assistant",
          createdAt: 1,
          status: "done",
          request: unrecordedRequestOf("m"),
          content: [
            { type: "text", text: "Hello there.", state: "done", createdAt: 1 },
          ],
        },
        {
          id: "s-title",
          type: "extension",
          pluginId: "builtin.title",
          kind: "session-title",
          createdAt: 2,
          status: "done",
          content: [
            {
              type: "extension",
              id: "p-title",
              pluginId: "builtin.title",
              kind: "session-title",
              version: 1,
              state: "done",
              visibility: "silent",
              data: { title: "Greeting" },
              createdAt: 2,
            },
          ],
        },
      ],
    };

    const html = renderToStaticMarkup(<AssistantMessage turn={turn} />);
    expect(html).toContain("Hello there.");
    expect(html).not.toContain("Worked for");
    expect(html).not.toContain('aria-expanded="');

    const visibleTurn: AgentAssistantTurn<AgentToolSet> = {
      ...turn,
      id: "a2",
      content: [
        turn.content[0]!,
        {
          id: "s-vis",
          type: "extension",
          pluginId: "acme.pr-review",
          kind: "review-card",
          createdAt: 2,
          status: "done",
          content: [
            {
              type: "extension",
              id: "p-vis",
              pluginId: "acme.pr-review",
              kind: "review-card",
              version: 1,
              state: "done",
              visibility: "visible",
              data: {},
              fallback: { title: "Review", text: "Clean" },
              createdAt: 2,
            },
          ],
        },
      ],
    };
    const visibleHtml = renderToStaticMarkup(
      <AssistantMessage turn={visibleTurn} />
    );
    expect(visibleHtml).toContain("Worked for");
    expect(visibleHtml).toContain('aria-expanded="');
  });

  test("renders system ExtensionStepSource as a SystemNotice marker", () => {
    const systemTurn: AgentUserTurn = {
      id: "u-sys",
      type: "user",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "us-sys",
          type: "user",
          createdAt: 1,
          status: "done",
          source: {
            origin: "system",
            pluginId: "acme.github",
            kind: "pr-opened",
            label: "GitHub PR #42",
          },
          content: [
            {
              type: "text",
              text: "PR #42 opened",
              state: "done",
              createdAt: 1,
            },
          ],
        },
      ],
    };

    const systemHtml = renderToStaticMarkup(<UserMessage turn={systemTurn} />);
    expect(systemHtml).toContain('role="note"');
    expect(systemHtml).toContain("GitHub PR #42");
  });

  test("renders user ExtensionStepSource as a user bubble with visible extension parts", () => {
    const humanTurn: AgentUserTurn = {
      id: "u-human",
      type: "user",
      createdAt: 2,
      status: "done",
      content: [
        {
          id: "us-human",
          type: "user",
          createdAt: 2,
          status: "done",
          source: {
            origin: "user",
            pluginId: "acme.feishu",
            kind: "dm",
            label: "Feishu",
          },
          content: [
            { type: "text", text: "Please check", state: "done", createdAt: 2 },
            {
              type: "extension",
              id: "up-1",
              pluginId: "acme.feishu",
              kind: "quoted-card",
              version: 1,
              state: "done",
              visibility: "visible",
              data: { msgId: "om_1" },
              fallback: { title: "Quoted Message", text: "From Feishu group" },
              createdAt: 2,
            },
          ],
        },
      ],
    };

    const humanHtml = renderToStaticMarkup(<UserMessage turn={humanTurn} />);
    expect(humanHtml).not.toContain('role="note"');
    expect(humanHtml).toContain("Please check");
    expect(humanHtml).toContain("Quoted Message");
    expect(humanHtml).toContain("From Feishu group");
  });

  test("dispatches transient extension signals via SessionClient without mutating turns", async () => {
    let controller!: ReadableStreamDefaultController<unknown>;
    const stream = new ReadableStream({
      start(ctrl) {
        controller = ctrl;
      },
    });

    const transport: SessionTransport = {
      loadTranscript: () =>
        Promise.resolve({
          items: [],
          subagentStatuses: {},
          hasMore: false,
        }),
      loadTurnSteps: () => Promise.resolve({ steps: [], hasMore: false }),
      openEvents: () => Promise.resolve(stream as ReadableStream<never>),
    };

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport,
    });
    const received: unknown[] = [];
    const off = client.onExtensionSignal("acme.sync", "progress", (payload) => {
      received.push(payload);
    });

    client.start();
    await flush();

    controller.enqueue({ type: "ready", epoch: "e1", seq: 0 });
    controller.enqueue({
      type: "extension",
      seq: 1,
      pluginId: "acme.sync",
      kind: "progress",
      payload: { done: 2, total: 5 },
    });
    controller.enqueue({
      type: "extension",
      seq: 2,
      pluginId: "other.plugin",
      kind: "progress",
      payload: { ignored: true },
    });

    await vi.waitFor(() => {
      expect(received).toHaveLength(1);
    });
    expect(received).toStrictEqual([{ done: 2, total: 5 }]);
    expect(client.getTurns()).toStrictEqual([]);

    off();
    client.destroy();
    controller.close();
  });

  test("displays the granted allowRuleScope beside Approved when outcome is present", async () => {
    const html = renderToStaticMarkup(
      <ApprovalCard
        approved
        onRespond={vi.fn<() => void>()}
        outcome={{ allowRuleScope: "session" }}
        toolName="bash"
      />
    );
    expect(html).toContain("Approved");
    expect(html).toContain("This session");

    await i18n.changeLanguage("zh-CN");
    const zhHtml = renderToStaticMarkup(
      <ApprovalCard
        approved
        onRespond={vi.fn<() => void>()}
        outcome={{ allowRuleScope: "project" }}
        toolName="bash"
      />
    );
    expect(zhHtml).toContain("已批准");
    expect(zhHtml).toContain("当前项目");
  });

  test("forwards allowRuleScope into approval.outcome on applyToolApprovalAnswer", async () => {
    let controller!: ReadableStreamDefaultController<unknown>;
    const stream = new ReadableStream({
      start(ctrl) {
        controller = ctrl;
      },
    });
    const transport: SessionTransport = {
      loadTranscript: () =>
        Promise.resolve({
          items: [],
          subagentStatuses: {},
          hasMore: false,
        }),
      loadTurnSteps: () => Promise.resolve({ steps: [], hasMore: false }),
      openEvents: () => Promise.resolve(stream as ReadableStream<never>),
    };

    const client = createSessionClient({
      id: "session-approval",
      hydrate: false,
      throttleMs: 0,
      transport,
    });
    client.start();
    await flush();

    controller.enqueue({ type: "ready", epoch: "e1", seq: 0 });
    controller.enqueue({ type: "run.start", streamId: "r1", seq: 1 });
    controller.enqueue({
      type: "run.event",
      streamId: "r1",
      seq: 2,
      event: {
        type: "turn.start",
        turnId: "t-ap",
        turnType: "assistant",
        createdAt: 1,
      },
    });
    controller.enqueue({
      type: "run.event",
      streamId: "r1",
      seq: 3,
      event: {
        type: "step.start",
        turnId: "t-ap",
        stepId: "s-ap",
        stepType: "assistant",
        request: unrecordedRequestOf("m"),
        createdAt: 2,
      },
    });
    controller.enqueue({
      type: "run.event",
      streamId: "r1",
      seq: 4,
      event: {
        type: "tool.input-start",
        turnId: "t-ap",
        stepId: "s-ap",
        id: "tc-ap",
        toolName: "guard__destroy",
        dynamic: true,
        pluginId: "mcp:guard",
        createdAt: 3,
      },
    });
    controller.enqueue({
      type: "run.event",
      streamId: "r1",
      seq: 5,
      event: {
        type: "tool.approval-request",
        turnId: "t-ap",
        stepId: "s-ap",
        id: "tc-ap",
        approvalId: "ap-ui-1",
        createdAt: 4,
      },
    });

    await vi.waitFor(() => {
      const [turn] = client.getTurns();
      expect(turn?.content[0]?.content[0]).toMatchObject({
        state: "approval-requested",
      });
    });

    client.applyToolApprovalAnswer({
      approvalId: "ap-ui-1",
      approved: true,
      allowRuleScope: "session",
    });

    const updatedPart = client.getTurns()[0]?.content[0]?.content[0];
    expect(updatedPart).toMatchObject({
      state: "approval-responded",
      approval: {
        approved: true,
        outcome: { allowRuleScope: "session" },
      },
    });

    client.destroy();
    controller.close();
  });

  test("exposes onExtensionSignal and allowRuleScope-typed applyToolApprovalAnswer on useAgentSession", () => {
    const transport: SessionTransport = {
      loadTranscript: () =>
        Promise.resolve({
          items: [],
          subagentStatuses: {},
          hasMore: false,
        }),
      loadTurnSteps: () => Promise.resolve({ steps: [], hasMore: false }),
      openEvents: () => Promise.resolve(new ReadableStream<never>()),
    };

    let response: UseAgentSessionResponse | undefined;
    function Harness() {
      const session = useAgentSession({
        id: "s-hook",
        hydrate: false,
        transport,
      });
      response = session;
      return <span>{session.status}</span>;
    }

    const html = renderToStaticMarkup(<Harness />);
    expect(html).toContain("ready");
    expect(response?.onExtensionSignal).toBeTypeOf("function");

    const unsubscribe = response?.onExtensionSignal(
      "acme.sync",
      "progress",
      vi.fn()
    );
    expect(unsubscribe).toBeTypeOf("function");
    unsubscribe?.();

    expect(() =>
      response?.applyToolApprovalAnswer({
        approvalId: "ap-hook",
        approved: true,
        allowRuleScope: "session",
      })
    ).not.toThrow();
  });
});
