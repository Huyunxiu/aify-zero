import { Button } from "@workspace/ui/components/button";
import { Switch } from "@workspace/ui/components/switch";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  CircleXIcon,
  LoaderCircleIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
} from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ReviewBadge } from "../prototype-shared";
import { formatRunTime, formatSchedule, useDetailCopy } from "./copy";
import { awaitingReviewCount } from "./data";
import type { AutomationDetail, Run, RunStatus } from "./data";

/** The one place a run status gets its colour, icon, and words. */
export function StatusBadge({ status }: { readonly status: RunStatus }) {
  const copy = useDetailCopy();

  switch (status) {
    case "waiting": {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning/10 px-1.5 py-0.5 font-medium text-warning text-xs">
          <AlertTriangleIcon aria-hidden className="size-3" />
          {copy.waiting}
        </span>
      );
    }
    case "running": {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-info text-xs">
          <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
          {copy.running}
        </span>
      );
    }
    case "failed": {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-destructive text-xs">
          <CircleXIcon aria-hidden className="size-3.5" />
          {copy.failed}
        </span>
      );
    }
    case "skipped": {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
          <CircleSlashIcon aria-hidden className="size-3.5" />
          {copy.skipped}
        </span>
      );
    }
    case "completed": {
      return (
        <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
          <CircleCheckIcon aria-hidden className="size-3.5 text-success" />
          {copy.completed}
        </span>
      );
    }
    default: {
      return null;
    }
  }
}

/** The identity and the controls of one Automation. It never scrolls away. */
export function AutomationHeader({
  automation,
  now,
  onBack,
  onEdit,
  onRunNow,
  onToggle,
}: {
  readonly automation: AutomationDetail;
  readonly now: number;
  readonly onBack: () => void;
  readonly onEdit?: () => void;
  readonly onRunNow: () => void;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const { i18n, t } = useTranslation();
  const copy = useDetailCopy();
  const waiting = awaitingReviewCount(automation);
  const schedule = formatSchedule(automation.recurrence, i18n.language);
  const next = automation.enabled
    ? `${copy.nextRun} · ${formatRunTime(automation.dueAt, now, i18n.language)}`
    : t("automations.noNextRun");
  const output =
    automation.outputMode === "isolated"
      ? t("automations.form.outputIsolated")
      : t("automations.form.outputMerged");
  const meta = [
    schedule,
    next,
    automation.bot,
    automation.project ?? t("automations.noProject"),
    output,
  ];

  return (
    <header className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-3 border-b border-border px-4 py-3.5 sm:px-5">
      <Button
        aria-label={copy.backToAutomations}
        className="shrink-0"
        onClick={onBack}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <ArrowLeftIcon />
      </Button>

      <div className="min-w-0 flex-1 basis-56">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate font-semibold text-base">
            {automation.name}
          </h1>
          {waiting > 0 ? <ReviewBadge count={waiting} /> : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
          {meta.map((part, index) => (
            <React.Fragment key={`${part}-${index}`}>
              {index > 0 ? (
                <span aria-hidden className="text-muted-foreground/40">
                  ·
                </span>
              ) : null}
              <span>{part}</span>
            </React.Fragment>
          ))}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button onClick={onRunNow} size="sm" type="button" variant="outline">
          <PlayIcon />
          {t("automations.runNow")}
        </Button>
        {onEdit === undefined ? null : (
          <Button onClick={onEdit} size="sm" type="button" variant="outline">
            <PencilIcon />
            {t("edit")}
          </Button>
        )}
        <div className="flex items-center gap-1.5 pl-1">
          <Switch
            aria-label={t("automations.enabled")}
            checked={automation.enabled}
            onCheckedChange={onToggle}
          />
          <span className="text-muted-foreground text-xs">
            {automation.enabled
              ? t("automations.enabled")
              : t("automations.paused")}
          </span>
        </div>
      </div>
    </header>
  );
}

function EmptyRuns() {
  const copy = useDetailCopy();

  return (
    <div className="flex flex-col items-center gap-1.5 px-4 py-12 text-center">
      <span className="grid size-9 place-items-center rounded-lg bg-muted text-muted-foreground">
        <CalendarClockIcon className="size-4" />
      </span>
      <p className="font-medium text-sm">{copy.noRuns}</p>
      <p className="text-muted-foreground text-xs">{copy.noRunsHint}</p>
    </div>
  );
}

/** The run history. It is the body of the page and the left pane of a split. */
export function RunsList({
  now,
  onSelect,
  runs,
  selectedRunId,
  showHeading = true,
}: {
  readonly now: number;
  readonly onSelect: (runId: string) => void;
  readonly runs: Run[];
  readonly selectedRunId?: string | null;
  readonly showHeading?: boolean;
}) {
  const { i18n } = useTranslation();
  const copy = useDetailCopy();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {showHeading ? (
        <div className="flex shrink-0 items-center justify-between px-5 pt-4 pb-2">
          <h2 className="font-medium text-sm">{copy.runs}</h2>
          <span className="text-muted-foreground text-xs tabular-nums">
            {runs.length}
          </span>
        </div>
      ) : null}
      {runs.length === 0 ? (
        <EmptyRuns />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="flex flex-col gap-0.5 px-2 pt-1 pb-3">
            {runs.map((run) => {
              const selected = selectedRunId === run.id;

              return (
                <button
                  aria-current={selected ? "true" : undefined}
                  className={cn(
                    "flex w-full flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-accent focus-visible:outline-1 focus-visible:outline-primary",
                    selected && "bg-accent"
                  )}
                  key={run.id}
                  onClick={() => {
                    onSelect(run.id);
                  }}
                  type="button"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {formatRunTime(run.at, now, i18n.language)}
                    </span>
                    <StatusBadge status={run.status} />
                  </span>
                  <span className="truncate font-medium text-sm">
                    {run.title}
                  </span>
                  <span className="line-clamp-2 text-muted-foreground text-xs">
                    {run.summary}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** The overview a person arrives from. Every row opens the detail page. */
export function AutomationsListView({
  automations,
  now,
  onNew,
  onOpen,
}: {
  readonly automations: AutomationDetail[];
  readonly now: number;
  readonly onNew: () => void;
  readonly onOpen: (automationId: string) => void;
}) {
  const { i18n, t } = useTranslation();
  const copy = useDetailCopy();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3.5">
        <h1 className="font-semibold text-base">{t("automations.title")}</h1>
        <Button onClick={onNew} size="sm" type="button">
          <PlusIcon />
          {t("automations.newAutomation")}
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="hidden grid-cols-[minmax(0,1fr)_12rem_12rem] items-center gap-3 border-b border-border px-5 py-2 text-muted-foreground text-xs md:grid">
          <span>{t("automations.columnName")}</span>
          <span>{t("automations.columnSchedule")}</span>
          <span>{copy.lastRun}</span>
        </div>
        <div className="flex flex-col">
          {automations.map((automation) => {
            const [lastRun] = automation.runs;

            return (
              <button
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-5 py-3 text-left transition-colors duration-150 ease-out hover:bg-accent focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-primary md:grid-cols-[minmax(0,1fr)_12rem_12rem]"
                key={automation.id}
                onClick={() => {
                  onOpen(automation.id);
                }}
                type="button"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate font-medium text-sm">
                    {automation.name}
                  </span>
                  <span className="truncate text-muted-foreground text-xs">
                    {automation.bot} ·{" "}
                    {automation.project ?? t("automations.noProject")}
                  </span>
                </span>
                <span className="hidden truncate text-muted-foreground text-xs md:block">
                  {formatSchedule(automation.recurrence, i18n.language)}
                </span>
                <span className="flex min-w-0 items-center justify-end gap-2 md:justify-start">
                  {lastRun === undefined ? (
                    <span className="text-muted-foreground text-xs">
                      {copy.noRuns}
                    </span>
                  ) : (
                    <>
                      <StatusBadge status={lastRun.status} />
                      <span className="hidden truncate text-muted-foreground text-xs tabular-nums lg:inline">
                        {formatRunTime(lastRun.at, now, i18n.language)}
                      </span>
                    </>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
