// @vitest-environment happy-dom

import type {
  AgentToolSet,
  AgentUserTurn,
  SessionStreamEvent,
  TranscriptPage,
} from "@workspace/agent-client";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { useConversationSession } from "../src/hooks/use-agent-session";
import { useReadMark } from "../src/hooks/use-read-mark";
import { createSessionClient } from "../src/lib/session/session-client";
import type {
  InboxTransport,
  SessionClient,
  SessionTransport,
  SessionWriteTransport,
} from "../src/lib/session/session-client";
import type * as OrpcModule from "../src/lib/transport/orpc";

const mocks = vi.hoisted(() => ({
  markSessionRead: vi.fn<(input: { sessionId: string }) => Promise<unknown>>(),
}));

vi.mock(
  import("../src/lib/transport/orpc"),
  () =>
    ({
      client: {
        session: { markSessionRead: mocks.markSessionRead },
      },
      queryClient: {
        invalidateQueries: vi.fn<(input: unknown) => Promise<void>>(),
      },
    }) as unknown as typeof OrpcModule
);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const MODEL = { modelId: "test-model", providerId: "test" };

const userTurn = (id: string): AgentUserTurn => ({
  content: [
    {
      content: [
        {
          createdAt: 1,
          text: "Hello",
          type: "text",
        },
      ],
      createdAt: 1,
      id: `${id}-step`,
      status: "done",
      type: "user",
    },
  ],
  createdAt: 1,
  id,
  status: "done",
  type: "user",
});

const createEvents = () => {
  let controller!: ReadableStreamDefaultController<
    SessionStreamEvent<AgentToolSet>
  >;
  const stream = new ReadableStream<SessionStreamEvent<AgentToolSet>>({
    start(next) {
      controller = next;
    },
  });

  return {
    stream,
    send: (event: SessionStreamEvent<AgentToolSet>) => {
      controller.enqueue(event);
    },
  };
};

const readTransport = (
  events: ReturnType<typeof createEvents>
): SessionTransport => ({
  loadTranscript: () =>
    Promise.resolve<TranscriptPage>({
      hasMore: false,
      items: [],
      subagentStatuses: {},
    }),
  loadTurnSteps: () => Promise.resolve({ hasMore: false, steps: [] }),
  openEvents: () => Promise.resolve(events.stream),
});

const ReadMarkProbe = ({ client }: { client: SessionClient }) => {
  const { hydrated, runEnded, status } = useConversationSession(client);

  useReadMark({
    covered: false,
    hydrated,
    refresh: async () => {},
    runEnded,
    sessionId: "session-1",
    status,
  });

  return null;
};

const mountedRoots: Root[] = [];
const clients: SessionClient[] = [];

const mountProbe = (client: SessionClient): void => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.push(root);

  act(() => {
    root.render(<ReadMarkProbe client={client} />);
  });
};

const settleUi = async (): Promise<void> => {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
};

const waitForUi = async (condition: () => void): Promise<void> => {
  let lastError: unknown;

  for (let attempt = 0; attempt < 80; attempt += 1) {
    await settleUi();

    try {
      condition();
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`UI condition did not pass: ${String(lastError)}`);
};

describe("Read Mark wiring", () => {
  beforeEach(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    mocks.markSessionRead.mockReset();
    mocks.markSessionRead.mockResolvedValue(undefined);
  });

  afterEach(() => {
    for (const root of mountedRoots) {
      act(() => {
        root.unmount();
      });
    }
    mountedRoots.length = 0;

    for (const client of clients) {
      client.destroy();
    }
    clients.length = 0;
    document.body.replaceChildren();
  });

  test("marks a session read after a failed Run ends", async () => {
    const events = createEvents();
    const client = createSessionClient({
      hydrate: false,
      id: "session-1",
      throttleMs: 0,
      transport: readTransport(events),
    });
    clients.push(client);
    client.start();
    await settleUi();
    mountProbe(client);
    await waitForUi(() => expect(mocks.markSessionRead).toHaveBeenCalledOnce());
    mocks.markSessionRead.mockClear();

    act(() => {
      events.send({ seq: 1, streamId: "run-1", type: "run.start" });
      events.send({
        failure: "model exploded",
        seq: 2,
        streamId: "run-1",
        type: "run.end",
      });
    });

    await waitForUi(() =>
      expect(mocks.markSessionRead).toHaveBeenCalledWith({
        sessionId: "session-1",
      })
    );
    expect(client.getStatus()).toBe("error");
    expect(client.hasRunEnded()).toBeTruthy();
  });

  test("does not mark a session read after a hydration failure", async () => {
    const client = createSessionClient({
      id: "session-1",
      transport: {
        ...readTransport(createEvents()),
        loadTranscript: () => Promise.reject(new Error("turns unavailable")),
        openEvents: () => Promise.resolve(undefined),
      },
    });
    clients.push(client);
    client.start();
    mountProbe(client);

    await waitForUi(() => {
      expect(client.isHydrated()).toBeTruthy();
      expect(client.getStatus()).toBe("error");
    });
    await settleUi();

    expect(client.hasRunEnded()).toBeFalsy();
    expect(mocks.markSessionRead).not.toHaveBeenCalled();
  });

  test("does not mark a session read when a send fails", async () => {
    const events = createEvents();
    const inbox: InboxTransport = {
      cancel: () => Promise.resolve(),
      clear: () => Promise.resolve(),
      enqueue: () => Promise.reject(new Error("unused")),
      list: () => Promise.resolve([]),
    };
    const write: SessionWriteTransport = {
      continueInterrupted: () => Promise.resolve(),
      inbox,
      resume: () => Promise.resolve(),
      send: () => Promise.reject(new Error("send failed")),
      stop: () => Promise.resolve(),
    };
    const client = createSessionClient({
      hydrate: false,
      id: "session-1",
      throttleMs: 0,
      transport: { ...readTransport(events), write },
    });
    clients.push(client);
    client.start();
    await settleUi();
    mountProbe(client);
    await waitForUi(() => expect(mocks.markSessionRead).toHaveBeenCalledOnce());
    mocks.markSessionRead.mockClear();

    await act(async () => {
      await expect(
        client.submit({
          payload: { model: MODEL },
          turn: userTurn("u1"),
        })
      ).rejects.toThrow("send failed");
    });
    await settleUi();

    expect(client.getStatus()).toBe("error");
    expect(client.hasRunEnded()).toBeFalsy();
    expect(mocks.markSessionRead).not.toHaveBeenCalled();
  });
});
