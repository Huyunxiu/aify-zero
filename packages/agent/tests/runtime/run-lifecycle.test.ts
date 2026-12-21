import type { AgentStreamEvent, AgentTurn } from "@workspace/agent-client";
import { describe, expect, test, vi } from "vitest";

import type { Agent } from "../../src/agents";
import { RunLifecycle } from "../../src/runtime/run-lifecycle";
import { SessionEventRegistry } from "../../src/session-events";
import type { SessionEndStatus } from "../../src/storage/types";
import type { AgentToolSet } from "../../src/types";

type OnFinish = (
  status: SessionEndStatus,
  turn: AgentTurn<AgentToolSet> | undefined
) => Promise<void>;

type AfterSettle = (input: {
  status: SessionEndStatus;
  turn: AgentTurn<AgentToolSet> | undefined;
}) => void;

const closedStream = () =>
  new ReadableStream<AgentStreamEvent<AgentToolSet>>({
    start(controller) {
      controller.close();
    },
  });

const setup = () => {
  const store = {
    startRun: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    endRun: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    setActiveStream: vi.fn<() => Promise<number>>(() => Promise.resolve(1)),
    clearActiveStream: vi.fn<() => Promise<number>>(() => Promise.resolve(1)),
  };
  const registry = new SessionEventRegistry<AgentToolSet>();
  const dispose = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const agent = { sessionId: "s1", dispose } as unknown as Agent;
  const warn = vi.fn<(message: string, error?: unknown) => void>();

  return {
    agent,
    dispose,
    registry,
    store,
    warn,
    lifecycle: new RunLifecycle({ store, registry, warn }),
  };
};

const baseInput = (agent: Agent) => ({
  sessionId: "s1",
  runId: "run-1",
  agent,
  trigger: "inbox" as const,
  at: 1,
  marker: "after-register" as const,
  recordActivity: true,
});

describe(RunLifecycle, () => {
  test("clears the active stream marker when recording the run end fails", async () => {
    const { agent, lifecycle, store } = setup();
    store.endRun.mockRejectedValue(new Error("db busy"));
    const afterSettle = vi.fn<AfterSettle>();
    let finish!: OnFinish;

    await lifecycle.launch({
      ...baseInput(agent),
      stream: (onFinish) => {
        finish = onFinish;
        return Promise.resolve(closedStream());
      },
      afterSettle,
    });
    await finish("done", undefined);

    expect(store.clearActiveStream).toHaveBeenCalledWith(
      "s1",
      "run-1",
      "done",
      { recordActivity: true }
    );
    expect(afterSettle).toHaveBeenCalledWith({
      status: "done",
      turn: undefined,
    });
  });

  test("records the end when releasing the run handle throws", async () => {
    const { agent, lifecycle, registry, store } = setup();
    const afterSettle = vi.fn<AfterSettle>();
    let finish!: OnFinish;
    let close!: () => void;
    const stream = new ReadableStream<AgentStreamEvent<AgentToolSet>>({
      start(controller) {
        close = () => {
          controller.close();
        };
      },
    });

    await lifecycle.launch({
      ...baseInput(agent),
      stream: (onFinish) => {
        finish = onFinish;
        return Promise.resolve(stream);
      },
      afterSettle,
    });

    const release = vi
      .spyOn(registry, "finishRun")
      .mockRejectedValueOnce(new Error("finish failed"));
    await finish("done", undefined);

    expect(store.endRun).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "done" })
    );
    expect(store.clearActiveStream).toHaveBeenCalledWith(
      "s1",
      "run-1",
      "done",
      { recordActivity: true }
    );
    expect(afterSettle).toHaveBeenCalledWith({
      status: "done",
      turn: undefined,
    });

    release.mockRestore();
    close();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  test("settles the run when clearing the active stream marker throws", async () => {
    const { agent, lifecycle, store } = setup();
    store.clearActiveStream.mockRejectedValue(new Error("clear failed"));
    const afterSettle = vi.fn<AfterSettle>();
    let finish!: OnFinish;

    await lifecycle.launch({
      ...baseInput(agent),
      stream: (onFinish) => {
        finish = onFinish;
        return Promise.resolve(closedStream());
      },
      afterSettle,
    });
    await finish("done", undefined);

    expect(store.endRun).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "done" })
    );
    expect(store.clearActiveStream).toHaveBeenCalledWith(
      "s1",
      "run-1",
      "done",
      { recordActivity: true }
    );
    expect(afterSettle).toHaveBeenCalledWith({
      status: "done",
      turn: undefined,
    });
  });

  test("rolls back a registered run when work after registration fails", async () => {
    const { agent, lifecycle, registry, store } = setup();
    const afterSettle = vi.fn<AfterSettle>();
    let finish!: OnFinish;
    let close!: () => void;
    const stream = new ReadableStream<AgentStreamEvent<AgentToolSet>>({
      start(controller) {
        close = () => {
          controller.close();
        };
      },
    });

    await expect(
      lifecycle.launch({
        ...baseInput(agent),
        stream: (onFinish) => {
          finish = onFinish;
          return Promise.resolve(stream);
        },
        afterRegister: () => Promise.reject(new Error("after failed")),
        afterSettle,
      })
    ).rejects.toThrow("after failed");

    await finish("done", undefined);
    expect({
      ended: store.endRun.mock.calls.length,
      settled: afterSettle.mock.calls.length,
      live: registry.liveRun("s1"),
    }).toStrictEqual({ ended: 1, settled: 0, live: undefined });

    close();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });

  test("waits for the after-register marker before settlement begins", async () => {
    const { agent, lifecycle, store } = setup();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let releaseMark!: () => void;
    const markGate = new Promise<void>((resolve) => {
      releaseMark = resolve;
    });
    let activeMarker: string | undefined;
    store.setActiveStream.mockImplementation(async () => {
      markStarted();
      await markGate;
      activeMarker = "run-1";
      return 1;
    });
    store.clearActiveStream.mockImplementation(() => {
      activeMarker = undefined;
      return Promise.resolve(1);
    });

    let finish!: OnFinish;
    const launching = lifecycle.launch({
      ...baseInput(agent),
      stream: (onFinish) => {
        finish = onFinish;
        return Promise.resolve(closedStream());
      },
    });
    await started;
    const finishing = finish("done", undefined);
    releaseMark();
    await launching;
    await finishing;

    expect(activeMarker).toBeUndefined();
  });

  test("finishes rollback cleanup when disposing the agent rejects", async () => {
    const { agent, dispose, lifecycle, store, warn } = setup();
    dispose.mockRejectedValue(new Error("dispose failed"));
    const onStartError = vi.fn<(error: unknown) => void>();
    const afterStartError = vi.fn<(error: unknown) => void>();

    await expect(
      lifecycle.launch({
        ...baseInput(agent),
        marker: "before-stream",
        stream: () => Promise.reject(new Error("no stream")),
        onStartError,
        afterStartError,
      })
    ).rejects.toThrow("no stream");

    expect([
      onStartError.mock.calls.length,
      afterStartError.mock.calls.length,
    ]).toStrictEqual([1, 1]);
    expect(store.endRun).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "failed", failure: "no stream" })
    );
    expect(store.clearActiveStream).toHaveBeenCalledWith(
      "s1",
      "run-1",
      "error",
      { recordActivity: true }
    );
    expect(warn).toHaveBeenCalledWith(
      "[runner] failed to dispose the agent after a failed start",
      expect.any(Error)
    );
  });

  test("settles a stream that rejects after onFinish without an unhandled rejection", async () => {
    const { agent, lifecycle, store } = setup();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    const afterSettle = vi.fn<AfterSettle>();
    process.on("unhandledRejection", onUnhandled);

    try {
      await expect(
        lifecycle.launch({
          ...baseInput(agent),
          marker: "before-stream",
          stream: (onFinish) => {
            void onFinish("done", undefined);
            return Promise.reject(new Error("no stream"));
          },
          afterSettle,
        })
      ).rejects.toThrow("no stream");

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
      expect(unhandled).toStrictEqual([]);
      expect(afterSettle).not.toHaveBeenCalled();
      expect(store.endRun).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ outcome: "failed" })
      );
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
