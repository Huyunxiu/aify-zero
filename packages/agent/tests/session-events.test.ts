import type {
  AgentStreamEvent,
  AgentUserTurn,
  SessionStreamEvent,
} from "@workspace/agent-client";
import { describe, expect, test, vi } from "vitest";

import type { Agent } from "../src/agents.js";
import { SessionEventRegistry } from "../src/session-events.js";
import type { AgentToolSet } from "../src/types.js";

type TestEvent = AgentStreamEvent<AgentToolSet>;

// The registry only reads `sessionId`, `dispose`, and `abort`; the rest of the
// agent is irrelevant here.
const agentOf = (
  sessionId: string,
  overrides: Partial<Pick<Agent, "abort" | "dispose">> = {}
): Agent =>
  ({
    sessionId,
    abort: overrides.abort ?? (() => {}),
    dispose: overrides.dispose ?? (() => Promise.resolve()),
  }) as unknown as Agent;

const turnStart = (turnId: string): TestEvent =>
  ({
    createdAt: 1,
    turnId,
    turnType: "assistant",
    type: "turn.start",
  }) as TestEvent;

const turnFinish = (turnId: string): TestEvent =>
  ({
    createdAt: 1,
    status: "done",
    turnId,
    type: "turn.finish",
  }) as TestEvent;

const turnSteer = (turnId: string, text = "redirect"): TestEvent =>
  ({
    createdAt: 1,
    inboxItemId: `inbox-${turnId}`,
    turn: {
      content: [
        {
          content: [{ createdAt: 1, text, type: "text" }],
          createdAt: 1,
          id: `${turnId}-step`,
          status: "done",
          type: "user",
        },
      ],
      createdAt: 1,
      id: turnId,
      status: "done",
      type: "user",
    } as AgentUserTurn,
    turnId,
    type: "turn.steer",
  }) as TestEvent;

const textStart = (turnId: string, partId: string): TestEvent =>
  ({
    createdAt: 1,
    id: partId,
    stepId: `${turnId}-step`,
    turnId,
    type: "text.start",
  }) as TestEvent;

const textDelta = (text: string): TestEvent =>
  ({
    id: "part-1",
    stepId: "step-1",
    text,
    turnId: "turn-1",
    type: "text.delta",
  }) as TestEvent;

/** A source the test drives by hand, standing in for the agent's producer. */
const source = () => {
  let controller!: ReadableStreamDefaultController<TestEvent>;

  const stream = new ReadableStream<TestEvent>({
    start: (controllerArg) => {
      controller = controllerArg;
    },
  });

  return {
    close: (): void => controller.close(),
    fail: (reason: unknown): void => controller.error(reason),
    push: (event: TestEvent): void => controller.enqueue(event),
    stream,
  };
};

/** Read the type of `count` events from a reader that stays open. */
const readTypes = async (
  reader: ReadableStreamDefaultReader<SessionStreamEvent<AgentToolSet>>,
  count: number
): Promise<string[]> => {
  const types: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const { value } = await reader.read();
    types.push(value!.type);
  }
  await reader.cancel();
  return types;
};

/** Assert a reader that is still open has no further event to deliver. */
const expectNoMoreEvents = async (
  reader: ReadableStreamDefaultReader<SessionStreamEvent<AgentToolSet>>
): Promise<void> => {
  const next = reader.read();
  const idle = new Promise<"idle">((resolve) => {
    setTimeout(() => resolve("idle"), 0);
  });

  const outcome = await Promise.race([next, idle]);
  expect(outcome === "idle" || outcome.done).toBeTruthy();
  await reader.cancel();
};

/** Let the registry's drain loop read what the test pushed. */
const tick = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/** Read `count` events from a stream that does not close, then let it go. */
const readEvents = async (
  stream: ReadableStream<SessionStreamEvent<AgentToolSet>>,
  count: number
): Promise<SessionStreamEvent<AgentToolSet>[]> => {
  const reader = stream.getReader();
  const events: SessionStreamEvent<AgentToolSet>[] = [];

  for (let index = 0; index < count; index += 1) {
    const { value } = await reader.read();
    events.push(value!);
  }
  await reader.cancel();

  return events;
};

/** The turn envelope a reader may never have sent, such as a job notice. */
const noticeTurn = {
  content: [
    {
      content: [{ createdAt: 1, text: "job finished", type: "text" }],
      createdAt: 1,
      id: "step-notice",
      source: "job-notice",
      status: "done",
      type: "user",
    },
  ],
  createdAt: 1,
  id: "turn-notice",
  status: "done",
  type: "user",
} as unknown as AgentUserTurn;

describe(SessionEventRegistry, () => {
  test("finds a run by its session and misses an unknown one", () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    registry.registerRun("run-a", agentOf("session-1"), new ReadableStream());
    registry.registerRun("run-b", agentOf("session-2"), new ReadableStream());

    expect(registry.run("session-1")?.streamId).toBe("run-a");
    expect(registry.run("session-2")?.streamId).toBe("run-b");
    expect(registry.run("session-3")).toBeUndefined();
  });

  test("lists every run that has not ended", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const first = registry.registerRun(
      "run-a",
      agentOf("session-1"),
      new ReadableStream()
    );
    registry.registerRun("run-b", agentOf("session-2"), new ReadableStream());

    expect(
      registry
        .liveRuns()
        .map((run) => run.streamId)
        .toSorted()
    ).toStrictEqual(["run-a", "run-b"]);

    await registry.finishRun(first);

    expect(registry.liveRuns().map((run) => run.streamId)).toStrictEqual([
      "run-b",
    ]);
  });

  test("drops a run once it is finished", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const run = registry.registerRun(
      "run-a",
      agentOf("session-1"),
      new ReadableStream()
    );

    await registry.finishRun(run);

    expect(registry.run("session-1")).toBeUndefined();
  });

  test("releases the agent that ran the stream", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const run = registry.registerRun(
      "run-a",
      agentOf("session-1", { dispose }),
      new ReadableStream()
    );

    await registry.finishRun(run);
    await registry.finishRun(run);

    expect(dispose).toHaveBeenCalledOnce();
  });

  test("reads a run and the next one on the same connection", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const stream = registry.subscribe("session-1");

    const first = source();
    registry.registerRun("run-1", agentOf("session-1"), first.stream);
    first.push(turnStart("turn-1"));
    await tick();
    first.close();
    await tick();

    const second = source();
    registry.registerRun("run-2", agentOf("session-1"), second.stream);

    const received = await readEvents(stream, 5);

    expect(received.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "run.event",
      "run.end",
      "run.start",
    ]);
    expect(received[4]).toMatchObject({ streamId: "run-2" });
  });

  test("a late reader gets the live run from its start", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream, {
      turnIds: [noticeTurn.id],
      turns: [noticeTurn],
    });
    producer.push(turnStart("turn-1"));
    producer.push(textStart("turn-1", "part-1"));
    await tick();

    const received = await readEvents(registry.subscribe("session-1"), 4);

    // `ready` reports the replay's lower bound: every later event has a higher
    // sequence number.
    expect(received[0]).toMatchObject({ seq: 0 });
    expect(received[1]).toStrictEqual({
      seq: 1,
      streamId: "run-1",
      turnIds: ["turn-notice"],
      turns: [noticeTurn],
      type: "run.start",
    });
    expect(received.slice(2)).toStrictEqual([
      {
        event: expect.objectContaining({ type: "turn.start" }),
        seq: 2,
        streamId: "run-1",
        type: "run.event",
      },
      {
        event: expect.objectContaining({ type: "text.start" }),
        seq: 3,
        streamId: "run-1",
        type: "run.event",
      },
    ]);
  });

  test("does not replay a run that already finished", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);
    producer.push(turnStart("turn-1"));
    producer.close();
    await tick();

    // Only the handshake: a settled run is already in the transcript.
    const received = await readEvents(registry.subscribe("session-1"), 1);

    expect(received).toHaveLength(1);
    expect(received[0]?.type).toBe("ready");
  });

  test("continues after the reader's cursor", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);
    producer.push(turnStart("turn-1"));
    producer.push(textStart("turn-1", "part-1"));
    await tick();

    const head = await readEvents(registry.subscribe("session-1"), 1);
    const epoch = head[0]?.type === "ready" ? head[0].epoch : "";

    // Reconnect after reading the second event (`seq` 2): continue at the third.
    const received = await readEvents(
      registry.subscribe("session-1", { epoch, seq: 2 }),
      3
    );

    expect(received.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "run.event",
    ]);
    expect(received[0]).toMatchObject({ seq: 2 });
    expect(received[2]).toMatchObject({
      seq: 3,
      type: "run.event",
    });
  });

  test("a cursor from another channel is ignored, not trusted", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);
    producer.push(turnStart("turn-1"));
    await tick();

    // The sequence number is higher than this channel's, but the `epoch` is not
    // this channel's: replay from the run's start anyway.
    const received = await readEvents(
      registry.subscribe("session-1", { epoch: "other", seq: 99 }),
      3
    );

    expect(received[1]?.type).toBe("run.start");
    expect(received[2]?.type).toBe("run.event");
  });

  test("drops a finished session with no readers", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);

    const head = await readEvents(registry.subscribe("session-1"), 1);
    producer.close();
    await tick();

    // The channel is dropped, so the next reader gets a new one: the `epoch`
    // changes and the reader re-reads the session from its transcript.
    const again = await readEvents(registry.subscribe("session-1"), 1);
    expect(again[0]?.type).toBe("ready");
    expect(again[0]?.type === "ready" ? again[0].epoch : "").not.toBe(
      head[0]?.type === "ready" ? head[0].epoch : ""
    );
  });

  test("reports a failure that happened before a stream opened", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const stream = registry.subscribe("session-1");

    const returned = registry.reportFailure(
      "session-1",
      "model exploded",
      "run-early-fail"
    );

    const received = await readEvents(stream, 3);

    expect(returned).toBe("run-early-fail");
    expect(received.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "run.end",
    ]);
    expect(received[1]).toMatchObject({
      streamId: "run-early-fail",
      type: "run.start",
    });
    expect(received[2]).toMatchObject({
      failure: "model exploded",
      streamId: "run-early-fail",
      type: "run.end",
    });
    expect(registry.run("session-1")).toBeUndefined();
  });

  test("a new turn replaces the buffered one in the replay", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);

    producer.push(turnStart("turn-1"));
    producer.push(textStart("turn-1", "part-1"));
    await tick();
    producer.push(turnStart("turn-2"));
    await tick();

    const received = await readEvents(registry.subscribe("session-1"), 3);

    expect(received.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "run.event",
    ]);
    expect(received[2]).toMatchObject({
      event: expect.objectContaining({ turnId: "turn-2" }),
      type: "run.event",
    });
  });

  test("cursor reconnect across a steering turn split delivers turn.finish, turn.steer, and next turn.start", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);

    producer.push(turnStart("turn-1"));
    await tick();

    const head = await readEvents(registry.subscribe("session-1"), 3);
    const epoch = head[0]?.type === "ready" ? head[0].epoch : "";
    const cursorSeq = head[2]?.seq ?? 0;

    // While disconnected, steering splits the turn inside the same run.
    producer.push(turnFinish("turn-1"));
    producer.push(turnSteer("u-steer"));
    producer.push(turnStart("turn-2"));
    await tick();

    const replayed = await readEvents(
      registry.subscribe("session-1", { epoch, seq: cursorSeq }),
      5
    );

    expect(
      replayed.map((entry) =>
        entry.type === "run.event" ? entry.event.type : entry.type
      )
    ).toStrictEqual([
      "ready",
      "run.start",
      "turn.finish",
      "turn.steer",
      "turn.start",
    ]);
  });

  test("fresh subscriber after turn.finish and turn.steer skips settled turns", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);

    producer.push(turnStart("turn-1"));
    producer.push(textStart("turn-1", "part-1"));
    producer.push(turnFinish("turn-1"));
    producer.push(turnSteer("u-steer"));
    await tick();

    // A fresh subscriber reloads settled turns from DB and must not replay turn-1.
    const reader = registry.subscribe("session-1").getReader();
    const initial = await readTypes(reader, 2);
    expect(initial).toStrictEqual(["ready", "run.start"]);

    producer.push(turnStart("turn-2"));
    await tick();

    const next = await readEvents(registry.subscribe("session-1"), 3);
    expect(next[2]).toMatchObject({
      type: "run.event",
      event: expect.objectContaining({ type: "turn.start", turnId: "turn-2" }),
    });
  });

  test("feeds every reader of the session", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);
    await tick();

    const first = registry.subscribe("session-1").getReader();
    const second = registry.subscribe("session-1").getReader();

    producer.push(textDelta("shared"));
    await tick();

    const expected = ["ready", "run.start", "run.event"];
    await expect(readTypes(first, 3)).resolves.toStrictEqual(expected);
    await expect(readTypes(second, 3)).resolves.toStrictEqual(expected);
  });
});

// A reader that attaches part-way through a run is the reload case: the page
// that started the run is gone, and this one has to see the whole run.
describe("a live run", () => {
  test("is not done while its source is open, and settles when it ends", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);
    await tick();

    const run = registry.run("session-1")!;
    const finished = run.whenFinished();

    expect(run.isLive()).toBeTruthy();

    producer.close();
    await finished;

    expect(run.isLive()).toBeFalsy();
  });

  test("settles even when its source fails", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    registry.registerRun("run-1", agentOf("session-1"), producer.stream);
    await tick();

    const run = registry.run("session-1")!;
    const finished = run.whenFinished();

    producer.fail(new Error("the stream broke"));
    await finished;

    expect(run.isLive()).toBeFalsy();
  });

  test("a registered run is one run on the session's event stream", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const reader = registry.subscribe("session-1").getReader();

    const producer = source();
    registry.registerRun("run-a", agentOf("session-1"), producer.stream, {
      turnIds: ["turn-1"],
    });

    producer.push(turnStart("turn-1"));
    producer.push(textDelta("hi"));
    await tick();
    producer.close();
    await tick();

    const received: SessionStreamEvent<AgentToolSet>[] = [];
    for (let index = 0; index < 5; index += 1) {
      const { value } = await reader.read();
      received.push(value!);
    }
    await reader.cancel();

    expect(received.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "run.event",
      "run.event",
      "run.end",
    ]);
    expect(received[1]).toMatchObject({
      streamId: "run-a",
      turnIds: ["turn-1"],
    });
  });

  test("a stream that fails ends its run with the reason", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const reader = registry.subscribe("session-1").getReader();

    const producer = source();
    registry.registerRun("run-a", agentOf("session-1"), producer.stream);
    await tick();
    producer.fail(new Error("model exploded"));
    await tick();

    const received: SessionStreamEvent<AgentToolSet>[] = [];
    for (let index = 0; index < 3; index += 1) {
      const { value } = await reader.read();
      received.push(value!);
    }
    await reader.cancel();

    expect(received.at(-1)).toMatchObject({
      failure: "model exploded",
      type: "run.end",
    });
  });

  // `onFinish` settles the conversation before the stream closes, so the agent
  // is released first; the end of the run is still the stream's boundary.
  test("releases the agent before the end, and announces the end once", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const producer = source();
    const run = registry.registerRun(
      "run-a",
      agentOf("session-1", { dispose }),
      producer.stream
    );
    const reader = registry.subscribe("session-1").getReader();
    await tick();

    await registry.finishRun(run);

    expect(dispose).toHaveBeenCalledOnce();
    expect(registry.run("session-1")).toBeUndefined();
    expect(run.isLive()).toBeTruthy();

    const finished = run.whenFinished();
    producer.close();
    await finished;
    await tick();

    const received: SessionStreamEvent<AgentToolSet>[] = [];
    for (let index = 0; index < 3; index += 1) {
      const { value } = await reader.read();
      received.push(value!);
    }

    expect(received.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "run.end",
    ]);
    await expectNoMoreEvents(reader);
  });

  test("a superseded run disposes itself without closing the newer run", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const firstAbort = vi.fn<() => void>();
    const firstDispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const secondDispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const reader = registry.subscribe("session-1").getReader();

    const first = source();
    const oldRun = registry.registerRun(
      "run-old",
      agentOf("session-1", { abort: firstAbort, dispose: firstDispose }),
      first.stream
    );
    await tick();

    const second = source();
    const newRun = registry.registerRun(
      "run-new",
      agentOf("session-1", { dispose: secondDispose }),
      second.stream
    );

    expect(registry.run("session-1")).toBe(newRun);

    first.close();
    await oldRun.whenFinished();
    await tick();

    expect({
      aborted: firstAbort.mock.calls.length,
      current: registry.run("session-1"),
      disposed: firstDispose.mock.calls.length,
      newerDisposed: secondDispose.mock.calls.length,
    }).toStrictEqual({
      aborted: 1,
      current: newRun,
      disposed: 1,
      newerDisposed: 0,
    });

    const received: SessionStreamEvent<AgentToolSet>[] = [];
    for (let index = 0; index < 4; index += 1) {
      const { value } = await reader.read();
      received.push(value!);
    }

    // The older run is closed once as `superseded`; its own finish adds nothing.
    expect(received.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "run.end",
      "run.start",
    ]);
    expect(received[2]).toMatchObject({ streamId: "run-old" });
    await expectNoMoreEvents(reader);
  });

  // A child session uses its session id as its run id, so two child runs in a
  // row share one. The channel must tell them apart by the run, not the id.
  test("a superseded run with the same run id leaves the successor live", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const first = source();
    const oldRun = registry.registerRun(
      "child-1",
      agentOf("child-1"),
      first.stream
    );
    await tick();

    const second = source();
    const newRun = registry.registerRun(
      "child-1",
      agentOf("child-1"),
      second.stream
    );
    second.push(turnStart("turn-new"));
    await tick();

    first.close();
    await oldRun.whenFinished();
    await tick();

    expect({
      current: registry.run("child-1") === newRun,
      live: newRun.isLive(),
    }).toStrictEqual({ current: true, live: true });

    // The successor keeps its own buffer: a late reader still gets its turn.
    const replay = await readEvents(registry.subscribe("child-1"), 3);
    expect(replay.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "run.event",
    ]);
    expect(replay[2]).toMatchObject({
      event: expect.objectContaining({ turnId: "turn-new" }),
    });
  });

  test("does not report a settled run as live while its agent releases", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    const run = registry.registerRun(
      "run-1",
      agentOf("session-1", {
        dispose: () => new Promise<void>(() => {}),
      }),
      producer.stream
    );

    producer.close();
    await run.whenFinished();

    expect({
      current: registry.run("session-1") === run,
      live: registry.liveRun("session-1"),
    }).toStrictEqual({ current: true, live: undefined });
  });

  test("rejects a run handle this registry did not create", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const foreign = {
      agent: agentOf("session-1"),
      isLive: () => true,
      sessionId: "session-1",
      streamId: "run-x",
      whenFinished: () => Promise.resolve(),
    };

    await expect(registry.finishRun(foreign)).rejects.toThrow(
      "No run is registered"
    );
  });

  test("forget drops the channel and the run without aborting it", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const abort = vi.fn<() => void>();
    const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const producer = source();
    const run = registry.registerRun(
      "run-a",
      agentOf("session-1", { abort, dispose }),
      producer.stream
    );
    const finished = run.whenFinished();
    await tick();

    registry.forget("session-1");

    expect(registry.run("session-1")).toBeUndefined();
    expect(abort).not.toHaveBeenCalled();

    producer.close();
    await finished;

    expect(dispose).toHaveBeenCalledOnce();
  });

  test("delivers transient activity events to online subscribers without buffering into run replay", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const stream = registry.subscribe("session-1");
    const producer = source();

    registry.broadcastActivity("session-1", {
      kind: "timer",
      action: "removed",
      id: "timer-idle",
    });

    registry.registerRun("run-1", agentOf("session-1"), producer.stream);
    registry.broadcastActivity("session-1", {
      kind: "job",
      action: "removed",
      id: "job-live",
    });

    const received = await readEvents(stream, 4);
    expect(received.map((event) => event.type)).toStrictEqual([
      "ready",
      "activity",
      "run.start",
      "activity",
    ]);

    const replayReader = registry.subscribe("session-1").getReader();
    const ready = await replayReader.read();
    const runStart = await replayReader.read();

    expect([ready.value?.type, runStart.value?.type]).toStrictEqual([
      "ready",
      "run.start",
    ]);
    await expectNoMoreEvents(replayReader);
  });

  test("broadcastActivity is a no-op when nobody subscribes", () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    registry.broadcastActivity("session-empty", {
      kind: "timer",
      action: "removed",
      id: "timer-1",
    });
    expect(registry.liveRun("session-empty")).toBeUndefined();
  });

  test("tracks live subscriber presence per session", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    expect(registry.hasSubscribers("session-1")).toBeFalsy();

    const reader = registry.subscribe("session-1").getReader();
    await reader.read();
    expect(registry.hasSubscribers("session-1")).toBeTruthy();

    await reader.cancel();
    expect(registry.hasSubscribers("session-1")).toBeFalsy();
  });

  test("replays the latest retained extension signal to late and cursor subscribers and clears it on run end", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    const run = registry.registerRun(
      "run-1",
      agentOf("session-1"),
      producer.stream
    );
    const finished = run.whenFinished();

    registry.broadcastExtensionSignal("session-1", "ext.one", "ephemeral", {
      step: 1,
    });
    registry.broadcastExtensionSignal(
      "session-1",
      "builtin.run-progress",
      "run-progress",
      { revision: 1 },
      { retainForRun: true }
    );
    registry.broadcastExtensionSignal(
      "session-1",
      "builtin.run-progress",
      "run-progress",
      { revision: 2 },
      { retainForRun: true }
    );

    const lateEvents = await readEvents(registry.subscribe("session-1"), 3);
    expect(lateEvents.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "extension",
    ]);
    const readyEvent = lateEvents[0] as Extract<
      SessionStreamEvent<AgentToolSet>,
      { type: "ready" }
    >;
    const replayed = lateEvents[2] as Extract<
      SessionStreamEvent<AgentToolSet>,
      { type: "extension" }
    >;
    expect({
      pluginId: replayed.pluginId,
      kind: replayed.kind,
      payload: replayed.payload,
    }).toStrictEqual({
      pluginId: "builtin.run-progress",
      kind: "run-progress",
      payload: { revision: 2 },
    });

    const catchUp = await readEvents(
      registry.subscribe("session-1", {
        epoch: readyEvent.epoch,
        seq: replayed.seq - 1,
      }),
      3
    );
    expect(catchUp.map((event) => event.type)).toStrictEqual([
      "ready",
      "run.start",
      "extension",
    ]);

    const upToDateReader = registry
      .subscribe("session-1", { epoch: readyEvent.epoch, seq: replayed.seq })
      .getReader();
    const firstUpToDate = await upToDateReader.read();
    const secondUpToDate = await upToDateReader.read();
    expect([
      firstUpToDate.value?.type,
      secondUpToDate.value?.type,
    ]).toStrictEqual(["ready", "run.start"]);
    await expectNoMoreEvents(upToDateReader);

    producer.close();
    await finished;

    const afterEndReader = registry.subscribe("session-1").getReader();
    const afterEndReady = await afterEndReader.read();
    expect(afterEndReady.value?.type).toBe("ready");
    await expectNoMoreEvents(afterEndReader);
  });

  test("a non-retained signal for the same key clears its prior retained snapshot immediately during a live run", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    const run = registry.registerRun(
      "run-1",
      agentOf("session-1"),
      producer.stream
    );
    const finished = run.whenFinished();

    registry.broadcastExtensionSignal(
      "session-1",
      "builtin.run-progress",
      "run-progress",
      { phase: "active", revision: 1 },
      { retainForRun: true }
    );
    registry.broadcastExtensionSignal(
      "session-1",
      "builtin.run-progress",
      "run-progress",
      { phase: "settled", revision: 2 }
    );

    const lateReader = registry.subscribe("session-1").getReader();
    const first = await lateReader.read();
    const second = await lateReader.read();
    expect([first.value?.type, second.value?.type]).toStrictEqual([
      "ready",
      "run.start",
    ]);
    await expectNoMoreEvents(lateReader);

    producer.close();
    await finished;
  });

  test("retains different extension keys independently and clears only the matching key", async () => {
    const registry = new SessionEventRegistry<AgentToolSet>();
    const producer = source();
    const run = registry.registerRun(
      "run-1",
      agentOf("session-1"),
      producer.stream
    );
    const finished = run.whenFinished();

    registry.broadcastExtensionSignal(
      "session-1",
      "ext.one",
      "active",
      { value: 1 },
      { retainForRun: true }
    );
    registry.broadcastExtensionSignal(
      "session-1",
      "ext.two",
      "active",
      { value: 2 },
      { retainForRun: true }
    );
    registry.broadcastExtensionSignal("session-1", "ext.other", "active", {
      value: 3,
    });

    const firstLate = await readEvents(registry.subscribe("session-1"), 4);
    expect(
      firstLate
        .filter(
          (
            event
          ): event is Extract<
            SessionStreamEvent<AgentToolSet>,
            { type: "extension" }
          > => event.type === "extension"
        )
        .map(({ pluginId, kind, payload }) => ({ pluginId, kind, payload }))
    ).toStrictEqual([
      { pluginId: "ext.one", kind: "active", payload: { value: 1 } },
      { pluginId: "ext.two", kind: "active", payload: { value: 2 } },
    ]);

    registry.broadcastExtensionSignal(
      "session-1",
      "ext.one",
      "active",
      { value: 4 },
      { retainForRun: false }
    );
    const remaining = await readEvents(registry.subscribe("session-1"), 3);
    expect(
      remaining
        .filter(
          (
            event
          ): event is Extract<
            SessionStreamEvent<AgentToolSet>,
            { type: "extension" }
          > => event.type === "extension"
        )
        .map(({ pluginId, kind, payload }) => ({ pluginId, kind, payload }))
    ).toStrictEqual([
      { pluginId: "ext.two", kind: "active", payload: { value: 2 } },
    ]);

    producer.close();
    await finished;
  });
});
