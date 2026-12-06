import type { BackgroundSubagentItem } from "@workspace/agent-client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { SubagentActivityRow } from "../src/blocks/background-activity/activity-rows";
import type { BackgroundActivityControls } from "../src/blocks/background-activity/use-activity-actions";
import "../src/i18n";

vi.mock(import("../src/hooks/use-subagent-address"), () => ({
  useSubagentAddress: () => ({
    selectedSubagentSessionId: undefined,
    select: () => {},
    clear: () => {},
  }),
}));

const controls: BackgroundActivityControls = {
  pending: new Set(),
  stopSubagent: () => {},
  killJob: () => {},
  cancelTimer: () => {},
};

/** A settled run: no elapsed clock and no stop action to draw. */
const settled = (
  overrides: Partial<BackgroundSubagentItem> = {}
): BackgroundSubagentItem => ({
  sessionId: "child-1",
  name: "AGENT-1",
  subagentType: "explore",
  description: "Find the parser",
  status: "done",
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

const rowOf = (item: BackgroundSubagentItem) =>
  renderToStaticMarkup(createElement(SubagentActivityRow, { controls, item }));

describe("a subagent row", () => {
  test("names the Delegated Bot that did the work, not the built-in type", () => {
    const markup = rowOf(
      settled({
        delegateBot: { id: "bot-reviewer", name: "Reviewer", avatarPath: null },
      })
    );

    expect(markup).toContain(">Reviewer<");
    expect(markup).toContain('aria-label="Reviewer"');
    expect(markup).not.toContain("explore");
  });

  test("names the built-in type when no Delegated Bot ran", () => {
    const markup = rowOf(settled());

    expect(markup).toContain(">explore<");
    expect(markup).not.toContain("Reviewer");
  });
});
