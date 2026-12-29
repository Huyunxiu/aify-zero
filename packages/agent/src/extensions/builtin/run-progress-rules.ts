import type {
  RunProgressItem,
  RunProgressItemStatus,
  RunProgressRule,
  RunProgressRuleCategory,
  RunProgressSnapshot,
} from "@workspace/agent-client";

import type { TurnEndEvent } from "../../hooks-manager";

export type ToolActionSkeleton = {
  readonly toolName: string;
  readonly target?: string;
  readonly outcome: "result" | "error" | "denied";
};

type ProgressScheduleWindow = {
  readonly stepInterval: number;
  readonly timeIntervalMs: number;
};

/** Default minimum assistant steps before Run Progress activates (ADR-0093). */
export const DEFAULT_MIN_PROGRESS_STEPS = 4;

export const DEFAULT_MIN_MODEL_COOLDOWN_MS = 10_000;

export const MAX_RECENT_SKELETONS = 12;

const MAX_PROGRESS_ITEMS = 6;

const MAX_TARGET_LENGTH = 60;

const TEST_COMMAND_PATTERN =
  /\b(?:vitest|jest|pytest|playwright|mocha|ava|cargo\s+test|go\s+test|vp\s+(?:test|check|run\s+(?:ready|verify|verify:changed|e2e))|npm\s+test|pnpm\s+test|yarn\s+test|bun\s+test)\b/i;

const PATH_KEYS = new Set([
  "path",
  "file_path",
  "filePath",
  "directory",
  "dir",
]);

const TARGET_KEY_ORDER = [
  "path",
  "file_path",
  "filePath",
  "directory",
  "dir",
  "pattern",
  "query",
  "url",
  "command",
  "description",
  "name",
  "skill",
  "topic",
] as const;

const EXPLORE_TOOLS = new Set([
  "read-file",
  "read_file",
  "list-dir",
  "list_dir",
  "glob",
  "grep",
  "search-files",
  "find-files",
  "search-transcripts",
  "read-transcript",
  "memory-list",
  "memory-read",
  "tool-search",
  "load-skill",
]);

const EDIT_TOOLS = new Set([
  "edit-file",
  "edit_file",
  "write-file",
  "write_file",
  "create-file",
  "delete-file",
  "apply-patch",
  "memory-write",
  "memory-edit",
  "memory-delete",
]);

const COMMAND_TOOLS = new Set([
  "bash",
  "powershell",
  "shell",
  "run-command",
  "job-start",
  "job-wait",
  "job-output",
  "job-kill",
]);

const WEB_TOOLS = new Set(["web-search", "web-fetch", "fetch-url"]);

const SUBAGENT_TOOLS = new Set([
  "create-subagent",
  "send-message",
  "list-agents",
  "stop-agent",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function foldSingleLine(text: string, maxLength: number): string {
  const folded = text.replace(/\s+/gu, " ").trim();
  if (folded.length <= maxLength) {
    return folded;
  }
  return `${folded.slice(0, maxLength - 1).trimEnd()}…`;
}

function compactPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/gu, "/").trim();
  const segments = normalized
    .split("/")
    .filter((segment) => segment.length > 0);
  if (segments.length <= 2) {
    return foldSingleLine(normalized, MAX_TARGET_LENGTH);
  }
  return foldSingleLine(segments.slice(-2).join("/"), MAX_TARGET_LENGTH);
}

export function extractToolTarget(input: unknown): string | undefined {
  if (!isRecord(input)) {
    return undefined;
  }
  for (const key of TARGET_KEY_ORDER) {
    const raw = input[key];
    if (typeof raw !== "string") {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      continue;
    }
    return PATH_KEYS.has(key)
      ? compactPath(trimmed)
      : foldSingleLine(trimmed, MAX_TARGET_LENGTH);
  }
  return undefined;
}

function classifyToolAction(
  toolName: string,
  target?: string
): RunProgressRuleCategory {
  const lower = toolName.toLowerCase();
  if (COMMAND_TOOLS.has(lower) || lower.startsWith("job-")) {
    return target !== undefined && TEST_COMMAND_PATTERN.test(target)
      ? "test"
      : "command";
  }
  if (SUBAGENT_TOOLS.has(lower)) {
    return "subagent";
  }
  if (WEB_TOOLS.has(lower)) {
    return "web";
  }
  if (EXPLORE_TOOLS.has(lower)) {
    return "explore";
  }
  if (EDIT_TOOLS.has(lower)) {
    return "edit";
  }
  if (lower.includes("subagent") || lower.endsWith("-agent")) {
    return "subagent";
  }
  if (lower.startsWith("web-")) {
    return "web";
  }
  if (
    lower.startsWith("read-") ||
    lower.startsWith("list-") ||
    lower.startsWith("search-") ||
    lower.startsWith("find-") ||
    lower.startsWith("get-")
  ) {
    return "explore";
  }
  if (
    lower.startsWith("edit-") ||
    lower.startsWith("write-") ||
    lower.startsWith("create-") ||
    lower.startsWith("update-") ||
    lower.startsWith("delete-")
  ) {
    return "edit";
  }
  return "tool";
}

/**
 * Plain English wire fallback labels for non-UI consumers; `packages/ui`
 * localizes rule items from `item.rule` using its i18n dictionary.
 */
const RULE_LABEL_BUILDERS: Record<
  RunProgressRuleCategory,
  (target?: string) => string
> = {
  explore: (target) =>
    target ? `Inspecting ${target}` : "Inspecting workspace",
  edit: (target) => (target ? `Editing ${target}` : "Editing files"),
  test: () => "Running tests",
  command: (target) => (target ? `Running ${target}` : "Running command"),
  web: (target) => (target ? `Searching ${target}` : "Searching web"),
  subagent: (target) =>
    target ? `Coordinating ${target}` : "Coordinating subagent",
  tool: (target) => (target ? `Using ${target}` : "Running tool"),
};

function ruleLabel(rule: RunProgressRule): string {
  return RULE_LABEL_BUILDERS[rule.category](rule.target);
}

/** ADR-0093 adaptive throttle window. */
function adaptiveProgressWindow(
  assistantSteps: number
): ProgressScheduleWindow {
  if (assistantSteps <= 20) {
    return { stepInterval: 4, timeIntervalMs: 15_000 };
  }
  if (assistantSteps <= 60) {
    return { stepInterval: 8, timeIntervalMs: 30_000 };
  }
  return { stepInterval: 20, timeIntervalMs: 60_000 };
}

export function shouldTriggerProgressUpdate(input: {
  readonly assistantSteps: number;
  readonly minSteps: number;
  readonly lastUpdatedStep: number;
  readonly lastUpdatedAt: number | undefined;
  readonly hasNewActivity: boolean;
  readonly now: number;
}): boolean {
  if (input.assistantSteps < input.minSteps) {
    return false;
  }
  if (input.lastUpdatedStep === 0 || input.lastUpdatedAt === undefined) {
    return true;
  }
  if (!input.hasNewActivity) {
    return false;
  }
  const window = adaptiveProgressWindow(input.assistantSteps);
  const stepsDelta = input.assistantSteps - input.lastUpdatedStep;
  const elapsedMs = input.now - input.lastUpdatedAt;
  return (
    stepsDelta >= window.stepInterval || elapsedMs >= window.timeIntervalMs
  );
}

export function deriveRuleProgressSnapshot(input: {
  readonly skeletons: readonly ToolActionSkeleton[];
  readonly revision: number;
  readonly updatedAt: number;
}): RunProgressSnapshot {
  const ordered = new Map<
    string,
    {
      id: string;
      rule: RunProgressRule;
      outcome: ToolActionSkeleton["outcome"];
    }
  >();

  for (const skeleton of input.skeletons) {
    const category = classifyToolAction(skeleton.toolName, skeleton.target);
    const target =
      category === "test"
        ? undefined
        : category === "tool"
          ? (skeleton.target ?? skeleton.toolName)
          : skeleton.target;
    const rule: RunProgressRule =
      target === undefined ? { category } : { category, target };
    const id = target === undefined ? category : `${category}:${target}`;
    ordered.delete(id);
    ordered.set(id, { id, rule, outcome: skeleton.outcome });
  }

  const visible = [...ordered.values()].slice(-MAX_PROGRESS_ITEMS);
  if (visible.length === 0) {
    const fallbackRule: RunProgressRule = { category: "tool" };
    return {
      phase: "active",
      summary: ruleLabel(fallbackRule),
      summaryRule: fallbackRule,
      completed: 0,
      total: 1,
      items: [
        {
          id: "tool:working",
          label: ruleLabel(fallbackRule),
          status: "in_progress",
          rule: fallbackRule,
        },
      ],
      source: "rules",
      revision: input.revision,
      updatedAt: input.updatedAt,
    };
  }

  const items: RunProgressItem[] = visible.map((entry, index) => {
    const isLast = index === visible.length - 1;
    let status: RunProgressItemStatus;
    if (entry.outcome === "error" || entry.outcome === "denied") {
      status = "failed";
    } else if (isLast) {
      status = "in_progress";
    } else {
      status = "done";
    }
    return {
      id: entry.id,
      label: ruleLabel(entry.rule),
      status,
      rule: entry.rule,
    };
  });

  const latest = visible.at(-1)!;
  const completed = items.filter((item) => item.status === "done").length;

  return {
    phase: "active",
    summary: ruleLabel(latest.rule),
    summaryRule: latest.rule,
    completed,
    total: items.length,
    items,
    source: "rules",
    revision: input.revision,
    updatedAt: input.updatedAt,
  };
}

export function settleProgressSnapshot(
  previous: RunProgressSnapshot,
  input: {
    readonly revision: number;
    readonly updatedAt: number;
    readonly endStatus?: TurnEndEvent["status"];
  }
): RunProgressSnapshot {
  const items: RunProgressItem[] = previous.items.map((item) => {
    if (item.status === "done" || item.status === "failed") {
      return item;
    }
    if (input.endStatus === "done") {
      return { ...item, status: "done" };
    }
    if (input.endStatus === "error") {
      return item.status === "in_progress"
        ? { ...item, status: "failed" }
        : item;
    }
    return item.status === "in_progress"
      ? { ...item, status: "pending" }
      : item;
  });

  const completed = items.filter((item) => item.status === "done").length;
  return {
    ...previous,
    phase: "settled",
    completed,
    total: items.length,
    items,
    revision: input.revision,
    updatedAt: input.updatedAt,
  };
}
