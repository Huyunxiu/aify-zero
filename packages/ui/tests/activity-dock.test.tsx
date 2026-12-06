import type { BackgroundSubagentItem } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { SubagentRow } from "../src/blocks/background-activity/activity-dock";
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

const running = (
  overrides: Partial<BackgroundSubagentItem> = {}
): BackgroundSubagentItem => ({
  sessionId: "child-1",
  name: "AGENT-1",
  subagentType: "explore",
  description: "Find the parser",
  status: "running",
  createdAt: 1,
  updatedAt: 2,
  ...overrides,
});

const rowOf = (item: BackgroundSubagentItem) =>
  renderToStaticMarkup(
    <SubagentRow controls={controls} item={item} onOpened={() => {}} />
  );

describe("a dock subagent row", () => {
  test("names the Delegated Bot instead of the built-in type", () => {
    const markup = rowOf(
      running({
        delegateBot: { id: "bot-reviewer", name: "Reviewer", avatarPath: null },
      })
    );

    expect(markup).toContain(">Reviewer<");
    expect(markup).toContain('aria-label="Reviewer"');
    expect(markup).not.toContain(">explore<");
  });

  test("names the built-in type when no Delegated Bot ran", () => {
    const markup = rowOf(running());

    expect(markup).toContain(">explore<");
  });
});
