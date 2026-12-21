import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  EyeIcon,
  FilePenIcon,
  FilePlusIcon,
  FolderSearchIcon,
  GlobeIcon,
  ListChecksIcon,
  Minimize2Icon,
  RotateCwIcon,
  SearchIcon,
  SparklesIcon,
  SquareActivityIcon,
  SquareTerminalIcon,
  TextIcon,
  Trash2Icon,
  WrenchIcon,
} from "@workspace/ui/icons";
import type { ReactNode } from "react";

/**
 * The icon every step view draws, in one list.
 *
 * It is a reference: a new step view checks its icon against its neighbours
 * here, instead of opening one file per step to compare them.
 */
const STEPS: {
  action: string;
  icon: ReactNode;
  name: string;
  uses: string;
}[] = [
  { action: "Read", icon: <EyeIcon />, name: "Eye", uses: "tool-read-file" },
  {
    action: "Create",
    icon: <FilePlusIcon />,
    name: "FilePlus",
    uses: "tool-write-file",
  },
  {
    action: "Edit",
    icon: <FilePenIcon />,
    name: "FilePen",
    uses: "tool-edit-file",
  },
  {
    action: "Delete",
    icon: <Trash2Icon />,
    name: "Trash2",
    uses: "tool-delete-file",
  },
  {
    action: "Glob",
    icon: <FolderSearchIcon />,
    name: "FolderSearch",
    uses: "tool-glob",
  },
  { action: "Grep", icon: <SearchIcon />, name: "Search", uses: "tool-grep" },
  {
    action: "Fetch",
    icon: <GlobeIcon />,
    name: "Globe",
    uses: "tool-web-fetch",
  },
  {
    action: "Bash / PowerShell",
    icon: <SquareTerminalIcon />,
    name: "SquareTerminal",
    uses: "tool-bash · tool-powershell",
  },
  {
    action: "Jobs",
    icon: <SquareActivityIcon />,
    name: "SquareActivity",
    uses: "tool-job-output · -list · -kill",
  },
  {
    action: "Memory",
    icon: <BookOpenIcon />,
    name: "BookOpen",
    uses: "tool-memory-* · transcript tools",
  },
  {
    action: "Load skill",
    icon: <SparklesIcon />,
    name: "Sparkles",
    uses: "tool-load-skill",
  },
  {
    action: "Subagent",
    icon: <BotIcon />,
    name: "Bot",
    uses: "tool-create-subagent",
  },
  {
    action: "Other tool",
    icon: <WrenchIcon />,
    name: "Wrench",
    uses: "every other tool call",
  },
  {
    action: "Reasoning",
    icon: <BrainIcon />,
    name: "Brain",
    uses: "reasoning",
  },
  { action: "Note", icon: <TextIcon />, name: "Text", uses: "text" },
  { action: "Retry", icon: <RotateCwIcon />, name: "RotateCw", uses: "retry" },
  {
    action: "Compact",
    icon: <Minimize2Icon />,
    name: "Minimize2",
    uses: "compaction",
  },
  {
    action: "Questionnaire",
    icon: <ListChecksIcon />,
    name: "ListChecks",
    uses: "tool-questionnaire",
  },
];

const Cell = ({
  action,
  icon,
  name,
  uses,
}: {
  readonly action: string;
  readonly icon: ReactNode;
  readonly name: string;
  readonly uses: string;
}) => (
  <div className="flex w-[22rem] min-w-0 items-center gap-3 rounded-lg border border-border bg-card p-3">
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground [&_svg]:size-4 [&_svg]:shrink-0">
      {icon}
    </span>
    <div className="flex min-w-0 flex-col">
      <span className="truncate font-medium text-sm">{action}</span>
      <span className="truncate font-mono text-muted-foreground text-xs">
        {name}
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
        <Cell key={`${step.action}-${step.name}`} {...step} />
      ))}
    </div>
  ),
};
