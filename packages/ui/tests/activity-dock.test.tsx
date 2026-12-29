import type {
  BackgroundJobItem,
  BackgroundSubagentItem,
  BackgroundTimerItem,
  RunProgressSnapshot,
} from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
  ActivityDock,
  SubagentRow,
} from "../src/blocks/background-activity/activity-dock";
import { BackgroundActivityProvider } from "../src/blocks/background-activity/context";
import type { BackgroundActivityValue } from "../src/blocks/background-activity/context";
import "../src/i18n";
import { groupBackgroundActivitiesByKind } from "../src/lib/session/background-activity";
import { rowControls, subagentItem } from "./support/activity-row";
import { delegatedBot } from "./support/delegated-bot";
import { emptyJobOutput } from "./support/session-composer-fixtures";

/**
 * A row on its own.
 *
 * The row takes its selection callback as a prop and reads no router, so this
 * render needs no mock: a router read would fail here instead of passing
 * behind a mock.
 */
const rowOf = (item: BackgroundSubagentItem) =>
  renderToStaticMarkup(
    <SubagentRow
      controls={rowControls}
      item={item}
      onOpened={() => {}}
      onSelect={() => {}}
    />
  );

describe("a dock subagent row", () => {
  test("names the Delegated Bot instead of the built-in type", () => {
    const markup = rowOf(
      subagentItem({
        status: "running",
        delegateBot: delegatedBot,
      })
    );

    expect(markup).toContain(">Reviewer<");
    expect(markup).toContain('aria-label="Reviewer"');
    expect(markup).not.toContain(">explore<");
  });

  test("names the built-in type when no Delegated Bot ran", () => {
    const markup = rowOf(subagentItem({ status: "running" }));

    expect(markup).toContain(">explore<");
  });
});

/** The dock over one snapshot; it reads the value from the session provider. */
const dockOf = (
  subagents: BackgroundSubagentItem[],
  runProgress?: RunProgressSnapshot,
  extras?: {
    readonly jobs?: BackgroundJobItem[];
    readonly timers?: BackgroundTimerItem[];
  }
) => {
  const jobs = extras?.jobs ?? [];
  const timers = extras?.timers ?? [];
  const value: BackgroundActivityValue = {
    activities: { jobs, subagents, timers },
    ...(runProgress === undefined ? {} : { runProgress }),
    controls: rowControls,
    counts: {
      active: jobs.length + subagents.length + timers.length,
      jobs: jobs.length,
      subagents: subagents.length,
      timers: timers.length,
    },
    groups: groupBackgroundActivitiesByKind({ jobs, subagents, timers }),
    loaded: true,
    openJobOutput: () => Promise.resolve(emptyJobOutput()),
    openPanel: () => {},
    refresh: () => {},
    selectSubagent: () => {},
  };

  return renderToStaticMarkup(
    <BackgroundActivityProvider value={value}>
      <ActivityDock />
    </BackgroundActivityProvider>
  );
};

describe("the dock subagent chip", () => {
  test("marks a child that waits for a decision, in words as well as colour", () => {
    const markup = dockOf([subagentItem({ status: "wait_review" })]);

    // The claim is that a reader who cannot see the colour still learns it.
    expect(markup).toContain("waiting for approval");
  });

  test("stays quiet while every child runs on its own", () => {
    const markup = dockOf([subagentItem({ status: "running" })]);

    expect(markup).not.toContain("waiting for approval");
  });
});

const activeProgress: RunProgressSnapshot = {
  phase: "active",
  summary: "Running tests",
  completed: 3,
  total: 6,
  source: "model",
  revision: 3,
  updatedAt: 1000,
  items: [
    { id: "1", label: "Read code", status: "done" },
    { id: "2", label: "Running tests", status: "in_progress" },
  ],
};

describe("the dock Run Progress bar", () => {
  test("renders Run Progress alone without exposing the background panel button", () => {
    const markup = dockOf([], activeProgress);

    expect(markup).toContain('data-part="run-progress"');
    expect(markup).toContain("3/6");
    expect(markup).toContain("Running tests");
    expect(markup).not.toContain("Open in panel");
  });

  test("renders nothing when Run Progress is settled and no background activity runs", () => {
    const markup = dockOf([], { ...activeProgress, phase: "settled" });

    expect(markup).toBe("");
  });

  test("coexists cleanly with active subagent chips", () => {
    const markup = dockOf(
      [subagentItem({ status: "running" })],
      activeProgress
    );

    expect(markup).toContain('data-part="run-progress"');
    expect(markup).toContain("1 subagent");
    expect(markup).toContain("Open in panel");
  });

  test("keeps Run Progress beside active job and timer chips", () => {
    const markup = dockOf([], activeProgress, {
      jobs: [
        {
          id: "job-1",
          kind: "bash",
          label: "pnpm test",
          outputBytes: 0,
          spillPaths: [],
          startedAt: 1000,
          status: "running",
        },
      ],
      timers: [
        {
          id: "timer-1",
          note: "Check the build",
          dueAt: Date.now() + 300_000,
          createdAt: 1000,
        },
      ],
    });

    expect({
      progress: markup.includes('data-part="run-progress"'),
      job: markup.includes('aria-label="pnpm test"'),
      timer: markup.includes('aria-label="1 timer"'),
      panel: markup.includes('aria-label="Open in panel"'),
    }).toStrictEqual({
      progress: true,
      job: true,
      timer: true,
      panel: true,
    });
  });
});
