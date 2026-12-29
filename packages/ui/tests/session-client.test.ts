import {
  applyStepSummaryDelta,
  emptyTurnSummary,
  RUN_PROGRESS_PLUGIN_ID,
  RUN_PROGRESS_SIGNAL_KIND,
  SUBAGENT_NOTICE_STEP_SOURCE,
  summarizeSteps,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import type {
  AgentAssistantStep,
  AgentAssistantTurn,
  AgentStaticToolPart,
  AgentStreamEvent,
  AgentToolSet,
  AgentTurn,
  AgentUserTurn,
  InboxItem,
  SessionStatus,
  SessionStreamEvent,
  TranscriptPage,
  TranscriptTurnItem,
  TurnStepPage,
} from "@workspace/agent-client";
import { describe, expect, test, vi } from "vitest";

import { createSessionClient } from "../src/lib/session/session-client";
import type {
  InboxTransport,
  SendSessionInput,
  SessionTransport,
  SessionWriteTransport,
} from "../src/lib/session/session-client";

const TEST_MODEL = { providerId: "test", modelId: "test-model" };

const userTurn = (id: string, text: string): AgentUserTurn => ({
  id,
  type: "user",
  createdAt: 1,
  status: "done",
  content: [
    {
      id: `${id}-step`,
      type: "user",
      createdAt: 1,
      status: "done",
      content: [{ type: "text", text, createdAt: 1 }],
    },
  ],
});

const inboxItem = (
  id: string,
  seq: number,
  content: AgentUserTurn,
  deliverAt: "step-boundary" | "run-boundary" = "run-boundary"
): InboxItem => ({
  seq,
  id,
  sessionId: "session-1",
  kind: "user-message",
  dedupeKey: `request-${id}`,
  deliverAt,
  content,
  payload: { model: TEST_MODEL },
  createdAt: 1,
});

const heldTurns = (
  approvalIds: readonly string[] = ["ap-1"]
): AgentTurn<AgentToolSet>[] =>
  [
    {
      id: "turn-1",
      type: "assistant",
      createdAt: 1,
      status: "wait_review",
      content: [
        {
          id: "step-1",
          type: "assistant",
          model: "test-model",
          createdAt: 1,
          status: "done",
          content: approvalIds.map((approvalId, index) => ({
            type: "tool-bash",
            toolCallId: `call-${index + 1}`,
            rawInput: "",
            state: "approval-requested",
            input: {},
            approval: { id: approvalId, createdAt: 1 },
          })),
        },
      ],
    },
  ] as unknown as AgentTurn<AgentToolSet>[];

const heldPart = (
  turns: AgentTurn<AgentToolSet>[],
  index = 0
): AgentStaticToolPart<AgentToolSet> => {
  const turn = turns[0] as AgentAssistantTurn<AgentToolSet>;
  return turn.content[0]!.content[index] as AgentStaticToolPart<AgentToolSet>;
};

const sessionEvents = () => {
  let controller!: ReadableStreamDefaultController<
    SessionStreamEvent<AgentToolSet>
  >;

  const stream = new ReadableStream<SessionStreamEvent<AgentToolSet>>({
    start(controllerArg) {
      controller = controllerArg;
    },
  });

  return {
    close: () => controller.close(),
    runEnd: (streamId: string, seq: number) =>
      controller.enqueue({ seq, streamId, type: "run.end" }),
    runEvent: (
      streamId: string,
      seq: number,
      event: AgentStreamEvent<AgentToolSet>
    ) => controller.enqueue({ event, seq, streamId, type: "run.event" }),
    runStart: (streamId: string, seq: number, turnIds?: readonly string[]) =>
      controller.enqueue({
        seq,
        streamId,
        type: "run.start",
        ...(turnIds === undefined ? {} : { turnIds }),
      }),
    send: (event: SessionStreamEvent<AgentToolSet>) =>
      controller.enqueue(event),
    stream,
  };
};

const createInbox = (seed: InboxItem[] = []) => {
  let items = [...seed];

  const inbox: InboxTransport = {
    list: vi.fn<InboxTransport["list"]>(() => Promise.resolve([...items])),
    enqueue: vi.fn<InboxTransport["enqueue"]>((input) => {
      const item = inboxItem(
        input.dedupeKey,
        items.length,
        input.turn,
        input.mode === "steering" ? "step-boundary" : "run-boundary"
      );
      items = [...items, item];
      return Promise.resolve({ item });
    }),
    cancel: vi.fn<InboxTransport["cancel"]>((input) => {
      items = items.filter((item) => item.id !== input.itemId);
      return Promise.resolve({ removed: 1 });
    }),
    clear: vi.fn<InboxTransport["clear"]>(() => {
      items = [];
      return Promise.resolve({ removed: 1 });
    }),
  };

  return {
    inbox,
    getItems: () => items,
  };
};

const flush = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

const noEvents = (): ReturnType<SessionTransport["openEvents"]> =>
  Promise.resolve(undefined as never);

const transcriptPageOf = (
  turns: readonly AgentTurn<AgentToolSet>[],
  options?: {
    subagentStatuses?: Record<string, SessionStatus>;
    hasMore?: boolean;
    nextBeforeTurnId?: string;
  }
): TranscriptPage => ({
  items: turns.map(
    (turn): TranscriptTurnItem => ({
      id: turn.id,
      type: turn.type,
      parentId: null,
      status: turn.status,
      createdAt: turn.createdAt,
      ...(turn.completedAt === undefined
        ? {}
        : { completedAt: turn.completedAt }),
      metadata: {},
      detail: {},
      summary:
        turn.type === "assistant"
          ? summarizeSteps(turn.content)
          : emptyTurnSummary(),
      surfacedSteps: turn.content.map((step, stepSeq) => ({ stepSeq, step })),
    })
  ),
  subagentStatuses: options?.subagentStatuses ?? {},
  hasMore: options?.hasMore ?? false,
  ...(options?.nextBeforeTurnId === undefined
    ? {}
    : { nextBeforeTurnId: options.nextBeforeTurnId }),
});

const stepOf = (
  id: string,
  createdAt: number
): AgentAssistantStep<AgentToolSet> => ({
  id,
  type: "assistant",
  request: unrecordedRequestOf("test-model"),
  createdAt,
  status: "done",
  content: [{ type: "text", text: id, createdAt, state: "done" }],
});

const createTestTransport = (input: {
  loadTurns?: () => Promise<AgentTurn<AgentToolSet>[]>;
  loadTranscript?: SessionTransport["loadTranscript"];
  loadTurnSteps?: SessionTransport["loadTurnSteps"];
  getSessionStatus?: SessionTransport["getSessionStatus"];
  openEvents?: SessionTransport["openEvents"];
  write?: Partial<SessionWriteTransport> & { inbox?: InboxTransport };
  readOnly?: boolean;
}): SessionTransport => {
  const defaultEvents = sessionEvents();
  const loadTranscript: SessionTransport["loadTranscript"] =
    input.loadTranscript ??
    (async () =>
      transcriptPageOf(input.loadTurns ? await input.loadTurns() : []));

  return {
    loadTranscript,
    loadTurnSteps:
      input.loadTurnSteps ??
      (() => Promise.resolve({ steps: [], hasMore: false })),
    ...(input.getSessionStatus === undefined
      ? {}
      : { getSessionStatus: input.getSessionStatus }),
    openEvents:
      input.openEvents ?? (() => Promise.resolve(defaultEvents.stream)),
    ...(input.readOnly
      ? {}
      : {
          write: {
            send: input.write?.send ?? (() => Promise.resolve()),
            resume: input.write?.resume ?? (() => Promise.resolve()),
            continueInterrupted:
              input.write?.continueInterrupted ?? (() => Promise.resolve()),
            stop: input.write?.stop ?? (() => Promise.resolve()),
            inbox: input.write?.inbox ?? createInbox().inbox,
          },
        }),
  };
};

describe("createSessionClient lifecycle and hydration", () => {
  test("construction performs zero I/O until start() is called", () => {
    const loadTranscript = vi.fn<SessionTransport["loadTranscript"]>(() =>
      Promise.resolve(transcriptPageOf([]))
    );
    const openEvents = vi.fn<SessionTransport["openEvents"]>(noEvents);
    const inbox = createInbox();

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTranscript,
        openEvents,
        write: { inbox: inbox.inbox },
      }),
    });

    expect(client.isHydrated()).toBeFalsy();
    expect(loadTranscript).not.toHaveBeenCalled();
    expect(openEvents).not.toHaveBeenCalled();
    expect(inbox.inbox.list).not.toHaveBeenCalled();
  });

  test("hydrates initial turns before opening events or listing inbox", async () => {
    const events = sessionEvents();
    const order: string[] = [];
    const seededTurn = userTurn("u0", "Seeded");
    const inbox = createInbox();
    const inboxTransport: InboxTransport = {
      ...inbox.inbox,
      list: vi.fn<InboxTransport["list"]>(() => {
        order.push("inbox.list");
        return Promise.resolve(inbox.getItems());
      }),
    };

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTranscript: async () => {
          order.push("loadTranscript:start");
          await flush();
          order.push("loadTranscript:end");
          return transcriptPageOf([seededTurn]);
        },
        openEvents: () => {
          order.push("openEvents");
          return Promise.resolve(events.stream);
        },
        write: { inbox: inboxTransport },
      }),
    });

    client.start();
    expect(client.isHydrated()).toBeFalsy();
    expect(order).toStrictEqual(["loadTranscript:start"]);

    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());
    expect(client.getTurns()).toStrictEqual([seededTurn]);
    await vi.waitFor(() => expect(order).toHaveLength(4));
    expect(order).toStrictEqual([
      "loadTranscript:start",
      "loadTranscript:end",
      "openEvents",
      "inbox.list",
    ]);
    expect(inboxTransport.list).toHaveBeenCalledOnce();

    client.destroy();
    events.close();
  });

  test("draft session skips loadTranscript and is hydrated immediately", async () => {
    const events = sessionEvents();
    const loadTranscript = vi.fn<SessionTransport["loadTranscript"]>(() =>
      Promise.resolve(transcriptPageOf([]))
    );
    const openEvents = vi.fn<SessionTransport["openEvents"]>(() =>
      Promise.resolve(events.stream)
    );

    const client = createSessionClient({
      id: "session-draft",
      hydrate: false,
      transport: createTestTransport({ loadTranscript, openEvents }),
    });

    expect(client.isHydrated()).toBeTruthy();
    client.start();

    await vi.waitFor(() => expect(openEvents).toHaveBeenCalledOnce());
    expect(loadTranscript).not.toHaveBeenCalled();

    client.destroy();
    events.close();
  });

  test("hydration failure sets error state, marks hydrated, and skips openEvents", async () => {
    const openEvents = vi.fn<SessionTransport["openEvents"]>(noEvents);

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTurns: () => Promise.reject(new Error("turns unavailable")),
        openEvents,
      }),
    });

    client.start();

    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());
    expect(client.getStatus()).toBe("error");
    expect(client.hasRunEnded()).toBeFalsy();
    expect(client.getError()?.message).toBe("turns unavailable");
    expect(openEvents).not.toHaveBeenCalled();
  });

  test("exhausting stream reconnects leaves an error that is not a settled Run", async () => {
    vi.useFakeTimers();

    try {
      const first = sessionEvents();
      let attempts = 0;
      const openEvents = vi.fn<SessionTransport["openEvents"]>(() => {
        attempts += 1;
        return attempts === 1
          ? Promise.resolve(first.stream)
          : Promise.reject(new Error("link lost"));
      });
      const client = createSessionClient({
        id: "session-1",
        hydrate: false,
        transport: createTestTransport({ openEvents }),
      });

      client.start();
      await vi.advanceTimersByTimeAsync(0);
      first.send({ type: "ready", epoch: "epoch-1", seq: 0 });
      first.send({ seq: 1, streamId: "run-1", type: "run.start" });
      await vi.advanceTimersByTimeAsync(0);
      expect(client.getStatus()).toBe("streaming");

      first.close();
      await vi.advanceTimersByTimeAsync(1000);
      await vi.advanceTimersByTimeAsync(2000);
      await vi.advanceTimersByTimeAsync(4000);

      expect(openEvents).toHaveBeenCalledTimes(4);
      expect(client.getStatus()).toBe("error");
      expect(client.hasRunEnded()).toBeFalsy();
      client.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  test("destroy() during pending loadTranscript ignores stale result and skips openEvents", async () => {
    let resolveLoad!: (page: TranscriptPage) => void;
    const openEvents = vi.fn<SessionTransport["openEvents"]>(noEvents);

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTranscript: () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          }),
        openEvents,
      }),
    });

    client.start();
    client.destroy();

    resolveLoad(transcriptPageOf([userTurn("u0", "Stale")]));
    await flush();

    expect(client.isHydrated()).toBeFalsy();
    expect(client.getTurns()).toStrictEqual([]);
    expect(openEvents).not.toHaveBeenCalled();
  });

  test("read-only transport never lists inbox and rejects submit", async () => {
    const events = sessionEvents();
    const openEvents = vi.fn<SessionTransport["openEvents"]>(() =>
      Promise.resolve(events.stream)
    );

    const client = createSessionClient({
      id: "subagent-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents,
        readOnly: true,
      }),
    });

    client.start();
    await vi.waitFor(() => expect(openEvents).toHaveBeenCalledOnce());

    await expect(
      client.submit({
        turn: userTurn("u1", "Blocked"),
        payload: { model: TEST_MODEL },
      })
    ).rejects.toThrow("This session is read-only.");

    client.destroy();
    events.close();
  });
});

describe("createSessionClient queue", () => {
  test("a new session sends directly and waits for run.start", async () => {
    const events = sessionEvents();
    const calls: SendSessionInput[] = [];
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          send: (input) => {
            calls.push(input);
            return Promise.resolve();
          },
        },
      }),
    });
    client.start();
    await flush();

    await client.submit({
      turn: userTurn("u1", "Hello"),
      payload: { model: TEST_MODEL },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.turns).toHaveLength(1);
    expect(calls[0]?.payload.model).toStrictEqual(TEST_MODEL);
    expect(client.getStatus()).toBe("submitted");

    events.runStart("run-1", 1, ["u1"]);
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    events.runEnd("run-1", 2);
    await vi.waitFor(() => expect(client.getStatus()).toBe("ready"));

    client.destroy();
    events.close();
  });

  test("a queued message leaves the queue when the server starts its run", async () => {
    const events = sessionEvents();
    const inbox = createInbox();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: { inbox: inbox.inbox },
      }),
    });
    client.start();

    await client.submit({
      turn: userTurn("u1", "Start"),
      payload: { model: TEST_MODEL },
    });
    await flush();

    events.runStart("run-1", 1, ["u1"]);
    events.runEvent("run-1", 2, {
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });

    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    await client.submit({
      turn: userTurn("u2", "Steer"),
      mode: "steering",
      payload: { model: TEST_MODEL },
    });

    expect(inbox.inbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "steering", model: TEST_MODEL })
    );
    expect(client.getInbox()).toHaveLength(1);

    events.runEnd("run-1", 3);
    await vi.waitFor(() => expect(client.getStatus()).toBe("ready"));

    events.runStart("run-2", 4, ["u2"]);
    events.runEvent("run-2", 5, {
      type: "turn.start",
      turnId: "turn-2",
      turnType: "assistant",
      createdAt: 1,
    });

    await vi.waitFor(() => expect(client.getInbox()).toHaveLength(0));
    await vi.waitFor(() =>
      expect(client.getTurns().map((turn) => turn.id)).toStrictEqual([
        "u1",
        "turn-1",
        "u2",
        "turn-2",
      ])
    );

    client.destroy();
    events.close();
  });

  test("one run adopts every queued message it claims", async () => {
    const events = sessionEvents();
    const inbox = createInbox();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: { inbox: inbox.inbox },
      }),
    });
    client.start();

    await client.submit({
      turn: userTurn("u1", "Start"),
      payload: { model: TEST_MODEL },
    });
    await flush();

    events.runStart("run-1", 1, ["u1"]);
    events.runEvent("run-1", 2, {
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    await client.submit({
      turn: userTurn("u2", "One"),
      mode: "followup",
      payload: { model: TEST_MODEL },
    });
    await client.submit({
      turn: userTurn("u3", "Two"),
      mode: "followup",
      payload: { model: TEST_MODEL },
    });
    expect(client.getInbox()).toHaveLength(2);

    events.runEnd("run-1", 3);
    await vi.waitFor(() => expect(client.getStatus()).toBe("ready"));

    events.runStart("run-2", 4, ["u2", "u3"]);
    events.runEvent("run-2", 5, {
      type: "turn.start",
      turnId: "turn-2",
      turnType: "assistant",
      createdAt: 1,
    });

    await vi.waitFor(() => expect(client.getInbox()).toHaveLength(0));
    await vi.waitFor(() =>
      expect(client.getTurns().map((turn) => turn.id)).toStrictEqual([
        "u1",
        "turn-1",
        "u2",
        "u3",
        "turn-2",
      ])
    );

    client.destroy();
    events.close();
  });

  test("a dropped stream reconnects with the cursor and keeps the run", async () => {
    const cursors: (string | undefined)[] = [];
    const first = sessionEvents();
    const second = sessionEvents();

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: (options) => {
          cursors.push(options.since);
          return Promise.resolve(
            cursors.length === 1 ? first.stream : second.stream
          );
        },
        readOnly: true,
      }),
    });
    client.start();

    await flush();

    first.send({ type: "ready", epoch: "epoch-1", seq: 0 });
    first.runStart("run-1", 1);
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    first.close();

    await vi.waitFor(() => expect(cursors).toHaveLength(2), { timeout: 5000 });
    expect(cursors[0]).toBeUndefined();
    expect(cursors[1]).toBe("epoch-1:1");
    expect(client.getStatus()).toBe("streaming");

    second.runStart("run-1", 1);
    second.runEnd("run-1", 2);
    await vi.waitFor(() => expect(client.getStatus()).toBe("ready"));

    client.destroy();
    second.close();
  });

  test("a turn.steer event removes the matching pending message", async () => {
    const events = sessionEvents();
    const inbox = createInbox();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: { inbox: inbox.inbox },
      }),
    });
    client.start();

    await client.submit({
      turn: userTurn("u1", "Start"),
      payload: { model: TEST_MODEL },
    });
    await flush();

    events.runStart("run-1", 1, ["u1"]);
    events.runEvent("run-1", 2, {
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });

    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    await client.submit({
      turn: userTurn("u2", "Steer"),
      mode: "steering",
      payload: { model: TEST_MODEL },
    });

    const [pending] = client.getInbox();
    expect(pending).toBeDefined();

    events.runEvent("run-1", 3, {
      type: "turn.steer",
      turnId: "u2",
      inboxItemId: pending!.id,
      turn: userTurn("u2", "Steer"),
      createdAt: 2,
    } satisfies AgentStreamEvent<AgentToolSet>);

    await vi.waitFor(() => expect(client.getInbox()).toHaveLength(0));

    client.destroy();
    events.close();
  });

  test("cursor reconnect delivers a mid-run steering split without dropping turns", async () => {
    const cursors: (string | undefined)[] = [];
    const first = sessionEvents();
    const second = sessionEvents();
    const inbox = createInbox();

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: (options) => {
          cursors.push(options.since);
          return Promise.resolve(
            cursors.length === 1 ? first.stream : second.stream
          );
        },
        write: { inbox: inbox.inbox },
      }),
    });
    client.start();

    await client.submit({
      turn: userTurn("u1", "Start"),
      payload: { model: TEST_MODEL },
    });
    await flush();

    first.send({ type: "ready", epoch: "epoch-1", seq: 0 });
    first.runStart("run-1", 1, ["u1"]);
    first.runEvent("run-1", 2, {
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    await client.submit({
      turn: userTurn("u2", "Steer"),
      mode: "steering",
      payload: { model: TEST_MODEL },
    });
    const [pending] = client.getInbox();

    // Simulate network drop right before steering split settles on server.
    first.close();
    await vi.waitFor(() => expect(cursors).toHaveLength(2), { timeout: 5000 });
    expect(cursors[1]).toBe("epoch-1:2");

    // Server claims the steering item atomically before emitting `turn.steer`.
    await inbox.inbox.cancel({ sessionId: "session-1", itemId: pending!.id });
    second.send({ type: "ready", epoch: "epoch-1", seq: 2 });
    second.runStart("run-1", 1, ["u1"]);
    second.runEvent("run-1", 3, {
      type: "turn.finish",
      turnId: "turn-1",
      status: "done",
      createdAt: 2,
    });
    second.runEvent("run-1", 4, {
      type: "turn.steer",
      turnId: "u2",
      inboxItemId: pending!.id,
      turn: userTurn("u2", "Steer"),
      createdAt: 3,
    });
    second.runEvent("run-1", 5, {
      type: "turn.start",
      turnId: "turn-2",
      turnType: "assistant",
      createdAt: 4,
    });
    second.runEvent("run-1", 6, {
      type: "turn.finish",
      turnId: "turn-2",
      status: "done",
      createdAt: 5,
    });
    second.runEnd("run-1", 7);

    await vi.waitFor(() =>
      expect(
        client.getTurns().map((turn) => [turn.id, turn.status])
      ).toStrictEqual([
        ["u1", "done"],
        ["turn-1", "done"],
        ["u2", "done"],
        ["turn-2", "done"],
      ])
    );
    expect(client.getInbox()).toHaveLength(0);
    expect(client.getStatus()).toBe("ready");

    client.destroy();
    second.close();
  });

  test("stopping settles the run; sending again asks the server to continue", async () => {
    const events = sessionEvents();
    const resumes: { sessionId: string }[] = [];
    const inbox = createInbox();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          inbox: inbox.inbox,
          resume: (options) => {
            resumes.push(options);
            return Promise.resolve();
          },
        },
      }),
    });
    client.start();

    await client.submit({
      turn: userTurn("u1", "Start"),
      payload: { model: TEST_MODEL },
    });
    await flush();

    events.runStart("run-1", 1, ["u1"]);
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    await client.submit({
      turn: userTurn("u2", "Steer"),
      mode: "steering",
      payload: { model: TEST_MODEL },
    });
    expect(client.getInbox()).toHaveLength(1);

    await client.stop();
    await vi.waitFor(() => expect(client.getStatus()).toBe("ready"));

    expect(client.getInbox()).toHaveLength(1);

    await client.sendPending();
    expect(resumes).toStrictEqual([{ sessionId: "session-1" }]);

    client.destroy();
    events.close();
  });

  test("cancels one pending message and clears the rest", async () => {
    const events = sessionEvents();
    const inbox = createInbox();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: { inbox: inbox.inbox },
      }),
    });
    client.start();

    await client.submit({
      turn: userTurn("u1", "Start"),
      payload: { model: TEST_MODEL },
    });
    await flush();

    events.runStart("run-1", 1, ["u1"]);
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    await client.submit({
      turn: userTurn("u2", "One"),
      mode: "steering",
      payload: { model: TEST_MODEL },
    });

    const [firstPending] = client.getInbox();
    await client.cancelPending(firstPending!.id);
    expect(client.getInbox()).toStrictEqual([]);

    await client.submit({
      turn: userTurn("u3", "Two"),
      mode: "steering",
      payload: { model: TEST_MODEL },
    });
    expect(client.getInbox()).toHaveLength(1);

    await client.clearPending();
    expect(client.getInbox()).toStrictEqual([]);

    client.destroy();
    events.close();
  });

  test("reads the session again after destroy without re-hydrating already loaded turns", async () => {
    const opened: ReturnType<typeof sessionEvents>[] = [];
    const loadTranscript = vi.fn<SessionTransport["loadTranscript"]>(() =>
      Promise.resolve(transcriptPageOf([]))
    );

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTranscript,
        openEvents: () => {
          const events = sessionEvents();
          opened.push(events);
          return Promise.resolve(events.stream);
        },
      }),
    });
    client.start();

    await vi.waitFor(() => expect(opened).toHaveLength(1));
    expect(loadTranscript).toHaveBeenCalledOnce();

    client.destroy();
    client.start();
    await vi.waitFor(() => expect(opened).toHaveLength(2));
    expect(loadTranscript).toHaveBeenCalledOnce();

    opened[1]!.runStart("run-1", 1);
    opened[1]!.runEvent("run-1", 2, {
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });

    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    client.destroy();
    opened[1]!.close();
  });

  test("optimistically shows the first turn and keeps submitted until run.start", async () => {
    const events = sessionEvents();
    let resolveSend!: () => void;
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          send: () =>
            new Promise<void>((resolve) => {
              resolveSend = resolve;
            }),
        },
      }),
    });
    client.start();

    await flush();

    const pendingSubmit = client.submit({
      turn: userTurn("u1", "Hello first"),
      payload: { model: TEST_MODEL },
    });

    expect(client.getTurns().map((turn) => turn.id)).toStrictEqual(["u1"]);
    expect(client.getStatus()).toBe("submitted");

    resolveSend();
    await pendingSubmit;

    expect(client.getTurns().map((turn) => turn.id)).toStrictEqual(["u1"]);
    expect(client.getStatus()).toBe("submitted");

    events.runStart("run-1", 1, ["u1"]);
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));
    expect(client.getTurns().map((turn) => turn.id)).toStrictEqual(["u1"]);

    client.destroy();
    events.close();
  });

  test("rolls back the optimistic first turn when write.send rejects", async () => {
    const events = sessionEvents();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          send: () => Promise.reject(new Error("network failed")),
        },
      }),
    });
    client.start();

    await flush();

    await expect(
      client.submit({
        turn: userTurn("u1", "Will fail"),
        payload: { model: TEST_MODEL },
      })
    ).rejects.toThrow("network failed");

    expect(client.getTurns()).toStrictEqual([]);
    expect(client.getStatus()).toBe("error");
    expect(client.hasRunEnded()).toBeFalsy();

    client.destroy();
    events.close();
  });

  test("rolls back the optimistic turn and reconciles inbox when startup fails on stream", async () => {
    const events = sessionEvents();
    const firstTurn = userTurn("u1", "Startup fails");
    let serverInbox: InboxItem[] = [];
    const inbox: InboxTransport = {
      list: vi.fn<InboxTransport["list"]>(() =>
        Promise.resolve([...serverInbox])
      ),
      enqueue: vi.fn<InboxTransport["enqueue"]>(),
      cancel: vi.fn<InboxTransport["cancel"]>(() => Promise.resolve()),
      clear: vi.fn<InboxTransport["clear"]>(() => Promise.resolve()),
    };

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          inbox,
          send: () => {
            serverInbox = [inboxItem("item-1", 0, firstTurn)];
            return Promise.resolve();
          },
        },
      }),
    });
    client.start();

    await flush();

    await client.submit({
      turn: firstTurn,
      payload: { model: TEST_MODEL },
    });

    expect(client.getTurns().map((turn) => turn.id)).toStrictEqual(["u1"]);
    expect(client.getStatus()).toBe("submitted");

    events.send({ seq: 1, streamId: "failed-run", type: "run.start" });
    events.send({
      failure: "model is not configured",
      seq: 2,
      streamId: "failed-run",
      type: "run.end",
    });

    await vi.waitFor(() => expect(client.getStatus()).toBe("error"));
    expect(client.getTurns()).toStrictEqual([]);
    await vi.waitFor(() =>
      expect(client.getInbox().map((item) => item.id)).toStrictEqual(["item-1"])
    );

    client.destroy();
    events.close();
  });

  test("stopping while submitted settles status back to ready", async () => {
    const events = sessionEvents();
    const stops: unknown[] = [];
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          stop: () => {
            stops.push(true);
            return Promise.resolve();
          },
        },
      }),
    });
    client.start();

    await flush();

    await client.submit({
      turn: userTurn("u1", "Stop before run.start"),
      payload: { model: TEST_MODEL },
    });

    expect(client.getStatus()).toBe("submitted");

    await client.stop();

    expect(stops).toHaveLength(1);
    expect(client.getStatus()).toBe("ready");

    client.destroy();
    events.close();
  });

  test("serializes rapid inbox enqueues so items stay in send order", async () => {
    const events = sessionEvents();
    const order: string[] = [];
    const resolvers: ((item: InboxItem) => void)[] = [];
    const inbox: InboxTransport = {
      list: vi.fn<InboxTransport["list"]>(() => Promise.resolve([])),
      enqueue: vi.fn<InboxTransport["enqueue"]>((input) => {
        order.push(input.turn.id);
        return new Promise<{ item: InboxItem }>((resolve) => {
          resolvers.push((item) => resolve({ item }));
        });
      }),
      cancel: vi.fn<InboxTransport["cancel"]>(() =>
        Promise.resolve({ removed: 1 })
      ),
      clear: vi.fn<InboxTransport["clear"]>(() =>
        Promise.resolve({ removed: 0 })
      ),
    };

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTurns: () => Promise.resolve([userTurn("u0", "Initial turn")]),
        openEvents: () => Promise.resolve(events.stream),
        write: { inbox },
      }),
    });
    client.start();

    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    const firstTurn = userTurn("u1", "First queued");
    const secondTurn = userTurn("u2", "Second queued");

    const firstSubmit = client.submit({
      turn: firstTurn,
      payload: { model: TEST_MODEL },
    });
    const secondSubmit = client.submit({
      turn: secondTurn,
      payload: { model: TEST_MODEL },
    });

    await vi.waitFor(() => expect(inbox.enqueue).toHaveBeenCalledOnce());
    expect(order).toStrictEqual(["u1"]);

    resolvers[0]!(inboxItem("item-1", 0, firstTurn));
    await firstSubmit;

    await vi.waitFor(() => expect(inbox.enqueue).toHaveBeenCalledTimes(2));
    expect(order).toStrictEqual(["u1", "u2"]);

    resolvers[1]!(inboxItem("item-2", 1, secondTurn));
    await secondSubmit;

    expect(client.getInbox().map((item) => item.id)).toStrictEqual([
      "item-1",
      "item-2",
    ]);

    client.destroy();
    events.close();
  });

  test("continues serialized enqueue chain after an earlier enqueue rejects", async () => {
    const events = sessionEvents();
    const secondTurn = userTurn("u2", "Second queued");
    let callCount = 0;
    const inbox: InboxTransport = {
      list: vi.fn<InboxTransport["list"]>(() => Promise.resolve([])),
      enqueue: vi.fn<InboxTransport["enqueue"]>(() => {
        callCount += 1;
        if (callCount === 1) {
          return Promise.reject(new Error("first failed"));
        }
        return Promise.resolve({
          item: inboxItem("item-2", 0, secondTurn),
        });
      }),
      cancel: vi.fn<InboxTransport["cancel"]>(() =>
        Promise.resolve({ removed: 1 })
      ),
      clear: vi.fn<InboxTransport["clear"]>(() =>
        Promise.resolve({ removed: 0 })
      ),
    };

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTurns: () => Promise.resolve([userTurn("u0", "Initial turn")]),
        openEvents: () => Promise.resolve(events.stream),
        write: { inbox },
      }),
    });
    client.start();

    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    const firstSubmit = client.submit({
      turn: userTurn("u1", "First queued"),
      payload: { model: TEST_MODEL },
    });
    const secondSubmit = client.submit({
      turn: secondTurn,
      payload: { model: TEST_MODEL },
    });

    await expect(firstSubmit).rejects.toThrow("first failed");
    await expect(secondSubmit).resolves.toBeUndefined();
    expect(client.getInbox().map((item) => item.id)).toStrictEqual(["item-2"]);

    client.destroy();
    events.close();
  });
});

describe("addToolApprovalResponse", () => {
  test("answers the part on screen and sends the same answer", async () => {
    const calls: SendSessionInput[] = [];
    const events = sessionEvents();

    const client = createSessionClient({
      id: "session-1",
      throttleMs: 0,
      transport: createTestTransport({
        loadTurns: () => Promise.resolve(heldTurns()),
        openEvents: () => Promise.resolve(events.stream),
        write: {
          send: (options) => {
            calls.push(options);
            return Promise.resolve();
          },
        },
      }),
    });

    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    await client.addToolApprovalResponse({
      approvalId: "ap-1",
      approved: true,
      reason: "looks safe",
      data: { scope: "session", remember: true },
      payload: { model: TEST_MODEL },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.payload.model).toStrictEqual(TEST_MODEL);
    expect(calls[0]?.approvals).toStrictEqual([
      {
        type: "tool.approval-response",
        id: "call-1",
        approvalId: "ap-1",
        approved: true,
        reason: "looks safe",
        data: { scope: "session", remember: true },
        turnId: "turn-1",
        stepId: "step-1",
        createdAt: expect.any(Number),
      },
    ]);

    const part = heldPart(client.getTurns());
    expect(part.state).toBe("approval-responded");
    expect(part.approval).toMatchObject({
      approved: true,
      data: { scope: "session", remember: true },
    });

    client.destroy();
    events.close();
  });

  test("reads the record again when another surface changed it", async () => {
    let turns = heldTurns(["ap-1"]);
    const events = sessionEvents();
    const client = createSessionClient({
      id: "session-1",
      throttleMs: 0,
      transport: createTestTransport({
        loadTurns: () => Promise.resolve(turns),
        openEvents: () => Promise.resolve(events.stream),
        readOnly: true,
      }),
    });

    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());
    expect(heldPart(client.getTurns()).state).toBe("approval-requested");

    // The server holds the answer now: the next read is the truth.
    turns = [
      {
        ...heldTurns(["ap-1"])[0]!,
        content: [
          {
            ...(heldTurns(["ap-1"])[0] as AgentAssistantTurn<AgentToolSet>)
              .content[0]!,
            content: [
              {
                ...heldPart(heldTurns(["ap-1"])),
                approval: { approved: true, createdAt: 1, id: "ap-1" },
                state: "approval-responded",
              },
            ],
          },
        ],
      } as AgentTurn<AgentToolSet>,
    ];

    await client.reloadTranscript();

    expect(heldPart(client.getTurns()).state).toBe("approval-responded");

    client.destroy();
    events.close();
  });

  test("writes an answer another surface already sent into the loaded turns", async () => {
    // The Subagent View is read-only: its own client cannot send an answer, so
    // it folds the one the parent surface sent and draws the rest of the Step.
    const client = createSessionClient({
      id: "session-1",
      throttleMs: 0,
      transport: createTestTransport({
        loadTurns: () => Promise.resolve(heldTurns(["ap-1", "ap-2"])),
        readOnly: true,
      }),
    });

    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    client.applyToolApprovalAnswer({ approvalId: "ap-1", approved: true });

    expect([
      heldPart(client.getTurns(), 0).state,
      heldPart(client.getTurns(), 1).state,
    ]).toStrictEqual(["approval-responded", "approval-requested"]);
    expect(heldPart(client.getTurns(), 0).approval).toMatchObject({
      approved: true,
    });

    client.destroy();
  });

  test("returns to ready while another approval remains held, then stays submitted on the final answer", async () => {
    const calls: SendSessionInput[] = [];
    const events = sessionEvents();

    const client = createSessionClient({
      id: "session-1",
      throttleMs: 0,
      transport: createTestTransport({
        loadTurns: () => Promise.resolve(heldTurns(["ap-1", "ap-2"])),
        openEvents: () => Promise.resolve(events.stream),
        write: {
          send: (options) => {
            calls.push(options);
            return Promise.resolve();
          },
        },
      }),
    });

    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    await client.addToolApprovalResponse({
      approvalId: "ap-1",
      approved: true,
      payload: { model: TEST_MODEL },
    });

    expect(calls).toHaveLength(1);
    expect(client.getStatus()).toBe("ready");
    expect([
      heldPart(client.getTurns(), 0).state,
      heldPart(client.getTurns(), 1).state,
    ]).toStrictEqual(["approval-responded", "approval-requested"]);

    await client.addToolApprovalResponse({
      approvalId: "ap-2",
      approved: true,
      payload: { model: TEST_MODEL },
    });

    expect(calls).toHaveLength(2);
    expect(client.getStatus()).toBe("submitted");

    events.runStart("run-2", 1);
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    client.destroy();
    events.close();
  });

  test("sends nothing for a question the transcript no longer holds", async () => {
    const calls: SendSessionInput[] = [];
    const events = sessionEvents();

    const client = createSessionClient({
      id: "session-1",
      throttleMs: 0,
      transport: createTestTransport({
        loadTurns: () => Promise.resolve(heldTurns()),
        openEvents: () => Promise.resolve(events.stream),
        write: {
          send: (options) => {
            calls.push(options);
            return Promise.resolve();
          },
        },
      }),
    });

    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    await client.addToolApprovalResponse({
      approvalId: "ap-gone",
      approved: false,
      payload: { model: TEST_MODEL },
    });

    expect(calls).toHaveLength(0);
    expect(client.getStatus()).toBe("ready");
    expect(heldPart(client.getTurns()).state).toBe("approval-requested");

    client.destroy();
    events.close();
  });
});

describe("session events", () => {
  test("reads a run as one stretch of the session", async () => {
    const events = sessionEvents();

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();

    await flush();

    events.send({ type: "ready", epoch: "epoch-1", seq: 0 });
    events.send({ seq: 1, streamId: "run-1", type: "run.start" });
    events.send({
      event: {
        type: "turn.start",
        turnId: "turn-1",
        turnType: "assistant",
        createdAt: 1,
      },
      seq: 2,
      streamId: "run-1",
      type: "run.event",
    });
    events.send({
      event: {
        type: "text.start",
        id: "part-1",
        turnId: "turn-1",
        stepId: "step-1",
        createdAt: 1,
      },
      seq: 3,
      streamId: "run-1",
      type: "run.event",
    });

    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));
    expect(client.getTurns()).toHaveLength(1);

    events.send({ seq: 4, streamId: "run-1", type: "run.end" });

    await vi.waitFor(() => expect(client.getStatus()).toBe("ready"));
    expect(client.getTurns()[0]?.status).not.toBe("streaming");

    client.destroy();
    events.close();
  });

  test("a turn the page never sent enters the transcript", async () => {
    const events = sessionEvents();

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();

    await flush();

    const notice = {
      id: "turn-notice",
      type: "user",
      createdAt: 1,
      status: "done",
      content: [
        {
          id: "step-notice",
          type: "user",
          createdAt: 1,
          status: "done",
          source: "job-notice",
          content: [
            { type: "text", text: "background job finished", createdAt: 1 },
          ],
        },
      ],
    } as unknown as AgentUserTurn;

    events.send({ type: "ready", epoch: "epoch-1", seq: 0 });
    events.send({
      seq: 1,
      streamId: "run-1",
      turnIds: [notice.id],
      turns: [notice],
      type: "run.start",
    });
    events.send({
      event: {
        type: "turn.start",
        turnId: "turn-1",
        turnType: "assistant",
        createdAt: 1,
      },
      seq: 2,
      streamId: "run-1",
      type: "run.event",
    });

    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));
    expect(client.getTurns()[0]).toStrictEqual(notice);

    client.destroy();
    events.close();
  });

  test("a run that fails leaves the session in the error state", async () => {
    const events = sessionEvents();

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();

    await flush();

    events.send({ seq: 1, streamId: "run-1", type: "run.start" });
    events.send({
      failure: "model exploded",
      seq: 2,
      streamId: "run-1",
      type: "run.end",
    });

    await vi.waitFor(() => expect(client.getStatus()).toBe("error"));
    expect(client.hasRunEnded()).toBeTruthy();
    expect(client.getError()?.message).toBe("model exploded");

    client.destroy();
    events.close();
  });

  test("a new send clears the ended-Run signal before a failed send", async () => {
    const events = sessionEvents();
    let signalDuringSend: boolean | undefined;

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          send: () => {
            signalDuringSend = client.hasRunEnded();
            return Promise.reject(new Error("network failed"));
          },
        },
      }),
    });
    client.start();

    await flush();

    events.send({ seq: 1, streamId: "run-1", type: "run.start" });
    events.send({
      failure: "failed once",
      seq: 2,
      streamId: "run-1",
      type: "run.end",
    });
    await vi.waitFor(() => expect(client.hasRunEnded()).toBeTruthy());

    await expect(
      client.submit({
        turn: userTurn("u1", "Retry"),
        payload: { model: TEST_MODEL },
      })
    ).rejects.toThrow("network failed");
    expect(signalDuringSend).toBeFalsy();
    expect(client.getStatus()).toBe("error");
    expect(client.hasRunEnded()).toBeFalsy();

    client.destroy();
    events.close();
  });

  test("a failed continue leaves an error that is not a settled Run", async () => {
    const events = sessionEvents();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          continueInterrupted: () => Promise.reject(new Error("resume failed")),
        },
      }),
    });
    client.start();
    await flush();

    await expect(client.continueInterrupted()).rejects.toThrow("resume failed");
    expect(client.getStatus()).toBe("error");
    expect(client.hasRunEnded()).toBeFalsy();

    client.destroy();
    events.close();
  });

  test("a transient activity event is ignored but still advances the cursor", async () => {
    const cursors: (string | undefined)[] = [];
    const first = sessionEvents();
    const second = sessionEvents();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: (options) => {
          cursors.push(options.since);
          return Promise.resolve(
            cursors.length === 1 ? first.stream : second.stream
          );
        },
        readOnly: true,
      }),
    });
    client.start();

    await flush();

    first.send({ type: "ready", epoch: "epoch-1", seq: 0 });
    first.send({
      type: "activity",
      seq: 5,
      activity: { kind: "timer", action: "removed", id: "timer-1" },
    });
    await flush();

    expect(client.getTurns()).toStrictEqual([]);
    expect(client.getError()).toBeUndefined();

    first.close();

    await vi.waitFor(() => expect(cursors).toHaveLength(2), { timeout: 5000 });
    expect(cursors).toStrictEqual([undefined, "epoch-1:5"]);

    client.destroy();
    second.close();
  });
});

describe("stop", () => {
  test("settles the run and tells the server, and keeps reading the session", async () => {
    const stops: { sessionId: string }[] = [];
    const events = sessionEvents();

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
        write: {
          stop: (options) => {
            stops.push(options);
            return Promise.resolve();
          },
        },
      }),
    });
    client.start();

    await flush();

    events.send({ seq: 1, streamId: "run-1", type: "run.start" });
    events.send({
      event: {
        type: "turn.start",
        turnId: "turn-1",
        turnType: "assistant",
        createdAt: 1,
      },
      seq: 2,
      streamId: "run-1",
      type: "run.event",
    });

    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    await client.stop();

    expect(stops).toStrictEqual([{ sessionId: "session-1" }]);
    expect(client.getStatus()).toBe("ready");
    expect(client.getTurns().at(-1)?.status).toBe("aborted");

    events.send({ seq: 3, streamId: "run-2", type: "run.start" });

    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    client.destroy();
    events.close();
  });

  test("asks the server even with nothing running, and never rejects", async () => {
    const stops: { sessionId: string }[] = [];

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        write: {
          stop: (options) => {
            stops.push(options);
            return Promise.reject(new Error("no reply is running"));
          },
        },
      }),
    });

    await client.stop();

    expect(stops).toStrictEqual([{ sessionId: "session-1" }]);
  });

  test("passes on whether the subagents end with the run", async () => {
    const stops: { sessionId: string; keepSubagents?: boolean }[] = [];

    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        write: {
          stop: (options) => {
            stops.push(options);
            return Promise.resolve();
          },
        },
      }),
    });

    await client.stop({ keepSubagents: true });

    expect(stops).toStrictEqual([
      { sessionId: "session-1", keepSubagents: true },
    ]);
  });
});

describe("turn metrics hydration", () => {
  const headerUsage = {
    inputTokenDetails: {
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      noCacheTokens: 60,
    },
    inputTokens: 60,
    outputTokenDetails: { reasoningTokens: 0, textTokens: 40 },
    outputTokens: 40,
    totalTokens: 100,
  };
  const headerPerformance = {
    durationMs: 1000,
    modelTimeMs: 900,
    stepCount: 1,
    toolTimeMs: 0,
  };
  const item = (id: string, createdAt: number): TranscriptTurnItem => ({
    detail: {
      contextTokens: 100,
      performance: headerPerformance,
      usage: headerUsage,
    },
    id,
    metadata: {},
    parentId: null,
    status: "done",
    createdAt,
    summary: emptyTurnSummary(),
    surfacedSteps: [],
    type: "assistant",
  });

  test("hydrates the turn header and the totals of older turns, then replaces the prefix", async () => {
    const events = sessionEvents();
    const loadTranscript = vi
      .fn<SessionTransport["loadTranscript"]>()
      .mockResolvedValueOnce({
        hasMore: true,
        items: [item("a3", 3)],
        nextBeforeTurnId: "a3",
        subagentStatuses: {},
        unloadedMetrics: {
          durationMs: 2000,
          modelTimeMs: 1800,
          outputStreamMs: 2000,
          stepCount: 2,
          ttftCount: 2,
          ttftSumMs: 200,
          toolTimeMs: 200,
          turnCount: 2,
          usage: headerUsage,
        },
      } satisfies TranscriptPage)
      .mockResolvedValueOnce({
        hasMore: false,
        items: [item("a1", 1), item("a2", 2)],
        subagentStatuses: {},
      } satisfies TranscriptPage);

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTranscript,
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    expect({
      contextTokens: client.getTurns()[0]?.contextTokens,
      performance: client.getTurns()[0]?.performance,
      unloaded: client.getUnloadedMetrics()?.turnCount,
    }).toStrictEqual({
      contextTokens: 100,
      performance: headerPerformance,
      unloaded: 2,
    });

    await client.loadOlderTurns();

    expect({
      ids: client.getTurns().map((turn) => turn.id),
      unloaded: client.getUnloadedMetrics(),
    }).toStrictEqual({
      ids: ["a1", "a2", "a3"],
      unloaded: undefined,
    });

    client.destroy();
    events.close();
  });
});

describe("IM transcript pagination and summary tracking", () => {
  test("prepends older turns without losing them while a live run streams", async () => {
    const events = sessionEvents();
    const olderTurn = userTurn("u0", "Earlier question");
    const latestTurn = userTurn("u1", "Latest question");
    const loadTranscript = vi
      .fn<SessionTransport["loadTranscript"]>()
      .mockResolvedValueOnce(
        transcriptPageOf([latestTurn], {
          subagentStatuses: { "sub-1": "done" },
          hasMore: true,
          nextBeforeTurnId: "u1",
        })
      )
      .mockResolvedValueOnce(transcriptPageOf([olderTurn], { hasMore: false }));

    const client = createSessionClient({
      id: "session-1",
      throttleMs: 0,
      transport: createTestTransport({
        loadTranscript,
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    events.runStart("run-1", 1);
    events.runEvent("run-1", 2, {
      type: "turn.start",
      turnId: "a-live",
      turnType: "assistant",
      createdAt: 2,
    });
    await vi.waitFor(() => expect(client.getStatus()).toBe("streaming"));

    await client.loadOlderTurns();

    events.runEvent("run-1", 3, {
      type: "text.start",
      id: "p1",
      turnId: "a-live",
      stepId: "s1",
      createdAt: 3,
    });
    await vi.waitFor(() =>
      expect(client.getTurns().map((t) => t.id)).toStrictEqual([
        "u0",
        "u1",
        "a-live",
      ])
    );

    events.runEnd("run-1", 4);
    await vi.waitFor(() => expect(client.getStatus()).toBe("ready"));

    // The second read must name the oldest loaded turn, and settling the run
    // must keep the older turns where they were.
    expect({
      olderPageRequest: loadTranscript.mock.calls[1]?.[0],
      hasMoreTurns: client.hasMoreTurns(),
      turnIdsAfterSettle: client.getTurns().map((turn) => turn.id),
    }).toStrictEqual({
      olderPageRequest: { sessionId: "session-1", beforeTurnId: "u1" },
      hasMoreTurns: false,
      turnIdsAfterSettle: ["u0", "u1", "a-live"],
    });

    client.destroy();
    events.close();
  });

  test("pages backward turn steps on demand and recovers from step-load errors", async () => {
    const events = sessionEvents();
    const s0: AgentAssistantStep<AgentToolSet> = {
      id: "step-0",
      type: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 1,
      status: "done",
      content: [
        {
          type: "tool-glob",
          toolCallId: "c0",
          rawInput: "",
          state: "output-available",
          input: { pattern: "*.ts", limit: 50 },
          output: {
            code: "ok",
            output: "a.ts",
            metadata: {
              count: 1,
              path: ".",
              truncatedByBytes: false,
              truncatedByLines: false,
              exitCode: 0,
            },
          },
        },
      ],
    };
    const s1: AgentAssistantStep<AgentToolSet> = {
      id: "step-1",
      type: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 2,
      status: "done",
      content: [{ type: "text", text: "Done", createdAt: 2, state: "done" }],
    };
    const partialSummary = applyStepSummaryDelta(
      applyStepSummaryDelta(emptyTurnSummary(), 0, undefined, s0),
      1,
      undefined,
      s1
    );
    const partialPage: TranscriptPage = {
      items: [
        {
          id: "turn-big",
          type: "assistant",
          parentId: null,
          status: "done",
          createdAt: 1,
          metadata: {},
          detail: {},
          summary: partialSummary,
          surfacedSteps: [{ stepSeq: 1, step: s1 }],
        },
      ],
      subagentStatuses: {},
      hasMore: false,
    };

    const loadTurnSteps = vi
      .fn<SessionTransport["loadTurnSteps"]>()
      .mockRejectedValueOnce(new Error("steps offline"))
      .mockResolvedValueOnce({
        steps: [{ stepSeq: 1, step: s1 }],
        hasMore: true,
        nextBeforeStepSeq: 1,
      } satisfies TurnStepPage)
      .mockResolvedValueOnce({
        steps: [{ stepSeq: 0, step: s0 }],
        hasMore: false,
      } satisfies TurnStepPage);

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTranscript: () => Promise.resolve(partialPage),
        loadTurnSteps,
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    await client.loadTurnSteps("turn-big");
    expect(client.getTurnSteps()["turn-big"]?.error?.message).toBe(
      "steps offline"
    );

    await client.loadTurnSteps("turn-big");
    expect(
      client.getTurnSteps()["turn-big"]?.steps.map((s) => s.stepSeq)
    ).toStrictEqual([1]);

    await client.loadTurnSteps("turn-big");
    expect({
      seqs: client.getTurnSteps()["turn-big"]?.steps.map((s) => s.stepSeq),
      hasMore: client.getTurnSteps()["turn-big"]?.hasMore,
      olderPageRequest: loadTurnSteps.mock.calls[2]?.[0],
    }).toStrictEqual({
      seqs: [0, 1],
      hasMore: false,
      olderPageRequest: {
        sessionId: "session-1",
        turnId: "turn-big",
        beforeStepSeq: 1,
      },
    });

    client.destroy();
    events.close();
  });

  test("merges a step page in order and drops a step the reader already has", async () => {
    const events = sessionEvents();
    const [s0, s1, s2, s3] = [
      stepOf("step-0", 0),
      stepOf("step-1", 1),
      stepOf("step-2", 2),
      stepOf("step-3", 3),
    ] as const;
    const page: TranscriptPage = {
      items: [
        {
          id: "turn-many",
          type: "assistant",
          parentId: null,
          status: "done",
          createdAt: 1,
          metadata: {},
          detail: {},
          summary: summarizeSteps([s0, s1, s2, s3]),
          surfacedSteps: [{ stepSeq: 0, step: s0 }],
        },
      ],
      subagentStatuses: {},
      hasMore: false,
    };
    const loadTurnSteps = vi
      .fn<SessionTransport["loadTurnSteps"]>()
      .mockResolvedValueOnce({
        steps: [{ stepSeq: 1, step: s1 }],
        hasMore: true,
        nextBeforeStepSeq: 1,
      } satisfies TurnStepPage)
      .mockResolvedValueOnce({
        // A page that arrives newest-first and repeats the step already shown.
        steps: [
          { stepSeq: 3, step: s3 },
          { stepSeq: 2, step: s2 },
          { stepSeq: 1, step: s1 },
        ],
        hasMore: false,
      } satisfies TurnStepPage);

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTranscript: () => Promise.resolve(page),
        loadTurnSteps,
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    await client.loadTurnSteps("turn-many");
    await client.loadTurnSteps("turn-many");

    expect(
      client.getTurnSteps()["turn-many"]?.steps.map((entry) => entry.stepSeq)
    ).toStrictEqual([1, 2, 3]);

    client.destroy();
    events.close();
  });

  test("updates TurnSummary awaiting count and refreshes child status on settlement notice", async () => {
    const events = sessionEvents();
    const priorToolStep: AgentAssistantStep<AgentToolSet> = {
      id: "step-0",
      type: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 1,
      status: "done",
      content: [
        {
          type: "tool-glob",
          toolCallId: "c0",
          rawInput: "",
          state: "output-available",
          input: { pattern: "*.ts", limit: 50 },
          output: {
            code: "ok",
            output: "a.ts",
            metadata: {
              count: 1,
              path: ".",
              truncatedByBytes: false,
              truncatedByLines: false,
              exitCode: 0,
            },
          },
        },
      ],
    };
    const heldStep = heldTurns(["ap-1", "ap-2"])[0]!
      .content[0]! as AgentAssistantStep<AgentToolSet>;
    const summary = applyStepSummaryDelta(
      applyStepSummaryDelta(emptyTurnSummary(), 0, undefined, priorToolStep),
      1,
      undefined,
      heldStep
    );

    const getSessionStatus = vi.fn<
      NonNullable<SessionTransport["getSessionStatus"]>
    >(() => Promise.resolve("done"));
    const client = createSessionClient({
      id: "session-1",
      throttleMs: 0,
      transport: createTestTransport({
        loadTranscript: () =>
          Promise.resolve({
            items: [
              {
                id: "turn-1",
                type: "assistant",
                parentId: null,
                status: "wait_review",
                createdAt: 1,
                metadata: {},
                detail: {},
                summary,
                surfacedSteps: [{ stepSeq: 1, step: heldStep }],
              },
            ],
            subagentStatuses: { "child-1": "running" },
            hasMore: false,
          }),
        getSessionStatus,
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    await client.addToolApprovalResponse({
      approvalId: "ap-1",
      approved: true,
      payload: { model: TEST_MODEL },
    });
    expect(client.getTurnSummaries()["turn-1"]).toMatchObject({
      awaitingApprovalCount: 1,
      toolCount: 3,
    });

    const noticeTurn: AgentUserTurn = {
      id: "u-notice",
      type: "user",
      createdAt: 2,
      status: "done",
      content: [
        {
          id: "step-notice",
          type: "user",
          createdAt: 2,
          status: "done",
          source: SUBAGENT_NOTICE_STEP_SOURCE,
          content: [{ type: "text", text: "Subagent finished", createdAt: 2 }],
        },
      ],
    };
    events.send({
      seq: 1,
      streamId: "run-2",
      type: "run.start",
      turnIds: ["u-notice"],
      turns: [noticeTurn],
    });

    await vi.waitFor(() =>
      expect(client.getSubagentStatuses()["child-1"]).toBe("done")
    );
    expect(getSessionStatus).toHaveBeenCalledWith({ sessionId: "child-1" });

    client.destroy();
    events.close();
  });

  test("snapshots mutated streaming turns so references update across deltas", async () => {
    const events = sessionEvents();
    const client = createSessionClient({
      id: "session-1",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await flush();

    events.send({ type: "ready", epoch: "epoch-1", seq: 0 });
    events.runStart("run-1", 1);
    events.runEvent("run-1", 2, {
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    events.runEvent("run-1", 3, {
      type: "step.start",
      stepId: "step-1",
      turnId: "turn-1",
      stepType: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 1,
    });

    await vi.waitFor(() => expect(client.getTurns()).toHaveLength(1));
    const firstTurn = client.getTurns()[0] as AgentAssistantTurn<AgentToolSet>;
    const firstContent = firstTurn.content;

    events.runEvent("run-1", 4, {
      type: "text.start",
      id: "part-1",
      turnId: "turn-1",
      stepId: "step-1",
      createdAt: 1,
    });
    events.runEvent("run-1", 5, {
      type: "text.delta",
      id: "part-1",
      turnId: "turn-1",
      stepId: "step-1",
      text: "收到",
      createdAt: 1,
    });

    await vi.waitFor(() => {
      const latest = client.getTurns()[0] as
        | AgentAssistantTurn<AgentToolSet>
        | undefined;
      expect(latest).not.toBe(firstTurn);
    });
    const updatedTurn =
      client.getTurns()[0] as AgentAssistantTurn<AgentToolSet>;
    expect(updatedTurn.content).not.toBe(firstContent);
    expect(updatedTurn.content[0]?.content[0]).toMatchObject({
      type: "text",
      text: "收到",
    });

    client.destroy();
    events.close();
  });

  test("reports older turns as loading while the page is in flight", async () => {
    const events = sessionEvents();
    let resolveOlder!: (page: TranscriptPage) => void;
    const olderPage = new Promise<TranscriptPage>((resolve) => {
      resolveOlder = resolve;
    });
    const loadTranscript = vi
      .fn<SessionTransport["loadTranscript"]>()
      .mockResolvedValueOnce(
        transcriptPageOf([userTurn("u1", "Latest question")], {
          hasMore: true,
          nextBeforeTurnId: "u1",
        })
      )
      .mockReturnValueOnce(olderPage);

    const client = createSessionClient({
      id: "session-1",
      transport: createTestTransport({
        loadTranscript,
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    const pending = client.loadOlderTurns();
    expect({
      hasMoreTurns: client.hasMoreTurns(),
      loadingOlderTurns: client.isLoadingOlderTurns(),
    }).toStrictEqual({ hasMoreTurns: true, loadingOlderTurns: true });

    resolveOlder(transcriptPageOf([userTurn("u0", "Earlier question")]));
    await pending;

    expect({
      hasMoreTurns: client.hasMoreTurns(),
      loadingOlderTurns: client.isLoadingOlderTurns(),
      turnIds: client.getTurns().map((turn) => turn.id),
    }).toStrictEqual({
      hasMoreTurns: false,
      loadingOlderTurns: false,
      turnIds: ["u0", "u1"],
    });

    client.destroy();
    events.close();
  });

  test("keeps the last known child status when the status read fails", async () => {
    const events = sessionEvents();
    const getSessionStatus = vi.fn<
      NonNullable<SessionTransport["getSessionStatus"]>
    >(() => Promise.reject(new Error("status offline")));
    const client = createSessionClient({
      id: "session-1",
      throttleMs: 0,
      transport: createTestTransport({
        getSessionStatus,
        loadTranscript: () =>
          Promise.resolve({
            items: [],
            subagentStatuses: { "child-1": "running" },
            hasMore: false,
          }),
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await vi.waitFor(() => expect(client.isHydrated()).toBeTruthy());

    events.send({
      seq: 1,
      streamId: "run-2",
      type: "run.start",
      turnIds: ["u-notice"],
      turns: [
        {
          id: "u-notice",
          type: "user",
          createdAt: 2,
          status: "done",
          content: [
            {
              id: "step-notice",
              type: "user",
              createdAt: 2,
              status: "done",
              source: SUBAGENT_NOTICE_STEP_SOURCE,
              content: [
                { type: "text", text: "Subagent finished", createdAt: 2 },
              ],
            },
          ],
        },
      ],
    });

    await vi.waitFor(() =>
      expect(getSessionStatus).toHaveBeenCalledWith({ sessionId: "child-1" })
    );
    expect(client.getSubagentStatuses()["child-1"]).toBe("running");

    client.destroy();
    events.close();
  });

  test("tracks active Run Progress signals, ignores stale or malformed payloads, and clears on settle or run.end", async () => {
    const events = sessionEvents();
    const client = createSessionClient({
      id: "session-progress",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: () => Promise.resolve(events.stream),
      }),
    });
    client.start();
    await flush();

    events.send({ type: "ready", epoch: "epoch-1", seq: 0 });
    events.send({ type: "run.start", seq: 1, streamId: "run-1" });

    events.send({
      type: "extension",
      seq: 2,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: { phase: "active", bad: true },
    });
    await flush();
    expect(client.getRunProgress()).toBeUndefined();

    events.send({
      type: "extension",
      seq: 3,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: {
        phase: "active",
        summary: "Running tests",
        completed: 2,
        total: 4,
        source: "rules",
        revision: 2,
        updatedAt: 2000,
        items: [
          { id: "1", label: "Read", status: "done" },
          { id: "2", label: "Running tests", status: "in_progress" },
        ],
      },
    });
    await vi.waitFor(() =>
      expect(client.getRunProgress()?.summary).toBe("Running tests")
    );

    events.send({
      type: "extension",
      seq: 4,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: {
        phase: "active",
        summary: "Older revision",
        completed: 1,
        total: 4,
        source: "rules",
        revision: 1,
        updatedAt: 1000,
        items: [{ id: "1", label: "Older", status: "in_progress" }],
      },
    });
    await flush();
    expect(client.getRunProgress()?.revision).toBe(2);

    events.send({
      type: "extension",
      seq: 5,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: {
        phase: "settled",
        summary: "Running tests",
        completed: 2,
        total: 2,
        source: "rules",
        revision: 3,
        updatedAt: 3000,
        items: [
          { id: "1", label: "Read", status: "done" },
          { id: "2", label: "Running tests", status: "done" },
        ],
      },
    });
    await vi.waitFor(() => expect(client.getRunProgress()).toBeUndefined());

    events.send({
      type: "extension",
      seq: 6,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: {
        phase: "active",
        summary: "Final check",
        completed: 1,
        total: 2,
        source: "model",
        revision: 4,
        updatedAt: 4000,
        items: [{ id: "1", label: "Final check", status: "in_progress" }],
      },
    });
    await vi.waitFor(() =>
      expect(client.getRunProgress()?.summary).toBe("Final check")
    );

    events.send({ type: "run.end", seq: 7, streamId: "run-1" });
    await vi.waitFor(() => expect(client.getRunProgress()).toBeUndefined());

    events.send({
      type: "extension",
      seq: 8,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: {
        phase: "active",
        summary: "Stray after end",
        completed: 1,
        total: 2,
        source: "rules",
        revision: 5,
        updatedAt: 5000,
        items: [{ id: "1", label: "Stray", status: "in_progress" }],
      },
    });
    await flush();
    expect(client.getRunProgress()).toBeUndefined();

    events.send({ type: "run.start", seq: 9, streamId: "run-2" });
    events.send({
      type: "extension",
      seq: 10,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: {
        phase: "settled",
        summary: "Done",
        completed: 2,
        total: 2,
        source: "rules",
        revision: 3,
        updatedAt: 6000,
        items: [{ id: "1", label: "Done", status: "done" }],
      },
    });
    events.send({
      type: "extension",
      seq: 11,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: {
        phase: "active",
        summary: "Out-of-order after settle",
        completed: 1,
        total: 2,
        source: "rules",
        revision: 2,
        updatedAt: 5500,
        items: [{ id: "1", label: "Old", status: "in_progress" }],
      },
    });
    await flush();
    expect(client.getRunProgress()).toBeUndefined();

    client.destroy();
    events.close();
  });

  test("keeps active Run Progress across a same-stream reconnect and clears it when the epoch changes", async () => {
    const first = sessionEvents();
    const second = sessionEvents();
    let attempts = 0;
    const client = createSessionClient({
      id: "session-progress-reconnect",
      hydrate: false,
      throttleMs: 0,
      transport: createTestTransport({
        openEvents: () => {
          attempts += 1;
          return Promise.resolve(attempts === 1 ? first.stream : second.stream);
        },
      }),
    });
    client.start();
    await flush();

    first.send({ type: "ready", epoch: "epoch-1", seq: 0 });
    first.send({ type: "run.start", seq: 1, streamId: "run-1" });
    first.send({
      type: "extension",
      seq: 2,
      pluginId: RUN_PROGRESS_PLUGIN_ID,
      kind: RUN_PROGRESS_SIGNAL_KIND,
      payload: {
        phase: "active",
        summary: "Running tests",
        completed: 2,
        total: 4,
        source: "rules",
        revision: 2,
        updatedAt: 2000,
        items: [
          { id: "1", label: "Read", status: "done" },
          { id: "2", label: "Running tests", status: "in_progress" },
        ],
      },
    });
    await vi.waitFor(() =>
      expect(client.getRunProgress()?.summary).toBe("Running tests")
    );

    first.close();
    await vi.waitFor(() => expect(attempts).toBe(2), { timeout: 5000 });
    second.send({ type: "ready", epoch: "epoch-1", seq: 3 });
    second.send({ type: "run.start", seq: 4, streamId: "run-1" });
    await flush();
    expect(client.getRunProgress()).toMatchObject({
      summary: "Running tests",
      revision: 2,
    });

    second.send({ type: "ready", epoch: "epoch-2", seq: 0 });
    await flush();
    expect(client.getRunProgress()).toBeUndefined();
    expect(client.getStatus()).toBe("ready");

    client.destroy();
    second.close();
  });
});
