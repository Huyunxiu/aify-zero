import type {
  BackgroundActivityEvent,
  BackgroundJobItem,
  BackgroundSubagentItem,
  BackgroundTimerItem,
  SessionBackgroundActivities,
} from "@workspace/agent-client";
import { describe, expect, test } from "vitest";

import {
  applyBackgroundActivityEvent,
  backgroundActivityCounts,
  emptyBackgroundActivities,
  groupBackgroundActivitiesByKind,
  isActiveJobStatus,
  isActiveSubagentStatus,
  listActiveActivities,
} from "../src/lib/background-activity";

const job = (
  overrides: Partial<BackgroundJobItem> = {}
): BackgroundJobItem => ({
  id: "job-1",
  kind: "bash",
  label: "pnpm build",
  outputBytes: 0,
  spillPaths: [],
  startedAt: 1000,
  status: "running",
  ...overrides,
});

const subagent = (
  overrides: Partial<BackgroundSubagentItem> = {}
): BackgroundSubagentItem => ({
  createdAt: 500,
  description: "Find the parser",
  name: "Explore the parser",
  sessionId: "child-1",
  status: "running",
  subagentType: "general",
  updatedAt: 900,
  ...overrides,
});

const timer = (
  overrides: Partial<BackgroundTimerItem> = {}
): BackgroundTimerItem => ({
  createdAt: 400,
  dueAt: 5000,
  id: "timer-1",
  kind: "follow-up",
  note: "Check the build",
  recurrence: null,
  ...overrides,
});

const snapshot = (
  overrides: Partial<SessionBackgroundActivities> = {}
): SessionBackgroundActivities => ({
  jobs: [],
  subagents: [],
  timers: [],
  ...overrides,
});

describe("one background activity event", () => {
  test("an upsert replaces the unit with the same id in place", () => {
    const before = snapshot({
      jobs: [job(), job({ id: "job-2", startedAt: 2000 })],
    });

    const after = applyBackgroundActivityEvent(before, {
      action: "upsert",
      item: job({ status: "completed" }),
      kind: "job",
    });

    expect(after.jobs.map((item) => item.id)).toStrictEqual(["job-1", "job-2"]);
    expect(after.jobs[0]?.status).toBe("completed");
  });

  test("an upsert appends a unit the snapshot does not hold", () => {
    const after = applyBackgroundActivityEvent(snapshot(), {
      action: "upsert",
      item: subagent(),
      kind: "subagent",
    });

    expect(after.subagents).toStrictEqual([subagent()]);
  });

  test("a removal drops the unit and keeps the others", () => {
    const after = applyBackgroundActivityEvent(
      snapshot({ timers: [timer(), timer({ id: "timer-2" })] }),
      { action: "removed", id: "timer-1", kind: "timer" }
    );

    expect(after.timers.map((item) => item.id)).toStrictEqual(["timer-2"]);
  });

  test("a removal of an absent unit changes nothing", () => {
    const before = snapshot({ jobs: [job()] });

    expect(
      applyBackgroundActivityEvent(before, {
        action: "removed",
        id: "job-9",
        kind: "job",
      }).jobs
    ).toStrictEqual(before.jobs);
  });

  test("an unknown event keeps the snapshot as it stands", () => {
    const before = snapshot({ jobs: [job()] });
    const unknown = {
      action: "upsert",
      item: job({ id: "job-2" }),
      kind: "webhook",
    } as unknown as BackgroundActivityEvent;

    expect(applyBackgroundActivityEvent(before, unknown)).toBe(before);
  });
});

describe("background activity selectors", () => {
  test("a subagent waits for review while it is held", () => {
    expect(isActiveSubagentStatus("wait_review")).toBeTruthy();
    expect(isActiveSubagentStatus("running")).toBeTruthy();
    expect(isActiveSubagentStatus("done")).toBeFalsy();
  });

  test("a job stops being active once it settles", () => {
    expect(isActiveJobStatus("running")).toBeTruthy();
    expect(isActiveJobStatus("stopping")).toBeTruthy();
    expect(isActiveJobStatus("killed")).toBeFalsy();
  });

  test("counts only the units with a live effect", () => {
    const counts = backgroundActivityCounts(
      snapshot({
        jobs: [job(), job({ id: "job-2", status: "completed" })],
        subagents: [
          subagent(),
          subagent({ sessionId: "child-2", status: "error" }),
        ],
        timers: [timer(), timer({ id: "timer-2" })],
      })
    );

    expect(counts).toStrictEqual({
      active: 4,
      jobs: 1,
      subagents: 1,
      timers: 2,
    });
  });

  test("active work is ordered by kind, then newest first", () => {
    const active = listActiveActivities(
      snapshot({
        jobs: [
          job({ id: "job-old", startedAt: 100 }),
          job({ id: "job-new", startedAt: 900 }),
        ],
        subagents: [subagent()],
        timers: [
          timer({ dueAt: 9000, id: "timer-late" }),
          timer({ dueAt: 6000, id: "timer-soon" }),
        ],
      })
    );

    expect(active.map((entry) => entry.kind)).toStrictEqual([
      "subagent",
      "job",
      "job",
      "timer",
      "timer",
    ]);
    expect(active.map((entry) => entry.item)).toStrictEqual([
      subagent(),
      job({ id: "job-new", startedAt: 900 }),
      job({ id: "job-old", startedAt: 100 }),
      timer({ dueAt: 6000, id: "timer-soon" }),
      timer({ dueAt: 9000, id: "timer-late" }),
    ]);
  });

  test("a kind keeps its settled units, with the active ones first", () => {
    const groups = groupBackgroundActivitiesByKind(
      snapshot({
        jobs: [job({ status: "killed" }), job({ id: "job-2" })],
        subagents: [subagent({ status: "done" })],
        timers: [timer()],
      })
    );

    expect(groups.subagents.map((entry) => entry.item.status)).toStrictEqual([
      "done",
    ]);
    expect(groups.jobs.map((entry) => entry.item.id)).toStrictEqual([
      "job-2",
      "job-1",
    ]);
    expect(groups.timers).toHaveLength(1);
  });

  test("an empty snapshot has nothing to group", () => {
    expect(emptyBackgroundActivities()).toStrictEqual(snapshot());
    expect(backgroundActivityCounts(snapshot()).active).toBe(0);
  });
});
