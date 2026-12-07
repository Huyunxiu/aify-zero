import type { BackgroundSubagentItem } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
  ActivityDock,
  SubagentRow,
} from "../src/blocks/background-activity/activity-dock";
import { BackgroundActivityProvider } from "../src/blocks/background-activity/context";
import type { BackgroundActivityValue } from "../src/blocks/background-activity/context";
import "../src/i18n";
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
const dockOf = (subagents: BackgroundSubagentItem[]) => {
  const value: BackgroundActivityValue = {
    activities: { jobs: [], subagents, timers: [] },
    controls: rowControls,
    counts: {
      active: subagents.length,
      jobs: 0,
      subagents: subagents.length,
      timers: 0,
    },
    groups: { jobs: [], subagents: [], timers: [] },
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
