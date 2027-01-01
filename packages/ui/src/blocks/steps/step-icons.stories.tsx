import type { Meta, StoryObj } from "@storybook/react-vite";

import { StepIcon } from "./step-icon";
import type { StepIconName } from "./step-icon";

/**
 * The icon every step view draws, in one list.
 *
 * It is a reference: a new step view checks its icon against its neighbours
 * here, instead of opening one file per step to compare them.
 */
const STEPS: {
  action: string;
  icon: StepIconName;
  uses: string;
}[] = [
  { action: "Read", icon: "read", uses: "tool-read-file" },
  { action: "Create", icon: "write", uses: "tool-write-file" },
  { action: "Edit", icon: "edit", uses: "tool-edit-file" },
  { action: "Delete", icon: "delete", uses: "tool-delete-file" },
  { action: "Glob", icon: "glob", uses: "tool-glob" },
  { action: "Grep", icon: "grep", uses: "tool-grep" },
  { action: "Fetch", icon: "fetch", uses: "tool-web-fetch" },
  {
    action: "Bash / PowerShell",
    icon: "shell",
    uses: "tool-bash · tool-powershell",
  },
  {
    action: "Jobs",
    icon: "jobs",
    uses: "tool-job-output · -list · -kill",
  },
  {
    action: "Memory",
    icon: "memory",
    uses: "tool-memory-* · transcript tools",
  },
  { action: "Load skill", icon: "skill", uses: "tool-load-skill" },
  { action: "Subagent", icon: "subagent", uses: "tool-create-subagent" },
  { action: "List bots", icon: "list", uses: "tool-list-bots" },
  { action: "Other tool", icon: "tool", uses: "every other tool call" },
  { action: "Reasoning", icon: "reasoning", uses: "reasoning" },
  { action: "Note", icon: "note", uses: "text" },
  { action: "Retry", icon: "retry", uses: "retry" },
  { action: "Compact", icon: "compact", uses: "compaction" },
  {
    action: "Questionnaire",
    icon: "questionnaire",
    uses: "tool-questionnaire",
  },
  {
    action: "Deliverable",
    icon: "deliverable",
    uses: "tool-present-deliverable",
  },
  { action: "Extension", icon: "extension", uses: "extension" },
];

const Cell = ({
  action,
  icon,
  uses,
}: {
  readonly action: string;
  readonly icon: StepIconName;
  readonly uses: string;
}) => (
  <div className="flex w-[22rem] min-w-0 items-center gap-3 rounded-lg border border-border bg-card p-3">
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground [&_svg]:size-4 [&_svg]:shrink-0">
      <StepIcon name={icon} />
    </span>
    <div className="flex min-w-0 flex-col">
      <span className="truncate font-medium text-sm">{action}</span>
      <span className="truncate font-mono text-muted-foreground text-xs">
        {icon}
      </span>
      <span className="truncate font-mono text-muted-foreground/70 text-xs">
        {uses}
      </span>
    </div>
  </div>
);

const meta = {
  title: "Blocks/StepIcons",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/** Every step icon at its row size, with the word the row uses. */
export const All: Story = {
  render: () => (
    <div className="flex flex-wrap gap-3 bg-background p-8">
      {STEPS.map((step) => (
        <Cell key={`${step.action}-${step.icon}`} {...step} />
      ))}
    </div>
  ),
};
