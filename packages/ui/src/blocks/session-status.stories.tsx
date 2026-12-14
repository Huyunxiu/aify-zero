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
 * The seven session statuses in the row that draws them.
 *
 * The row paints a colour on every direct `svg` child, so a mark can lose its
 * colour here. Each row carries the word of its status.
 */

/** Every status, in the order that the label keys declare. */
const STATUSES = Object.keys(STATUS_LABEL_KEYS) as SessionStatusValue[];

/** The status that the active row draws. */
const ACTIVE_STATUS = "wait_review";

const Rows = () => {
  const { t } = useTranslation();

  return (
    <div className="w-64 bg-sidebar p-2">
      <ul className="flex flex-col gap-0.5">
        {STATUSES.map((status) => (
          <SidebarMenuItem key={status}>
            <SidebarMenuSubButton
              className="w-full"
              isActive={status === ACTIVE_STATUS}
              render={<button type="button" />}
            >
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

/** Every status in a sidebar row, at the size the sidebar draws it. */
export const InRows: Story = {
  render: () => (
    <div className="flex min-h-screen items-center justify-center p-8">
      <Rows />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);

    // One mark per status, and every mark has a name: `idle` draws nothing, so
    // it must not read as an empty box.
    const marks = await canvas.findAllByRole("img");

    await expect(marks).toHaveLength(STATUSES.length);

    for (const mark of marks) {
      await expect(mark).toHaveAccessibleName();
    }
  },
};
