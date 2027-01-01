import {
  BookOpenIcon,
  BotIcon,
  BrainIcon,
  EyeIcon,
  FilePenIcon,
  FilePlusIcon,
  FolderSearchIcon,
  GlobeIcon,
  LayersIcon,
  ListChecksIcon,
  ListIcon,
  Minimize2Icon,
  PuzzleIcon,
  RotateCwIcon,
  SearchIcon,
  SparklesIcon,
  SquareActivityIcon,
  SquareTerminalIcon,
  TextIcon,
  Trash2Icon,
  WrenchIcon,
} from "@workspace/ui/icons";

import type { IconComponent } from "../../icons/icon";

/** The icon names that step views and the Trace View share. */
export type StepIconName =
  | "compact"
  | "delete"
  | "deliverable"
  | "edit"
  | "extension"
  | "fetch"
  | "glob"
  | "grep"
  | "jobs"
  | "list"
  | "memory"
  | "note"
  | "questionnaire"
  | "read"
  | "reasoning"
  | "retry"
  | "shell"
  | "skill"
  | "subagent"
  | "tool"
  | "write";

const STEP_ICONS: Record<StepIconName, IconComponent> = {
  compact: Minimize2Icon,
  delete: Trash2Icon,
  deliverable: LayersIcon,
  edit: FilePenIcon,
  extension: PuzzleIcon,
  fetch: GlobeIcon,
  glob: FolderSearchIcon,
  grep: SearchIcon,
  jobs: SquareActivityIcon,
  list: ListIcon,
  memory: BookOpenIcon,
  note: TextIcon,
  questionnaire: ListChecksIcon,
  read: EyeIcon,
  reasoning: BrainIcon,
  retry: RotateCwIcon,
  shell: SquareTerminalIcon,
  skill: SparklesIcon,
  subagent: BotIcon,
  tool: WrenchIcon,
  write: FilePlusIcon,
};

/** The icon for one step or Trace span concept. */
export function StepIcon({
  className,
  name,
}: {
  readonly className?: string;
  readonly name: StepIconName;
}) {
  const Icon = STEP_ICONS[name];

  return <Icon aria-hidden="true" className={className} />;
}

const TOOL_ICON_NAMES: Readonly<Record<string, StepIconName>> = {
  bash: "shell",
  "create-subagent": "subagent",
  "delete-file": "delete",
  "edit-file": "edit",
  glob: "glob",
  grep: "grep",
  "job-kill": "jobs",
  "job-list": "jobs",
  "job-output": "jobs",
  "list-bots": "list",
  "load-skill": "skill",
  "memory-delete": "memory",
  "memory-edit": "memory",
  "memory-list": "memory",
  "memory-read": "memory",
  "memory-write": "memory",
  "present-deliverable": "deliverable",
  powershell: "shell",
  questionnaire: "questionnaire",
  "read-file": "read",
  "read-transcript": "memory",
  "search-transcripts": "memory",
  "web-fetch": "fetch",
  "write-file": "write",
};

/** The icon name for a tool call, with the generic tool as the fallback. */
export function stepIconForTool(toolName: string): StepIconName {
  const name = toolName.startsWith("tool-")
    ? toolName.slice("tool-".length)
    : toolName;

  return TOOL_ICON_NAMES[name] ?? "tool";
}
