import type { AgentToolSet, JobHandle, JobOutcome } from "@workspace/agent";
import { JOB_NOTICE_INBOX_KIND } from "@workspace/agent-client";
import type { SessionStreamEvent } from "@workspace/agent-client";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";
import {
  assistantStep,
  assistantTurn,
  userTurn,
} from "./helpers/compaction-fixtures";

let server: TestServer;
const SESSION_ID = "s-activities-main";
const FOREIGN_SESSION_ID = "s-activities-other";
const NOTICE_SESSION_ID = "s-activities-notice";

// A notice needs the payload the session last ran with; this enqueue records it.
const armNoticeDelivery = async (sessionId: string): Promise<void> => {
  await server.runtime.agentRunner.enqueue({
    sessionId,
    turn: userTurn(`u-arm-${sessionId}`, "arm the notice path"),
    model: { providerId: "p", modelId: "m" },
  });
};

// Bounds are not ownership: an owned job means a rejection can only come from validation.
const startOwnedCompletedJob = (jobs: TestServer["runtime"]["jobs"]): string =>
  jobs.start({
    kind: "bash",
    label: "owned",
    owner: SESSION_ID,
    run: () => ({
      cancel: () => {},
      done: Promise.resolve({ status: "completed" }),
    }),
  });

async function collectNextActivity(
  iterator: AsyncIterator<SessionStreamEvent<AgentToolSet>>,
  predicate: (
    event: Extract<SessionStreamEvent<AgentToolSet>, { type: "activity" }>
  ) => boolean
): Promise<Extract<SessionStreamEvent<AgentToolSet>, { type: "activity" }>> {
  while (true) {
    const next = await iterator.next();
    if (next.done) {
      throw new Error("session event stream closed unexpectedly");
    }
    if (next.value.type === "activity" && predicate(next.value)) {
      return next.value;
    }
  }
}

describe("session background activity API", () => {
  beforeAll(async () => {
    server = await createTestServer("session-activities-");
    const { store } = server.runtime;

    await store.saveSession({
      id: SESSION_ID,
      title: "main session",
      metadata: {},
      projectId: null,
    });
    await store.saveSession({
      id: FOREIGN_SESSION_ID,
      title: "foreign session",
      metadata: {},
      projectId: null,
    });
    await store.saveSession({
      id: NOTICE_SESSION_ID,
      title: "notice session",
      metadata: {},
      projectId: null,
    });
    await store.saveTurn(
      {
        id: "u1",
        sessionId: SESSION_ID,
        type: "user",
        metadata: {},
        parentId: null,
        createdAt: new Date(1),
        content: userTurn("u1", "start"),
      },
      { head: false }
    );
    await store.saveTurn(
      {
        id: "a1",
        sessionId: SESSION_ID,
        type: "assistant",
        metadata: {},
        parentId: "u1",
        createdAt: new Date(2),
        content: assistantTurn("a1", [assistantStep("s1", { text: "ok" })]),
      },
      { head: true }
    );

    await armNoticeDelivery(NOTICE_SESSION_ID);
  });

  afterAll(async () => {
    await server?.close();
  });

  test("lists subagents, jobs, and timers for one session and returns empty on brand-new or forked sessions", async () => {
    const { store, jobs } = server.runtime;

    await store.saveSession({
      id: "sub-child-1",
      title: "child 1",
      metadata: { subagentType: "research" },
      kind: "subagent",
      parentSessionId: SESSION_ID,
      parentToolCallId: "tc-sub-1",
      subagentName: "AGENT-1",
      projectId: null,
    });
    await store.setActiveStream("sub-child-1", "stream-sub-1", {
      recordActivity: false,
    });
    await store.insertTimer({
      sessionId: SESSION_ID,
      toolCallId: "tc-timer-1",
      note: "check build",
      dueAt: Date.now() + 60_000,
      recurrence: null,
      payload: { model: { providerId: "p", modelId: "m" } },
    });

    const jobId = jobs.start({
      kind: "bash",
      label: "npm test",
      owner: SESSION_ID,
      run: () => ({
        cancel: () => {},
        done: Promise.resolve({ status: "completed" }),
      }),
    });

    const listed = await server.client.session.listSessionActivities({
      sessionId: SESSION_ID,
    });
    expect(listed.subagents.map((item) => item.sessionId)).toStrictEqual([
      "sub-child-1",
    ]);
    expect(listed.jobs.some((item) => item.id === jobId)).toBeTruthy();
    expect(listed.timers).toHaveLength(1);

    const forked = await server.client.session.forkSession({
      sessionId: SESSION_ID,
      turnId: "a1",
    });
    const forkActivities = await server.client.session.listSessionActivities({
      sessionId: forked.sessionId,
    });
    expect(forkActivities).toStrictEqual({
      subagents: [],
      jobs: [],
      timers: [],
    });

    const unpersisted = await server.client.session.listSessionActivities({
      sessionId: "not-created-yet",
    });
    expect(unpersisted).toStrictEqual({
      subagents: [],
      jobs: [],
      timers: [],
    });
  });

  test("silently stops stale subagents, kills running jobs, and cancels timers while emitting live events", async () => {
    const { store, jobs, agentRunner } = server.runtime;
    await armNoticeDelivery(SESSION_ID);
    expect(agentRunner.notices.canDeliver(SESSION_ID)).toBeTruthy();

    const events = await server.client.session.streamSessionEvents({
      sessionId: SESSION_ID,
    });
    const iterator = events[Symbol.asyncIterator]();

    try {
      let handle!: JobHandle;
      let finishJob!: (outcome: JobOutcome) => void;
      const jobId = jobs.start({
        kind: "bash",
        label: "watch server",
        owner: SESSION_ID,
        run: (h) => {
          handle = h;
          return {
            cancel: (reason) => finishJob({ status: "killed", detail: reason }),
            done: new Promise<JobOutcome>((resolve) => {
              finishJob = resolve;
            }),
          };
        },
      });
      handle.append("booting...\n", { channel: "stdout" });

      const registeredPromise = collectNextActivity(
        iterator,
        (event) =>
          event.activity.kind === "job" &&
          event.activity.action === "upsert" &&
          event.activity.item.id === jobId &&
          event.activity.item.status === "running"
      );
      await registeredPromise;

      const killedPromise = collectNextActivity(
        iterator,
        (event) =>
          event.activity.kind === "job" &&
          event.activity.action === "upsert" &&
          event.activity.item.id === jobId &&
          event.activity.item.status === "killed"
      );
      const killResult = await server.client.session.killSessionJob({
        sessionId: SESSION_ID,
        jobId,
      });
      expect(killResult).toStrictEqual({ outcome: "requested" });
      await killedPromise;

      const stoppedSub = await server.client.session.stopSessionSubagent({
        sessionId: SESSION_ID,
        subagentSessionId: "sub-child-1",
      });
      expect(stoppedSub).toStrictEqual({ stopped: true });

      const timer = await store.insertTimer({
        sessionId: SESSION_ID,
        toolCallId: "tc-timer-cancel",
        note: "to cancel",
        dueAt: Date.now() + 90_000,
        recurrence: null,
        payload: { model: { providerId: "p", modelId: "m" } },
      });
      const timerRemovedPromise = collectNextActivity(
        iterator,
        (event) =>
          event.activity.kind === "timer" &&
          event.activity.action === "removed" &&
          event.activity.id === timer.id
      );
      const cancelResult = await server.client.session.cancelSessionTimer({
        sessionId: SESSION_ID,
        timerId: timer.id,
      });
      expect(cancelResult).toStrictEqual({ canceled: true });
      await timerRemovedPromise;

      const inboxAfterKill = await store.listInboxItems(SESSION_ID);
      expect(
        inboxAfterKill.filter((item) => item.kind === JOB_NOTICE_INBOX_KIND)
      ).toStrictEqual([]);
    } finally {
      await iterator.return?.();
    }
  });

  test("a job that settles on its own queues a completion notice", async () => {
    const { store, jobs, agentRunner } = server.runtime;
    expect(agentRunner.notices.canDeliver(NOTICE_SESSION_ID)).toBeTruthy();

    jobs.start({
      kind: "bash",
      label: "finishes on its own",
      owner: NOTICE_SESSION_ID,
      run: () => ({
        cancel: () => {},
        done: Promise.resolve({ status: "completed", result: "ok" }),
      }),
    });

    await vi.waitFor(async () => {
      const inbox = await store.listInboxItems(NOTICE_SESSION_ID);
      expect(
        inbox.filter((item) => item.kind === JOB_NOTICE_INBOX_KIND)
      ).toHaveLength(1);
    });
  });

  test("streams job output via SSE with fromByte offset and terminal result", async () => {
    const { jobs } = server.runtime;
    let handle!: JobHandle;
    let finishJob!: (outcome: JobOutcome) => void;
    const jobId = jobs.start({
      kind: "bash",
      label: "stream output",
      owner: SESSION_ID,
      run: (h) => {
        handle = h;
        return {
          cancel: () => finishJob({ status: "killed" }),
          done: new Promise<JobOutcome>((resolve) => {
            finishJob = resolve;
          }),
        };
      },
    });
    handle.append("skip\n", { channel: "stdout" });

    const outputEvents = await server.client.session.streamJobOutput({
      sessionId: SESSION_ID,
      jobId,
      fromByte: 5,
    });
    const iterator = outputEvents[Symbol.asyncIterator]();

    handle.append("live-line\n", { channel: "stderr" });
    finishJob({ status: "completed", result: "all good" });

    const received = [];
    while (true) {
      const next = await iterator.next();
      if (next.done) {
        break;
      }
      received.push(next.value);
    }

    const texts = received
      .filter((item) => item.type === "chunks")
      .flatMap((item) => item.chunks.map((chunk) => chunk.text));
    expect(texts).toStrictEqual(["live-line\n"]);
    expect(received.at(-1)).toMatchObject({
      type: "done",
      result: "all good",
      job: { id: jobId, status: "completed" },
    });
  });

  test("enforces ownership boundaries and rejects soft-deleted sessions", async () => {
    const { jobs } = server.runtime;
    const foreignJobId = jobs.start({
      kind: "bash",
      label: "foreign",
      owner: FOREIGN_SESSION_ID,
      run: () => ({
        cancel: () => {},
        done: Promise.resolve({ status: "completed" }),
      }),
    });

    await expect(
      server.client.session.killSessionJob({
        sessionId: SESSION_ID,
        jobId: foreignJobId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(
      server.client.session.streamJobOutput({
        sessionId: SESSION_ID,
        jobId: foreignJobId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(
      server.client.session.stopSessionSubagent({
        sessionId: FOREIGN_SESSION_ID,
        subagentSessionId: "sub-child-1",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    const unownedJobId = jobs.start({
      kind: "bash",
      label: "unowned",
      run: () => ({
        cancel: () => {},
        done: Promise.resolve({ status: "completed" }),
      }),
    });

    await expect(
      server.client.session.killSessionJob({
        sessionId: SESSION_ID,
        jobId: unownedJobId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(
      server.client.session.streamJobOutput({
        sessionId: SESSION_ID,
        jobId: unownedJobId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("rejects a job output offset past the safe integer range", async () => {
    const { jobs } = server.runtime;
    const ownedJobId = startOwnedCompletedJob(jobs);

    await expect(
      server.client.session.streamJobOutput({
        sessionId: SESSION_ID,
        jobId: ownedJobId,
        fromByte: Number.MAX_SAFE_INTEGER + 1,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  test("rejects a negative or fractional job output offset", async () => {
    const { jobs } = server.runtime;
    const ownedJobId = startOwnedCompletedJob(jobs);

    await expect(
      server.client.session.streamJobOutput({
        sessionId: SESSION_ID,
        jobId: ownedJobId,
        fromByte: -1,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      server.client.session.streamJobOutput({
        sessionId: SESSION_ID,
        jobId: ownedJobId,
        fromByte: 1.5,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  test("rejects soft-deleted sessions across activity endpoints", async () => {
    await server.client.session.deleteSession({
      sessionId: FOREIGN_SESSION_ID,
    });

    await expect(
      server.client.session.listSessionActivities({
        sessionId: FOREIGN_SESSION_ID,
      })
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });

    await expect(
      server.client.session.cancelSessionTimer({
        sessionId: FOREIGN_SESSION_ID,
        timerId: "t-missing",
      })
    ).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  });
});
