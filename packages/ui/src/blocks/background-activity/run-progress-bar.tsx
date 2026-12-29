/**
 * Collapsible single-line Run Progress bar inside the Background Dock (ADR-0093).
 *
 * Shows a compact ratio and active summary by default, expands on click to list
 * each derived item with accessible status words, and unmounts automatically
 * when the Run settles.
 */
import type {
  RunProgressItemStatus,
  RunProgressRule,
  RunProgressRuleCategory,
  RunProgressSnapshot,
} from "@workspace/agent-client";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  Loader2Icon,
} from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { cn } from "../../lib/utils";

const STATUS_CONFIG = {
  done: {
    labelKey: "runProgress.status.done",
    textClass: "text-muted-foreground line-through",
  },
  in_progress: {
    labelKey: "runProgress.status.in_progress",
    textClass: "font-medium text-foreground",
  },
  failed: {
    labelKey: "runProgress.status.failed",
    textClass: "text-destructive",
  },
  pending: {
    labelKey: "runProgress.status.pending",
    textClass: "text-muted-foreground",
  },
} as const satisfies Record<
  RunProgressItemStatus,
  { readonly labelKey: string; readonly textClass: string }
>;

const RULE_GENERIC_KEYS = {
  explore: "runProgress.rules.explore",
  edit: "runProgress.rules.edit",
  test: "runProgress.rules.test",
  command: "runProgress.rules.command",
  web: "runProgress.rules.web",
  subagent: "runProgress.rules.subagent",
  tool: "runProgress.rules.tool",
} as const satisfies Record<RunProgressRuleCategory, string>;

const RULE_TARGET_KEYS = {
  explore: "runProgress.rules.exploreTarget",
  edit: "runProgress.rules.editTarget",
  test: "runProgress.rules.test",
  command: "runProgress.rules.commandTarget",
  web: "runProgress.rules.webTarget",
  subagent: "runProgress.rules.subagentTarget",
  tool: "runProgress.rules.toolTarget",
} as const satisfies Record<RunProgressRuleCategory, string>;

function ProgressItemMark({
  status,
}: {
  readonly status: RunProgressItemStatus;
}) {
  if (status === "done") {
    return (
      <CircleCheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />
    );
  }
  if (status === "in_progress") {
    return (
      <Loader2Icon
        aria-hidden
        className="size-3.5 shrink-0 animate-spin text-info motion-reduce:animate-none"
      />
    );
  }
  if (status === "failed") {
    return (
      <CircleAlertIcon
        aria-hidden
        className="size-3.5 shrink-0 text-destructive"
      />
    );
  }
  return (
    <ClockIcon
      aria-hidden
      className="size-3.5 shrink-0 text-muted-foreground"
    />
  );
}

export type RunProgressBarProps = {
  readonly progress: RunProgressSnapshot;
  /** Initial expanded state; defaults to collapsed single-line view. */
  readonly defaultExpanded?: boolean;
};

export function RunProgressBar({
  progress,
  defaultExpanded = false,
}: RunProgressBarProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = React.useState(defaultExpanded);
  const listId = React.useId();

  const resolveText = (label: string, rule?: RunProgressRule): string => {
    if (rule === undefined) {
      return label;
    }
    if (rule.target !== undefined) {
      return t(RULE_TARGET_KEYS[rule.category], { target: rule.target });
    }
    return t(RULE_GENERIC_KEYS[rule.category]);
  };

  const summaryText = resolveText(progress.summary, progress.summaryRule);
  const ratio =
    progress.total > 0
      ? Math.min(100, Math.max(0, (progress.completed / progress.total) * 100))
      : 0;

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-part="run-progress">
      {expanded ? (
        <div className="rounded-lg border border-border/70 bg-card px-2.5 py-2 shadow-2xs">
          <ul
            aria-label={t("runProgress.label")}
            className="flex max-h-48 flex-col gap-1 overflow-y-auto"
            id={listId}
          >
            {progress.items.map((item) => {
              const itemText = resolveText(item.label, item.rule);
              const statusConfig = STATUS_CONFIG[item.status];
              return (
                <li
                  className="flex min-w-0 items-center gap-2 text-xs"
                  key={item.id}
                >
                  <ProgressItemMark status={item.status} />
                  <span className="sr-only">{t(statusConfig.labelKey)}</span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      statusConfig.textClass
                    )}
                    title={itemText}
                  >
                    {itemText}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <button
        aria-controls={expanded ? listId : undefined}
        aria-expanded={expanded}
        className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border/70 bg-muted/50 px-2.5 text-left text-muted-foreground text-xs transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent [@media(hover:hover)_and_(pointer:fine)]:hover:text-accent-foreground motion-reduce:transition-none"
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        <span className="sr-only">{t("runProgress.label")}: </span>
        <Loader2Icon
          aria-hidden
          className="size-3.5 shrink-0 animate-spin text-info motion-reduce:animate-none"
        />
        <span className="shrink-0 font-medium text-foreground tabular-nums">
          {progress.completed}/{progress.total}
        </span>
        <span aria-hidden className="text-muted-foreground/60">
          ·
        </span>
        <span className="min-w-0 flex-1 truncate" title={summaryText}>
          {summaryText}
        </span>
        <span
          aria-hidden
          className="hidden h-1 w-14 shrink-0 overflow-hidden rounded-full bg-secondary sm:block"
        >
          <span
            className="block h-full rounded-full bg-info transition-[width] duration-200 motion-reduce:transition-none"
            style={{ width: `${ratio}%` }}
          />
        </span>
        {expanded ? (
          <ChevronUpIcon aria-hidden className="size-3.5 shrink-0" />
        ) : (
          <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
        )}
      </button>
    </div>
  );
}
