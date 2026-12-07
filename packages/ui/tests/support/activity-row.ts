import type { BackgroundSubagentItem } from "@workspace/agent-client";
import { vi } from "vitest";

import type { BackgroundActivityControls } from "../../src/blocks/background-activity/use-activity-actions";

const idle = vi.fn();

export const rowControls: BackgroundActivityControls = {
  pending: new Set(),
  stopSubagent: idle,
  respondSubagentApproval: () => Promise.resolve(false),
  killJob: idle,
  cancelTimer: idle,
};

export const subagentItem = (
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
