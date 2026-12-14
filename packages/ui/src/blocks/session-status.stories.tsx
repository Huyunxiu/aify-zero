import type { Meta, StoryObj } from "@storybook/react-vite";
import type { SessionStatus as SessionStatusValue } from "@workspace/agent-client";
import {
  SidebarMenuItem,
  SidebarMenuSubButton,
} from "@workspace/ui/components/sidebar";
import { useTranslation } from "react-i18next";
import { expect, within } from "storybook/test";

import { STATUS_LABEL_KEYS, SessionStatus } from "./session-status";

/**
 * The seven session states in the row that draws them.
 *
 * The row paints `text-sidebar-accent-foreground` on every direct `svg` child,
 * so this story is the surface where a lost mark colour shows. Each row carries
 * the word of its state, from the same key that the mark names itself with.
 */

/** The states in the order a session moves through them. */
const STATUSES = [
  "idle",
  "running",
  "wait_review",
  "done",
  "canceled",
  "timed-out",
  "error",
] as const satisfies readonly SessionStatusValue[];

/** The row that is active: the state that once drew no amber. */
const ACTIVE = "wait_review";

const Rows = () => {
  const { t } = useTranslation();

  return (
    <div className="w-64 bg-sidebar p-2">
      <ul className="flex flex-col gap-0.5">
        {STATUSES.map((status) => (
          <SidebarMenuItem key={status}>
            <SidebarMenuSubButton isActive={status === ACTIVE} render={<div />}>
              <SessionStatus status={status} />
              <span className="flex-1 truncate">
                {t(STATUS_LABEL_KEYS[status])}
              </span>
            </SidebarMenuSubButton>
          </SidebarMenuItem>
        ))}
      </ul>
    </div>
  );
};

const meta = {
  title: "Blocks/SessionStatus",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/** Every state in a sidebar row, at the size the sidebar draws it. */
export const InRows: Story = {
  render: () => (
    <div className="flex min-h-screen items-center justify-center p-8">
      <Rows />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    // One mark per state, and every mark has a name: `idle` draws nothing and
    // must not read as an empty box.
    const marks = await canvas.findAllByRole("img");

    await expect(marks).toHaveLength(STATUSES.length);

    for (const mark of marks) {
      await expect(mark).toHaveAccessibleName();
    }
  },
};
