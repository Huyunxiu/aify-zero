import type { Meta, StoryObj } from "@storybook/react-vite";
import type { RunProgressSnapshot } from "@workspace/agent-client";
import { expect, userEvent, within } from "storybook/test";

import { sampleRunProgress } from "../../../.storybook/fixtures/session";
import { RunProgressBar } from "./run-progress-bar";

const modelSnapshot: RunProgressSnapshot = {
  phase: "active",
  summary: "Running integration tests",
  completed: 3,
  total: 6,
  source: "model",
  revision: 4,
  updatedAt: Date.now(),
  items: [
    { id: "1", label: "Inspect extension lifecycle", status: "done" },
    { id: "2", label: "Wire retained session signals", status: "done" },
    { id: "3", label: "Implement RunProgressExtension", status: "done" },
    { id: "4", label: "Running integration tests", status: "in_progress" },
    { id: "5", label: "Verify Background Dock UI", status: "pending" },
    { id: "6", label: "Review themes and i18n", status: "pending" },
  ],
};

const withFailureSnapshot: RunProgressSnapshot = {
  phase: "active",
  summary: "Retrying typecheck after fixing import",
  completed: 2,
  total: 4,
  source: "model",
  revision: 2,
  updatedAt: Date.now(),
  items: [
    { id: "1", label: "Inspect module graph", status: "done" },
    { id: "2", label: "Initial typecheck failed on import", status: "failed" },
    { id: "3", label: "Fix import path", status: "done" },
    {
      id: "4",
      label: "Retrying typecheck after fixing import",
      status: "in_progress",
    },
  ],
};

const worstCaseSnapshot: RunProgressSnapshot = {
  phase: "active",
  summary:
    "Refactoring packages/ui/src/blocks/background-activity/run-progress-bar.tsx with very long descriptive summary text that must truncate cleanly",
  completed: 12,
  total: 24,
  source: "model",
  revision: 12,
  updatedAt: Date.now(),
  items: [
    {
      id: "1",
      label:
        "Inspect packages/agent/src/extensions/builtin/very-deeply-nested-directory/run-progress-sidecar-implementation.ts",
      status: "done",
    },
    {
      id: "2",
      label:
        "Update packages/server/src/session/host-assembly.ts and verify zero prompt cache regression across all themes",
      status: "in_progress",
    },
    {
      id: "3",
      label: "Verification failed on previous run due to transient timeout",
      status: "failed",
    },
    {
      id: "4",
      label: "Run full end-to-end suite in narrow and desktop viewports",
      status: "pending",
    },
  ],
};

const meta = {
  title: "Blocks/RunProgressBar",
  component: RunProgressBar,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div className="mx-auto w-full max-w-2xl">
        <Story />
      </div>
    ),
  ],
  args: {
    progress: modelSnapshot,
    defaultExpanded: false,
  },
} satisfies Meta<typeof RunProgressBar>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Default collapsed single-line progress bar. */
export const Collapsed: Story = {};

/** Expanded view showing done, in-progress, and pending items. */
export const Expanded: Story = {
  args: {
    defaultExpanded: true,
  },
};

/** Zero-token rule fallback snapshot, localized by active language. */
export const RuleFallback: Story = {
  args: {
    progress: sampleRunProgress(),
    defaultExpanded: true,
  },
};

/** Includes a failed phase alongside completed and active phases. */
export const WithFailure: Story = {
  args: {
    progress: withFailureSnapshot,
    defaultExpanded: true,
  },
};

/** Long labels in a constrained width must truncate cleanly. */
export const WorstCase: Story = {
  args: {
    progress: worstCaseSnapshot,
    defaultExpanded: true,
  },
};

/** Interactive toggle between collapsed and expanded states. */
export const ToggleDetails: Story = {
  play: async ({ canvasElement }) => {
    const progressElement = canvasElement.querySelector<HTMLElement>(
      '[data-part="run-progress"]'
    );
    if (progressElement === null) {
      throw new Error("RunProgressBar story did not render");
    }
    const progress = within(progressElement);
    const toggle = progress.getByRole("button");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(progress.getByRole("list")).toBeVisible();
  },
};
