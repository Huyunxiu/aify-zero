import type {
  BackgroundActivityEvent,
  BackgroundJobItem,
  BackgroundSubagentItem,
  JobOutputStreamEvent,
  SessionBackgroundActivities,
  SessionStreamEvent,
} from "@workspace/agent-client";
import { describe, expect, test, vi } from "vitest";

import { createSessionClient } from "../src/lib/session/session-client";
import type {
  BackgroundActivityTransport,
  SessionTransport,
} from "../src/lib/session/session-client";

const flush = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

const streamOf = () => {
  let controller!: ReadableStreamDefaultController<SessionStreamEvent<never>>;

  const stream = new ReadableStream<SessionStreamEvent<never>>({
    start(next) {
      controller = next;
    },
  });

  return {
    close: () => controller.close(),
    send: (event: SessionStreamEvent<never>) => controller.enqueue(event),
    stream,
  };
};

const snapshot = (
  overrides: Partial<SessionBackgroundActivities> = {}
): SessionBackgroundActivities => ({
  jobs: [],
  subagents: [],
  timers: [],
  ...overrides,
});

const jobItem = (
  id: string,
  status: "running" | "completed" = "running"
): BackgroundJobItem => ({
  id,
  kind: "bash",
  label: "pnpm build",
  outputBytes: 0,
  spillPaths: [],
  startedAt: 1000,
  status,
});

const activityJob = (id: string): BackgroundActivityEvent => ({
  action: "upsert",
  item: jobItem(id),
  kind: "job",
});

const waitingSubagent = (): BackgroundSubagentItem => ({
  createdAt: 1,
  description: "Destroy the record",
  name: "AGENT-1",
  pendingApprovals: [
    {
      approvalId: "approval-1",
      createdAt: 1,
      inputText: '{\n  "id": "record-1"\n}',
      stepId: "step-1",
      toolCallId: "call-1",
      toolName: "guard__destroy",
      turnId: "turn-1",
    },
  ],
  sessionId: "child-1",
  status: "wait_review",
  subagentType: "general",
  updatedAt: 2,
});

const activitySubagent = (): BackgroundActivityEvent => ({
  action: "upsert",
  item: waitingSubagent(),
  kind: "subagent",
});

const createTransport = (
  activities: BackgroundActivityTransport
): { events: ReturnType<typeof streamOf>; transport: SessionTransport } => {
  const events = streamOf();

  return {
    events,
    transport: {
      activities,
      loadTranscript: () =>
        Promise.resolve({ hasMore: false, items: [], subagentStatuses: {} }),
      loadTurnSteps: () => Promise.resolve({ hasMore: false, steps: [] }),
      openEvents: () => Promise.resolve(events.stream as never),
    },
  };
};

const createActivitiesApi = (
  overrides: Partial<BackgroundActivityTransport> = {}
): BackgroundActivityTransport => ({
  cancelTimer: vi.fn<BackgroundActivityTransport["cancelTimer"]>(() =>
    Promise.resolve({ canceled: true })
  ),
  killJob: vi.fn<BackgroundActivityTransport["killJob"]>(() =>
    Promise.resolve({ outcome: "requested" })
  ),
  list: vi.fn<BackgroundActivityTransport["list"]>(() =>
    Promise.resolve(snapshot())
  ),
  openJobOutput: vi.fn<BackgroundActivityTransport["openJobOutput"]>(() =>
    Promise.resolve(new ReadableStream<JobOutputStreamEvent>())
  ),
  respondSubagentApproval: vi.fn<
    BackgroundActivityTransport["respondSubagentApproval"]
  >(() => Promise.resolve({ status: "resumed" })),
  stopSubagent: vi.fn<BackgroundActivityTransport["stopSubagent"]>(() =>
    Promise.resolve({ stopped: true })
  ),
  ...overrides,
});

describe("background activity over the session client", () => {
  test("reads the aggregate snapshot when the stream is ready", async () => {
    const activities = createActivitiesApi({
      list: vi.fn<BackgroundActivityTransport["list"]>(() =>
        Promise.resolve(snapshot({ jobs: [jobItem("job-1")] }))
      ),
    });
    const { events, transport } = createTransport(activities);
    const client = createSessionClient({ id: "session-1", transport });

    client.start();
    await flush();
    events.send({ epoch: "epoch-1", seq: 0, type: "ready" });
    await flush();

    expect(activities.list).toHaveBeenCalledWith({ sessionId: "session-1" });
    expect(client.hasLoadedActivities()).toBeTruthy();
    expect(client.getActivities()?.jobs.map((item) => item.id)).toStrictEqual([
      "job-1",
    ]);

    client.destroy();
  });

  test("folds a live event without reading again", async () => {
    const activities = createActivitiesApi();
    const { events, transport } = createTransport(activities);
    const client = createSessionClient({ id: "session-1", transport });

    client.start();
    await flush();
    events.send({ epoch: "epoch-1", seq: 0, type: "ready" });
    await flush();

    events.send({
      activity: activityJob("job-1"),
      seq: 1,
      type: "activity",
    });
    await flush();

    expect(client.getActivities()?.jobs.map((item) => item.id)).toStrictEqual([
      "job-1",
    ]);
    expect(activities.list).toHaveBeenCalledOnce();

    client.destroy();
  });

  test("folds a live subagent event with the approvals it waits on", async () => {
    const activities = createActivitiesApi();
    const { events, transport } = createTransport(activities);
    const client = createSessionClient({ id: "session-1", transport });

    client.start();
    await flush();
    events.send({ epoch: "epoch-1", seq: 0, type: "ready" });
    await flush();
    events.send({ activity: activitySubagent(), seq: 1, type: "activity" });
    await flush();

    // Both approval surfaces read this one value, so the pending list travels
    // with the activity item and needs no second connection.
    expect(
      client.getActivities()?.subagents[0]?.pendingApprovals
    ).toStrictEqual([
      expect.objectContaining({
        approvalId: "approval-1",
        toolName: "guard__destroy",
      }),
    ]);

    client.destroy();
  });

  test("keeps an event that lands while the read is in flight", async () => {
    let resolveList!: (value: SessionBackgroundActivities) => void;
    const activities = createActivitiesApi({
      list: vi.fn<BackgroundActivityTransport["list"]>(
        () =>
          new Promise<SessionBackgroundActivities>((resolve) => {
            resolveList = resolve;
          })
      ),
    });
    const { events, transport } = createTransport(activities);
    const client = createSessionClient({ id: "session-1", transport });

    client.start();
    await flush();
    events.send({ epoch: "epoch-1", seq: 0, type: "ready" });
    await flush();

    events.send({ activity: activityJob("job-1"), seq: 1, type: "activity" });
    resolveList(snapshot());
    await flush();

    expect(client.getActivities()?.jobs.map((item) => item.id)).toStrictEqual([
      "job-1",
    ]);

    client.destroy();
  });

  test("a live event paints when the read failed", async () => {
    const activities = createActivitiesApi({
      list: vi.fn<BackgroundActivityTransport["list"]>(() =>
        Promise.reject(new Error("the read did not reach the server"))
      ),
    });
    const { events, transport } = createTransport(activities);
    const client = createSessionClient({ id: "session-1", transport });

    client.start();
    await flush();
    events.send({ epoch: "epoch-1", seq: 0, type: "ready" });
    await flush();

    expect(client.getActivities()).toBeUndefined();
    expect(client.hasLoadedActivities()).toBeTruthy();

    events.send({ activity: activityJob("job-1"), seq: 1, type: "activity" });
    await flush();

    expect(client.getActivities()?.jobs.map((item) => item.id)).toStrictEqual([
      "job-1",
    ]);

    client.destroy();
  });

  test("reads again when the stream sends a new ready", async () => {
    const activities = createActivitiesApi();
    const { events, transport } = createTransport(activities);
    const client = createSessionClient({ id: "session-1", transport });

    client.start();
    await flush();
    events.send({ epoch: "epoch-1", seq: 0, type: "ready" });
    await flush();
    events.send({ epoch: "epoch-1", seq: 4, type: "ready" });
    await flush();

    expect(activities.list).toHaveBeenCalledTimes(2);

    client.destroy();
  });

  test("a control reaches the server and reconciles the snapshot", async () => {
    const activities = createActivitiesApi();
    const { events, transport } = createTransport(activities);
    const client = createSessionClient({ id: "session-1", transport });

    client.start();
    await flush();
    events.send({ epoch: "epoch-1", seq: 0, type: "ready" });
    await flush();

    await expect(client.stopSubagent("child-1")).resolves.toStrictEqual({
      stopped: true,
    });
    await expect(client.killJob("job-1")).resolves.toStrictEqual({
      outcome: "requested",
    });
    await expect(client.cancelTimer("timer-1")).resolves.toStrictEqual({
      canceled: true,
    });
    await expect(
      client.respondSubagentApproval({
        approvalId: "approval-1",
        approved: true,
        subagentSessionId: "child-1",
      })
    ).resolves.toStrictEqual({ status: "resumed" });

    expect({
      cancelTimer: vi.mocked(activities.cancelTimer).mock.calls[0],
      killJob: vi.mocked(activities.killJob).mock.calls[0],
      reads: vi.mocked(activities.list).mock.calls.length,
      respondSubagentApproval: vi.mocked(activities.respondSubagentApproval)
        .mock.calls[0],
      stopSubagent: vi.mocked(activities.stopSubagent).mock.calls[0],
    }).toStrictEqual({
      cancelTimer: [{ sessionId: "session-1", timerId: "timer-1" }],
      killJob: [{ jobId: "job-1", sessionId: "session-1" }],
      reads: 5,
      respondSubagentApproval: [
        {
          approvals: [{ approvalId: "approval-1", approved: true }],
          sessionId: "session-1",
          subagentSessionId: "child-1",
        },
      ],
      stopSubagent: [{ sessionId: "session-1", subagentSessionId: "child-1" }],
    });

    client.destroy();
  });

  test("opens one job stream for the session that owns it", async () => {
    const activities = createActivitiesApi();
    const { transport } = createTransport(activities);
    const client = createSessionClient({ id: "session-1", transport });
    const controller = new AbortController();

    await client.openJobOutput({
      abortSignal: controller.signal,
      fromByte: 12,
      jobId: "job-1",
    });

    expect(activities.openJobOutput).toHaveBeenCalledWith({
      abortSignal: controller.signal,
      fromByte: 12,
      jobId: "job-1",
      sessionId: "session-1",
    });
  });

  test("a draft session reads nothing before its first send", async () => {
    const activities = createActivitiesApi();
    const { events, transport } = createTransport(activities);
    const client = createSessionClient({
      hydrate: false,
      id: "draft-1",
      transport,
    });

    client.start();
    await flush();
    events.send({ epoch: "epoch-1", seq: 0, type: "ready" });
    await flush();

    expect(activities.list).not.toHaveBeenCalled();

    client.destroy();
  });
});
