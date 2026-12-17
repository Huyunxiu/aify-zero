import { SessionStatus } from "@workspace/ui/blocks/session-status";
import { Button } from "@workspace/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  CalendarClockIcon,
  ChevronLeftIcon,
  PencilIcon,
  PlayIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { dayLabel, formatClock } from "./prototype-format";
import {
  OutputBadge,
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "./prototype-shared";
import { RunHistoryListPage } from "./run-history-list";
import {
  formatRelativeTime,
  RunDetail,
  statusLabel,
} from "./run-history-shared";

type RunFilter = "all" | "error" | "wait_review";

function AutomationWorkspace({
  automation,
  model,
  onBack,
}: {
  readonly automation: PrototypeAutomation;
  readonly model: PrototypeModel;
  readonly onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const [filter, setFilter] = useState<RunFilter>("all");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    automation.runs[0]?.id ?? null
  );
  const running = model.runningIds.has(automation.id);
  const errorCount = automation.runs.filter(
    (run) => run.status === "error"
  ).length;
  const reviewCount = automation.runs.filter(
    (run) => run.status === "wait_review"
  ).length;
  const filtered = automation.runs.filter((run) => {
    if (filter === "error") {
      return run.status === "error";
    }

    if (filter === "wait_review") {
      return run.status === "wait_review";
    }

    return true;
  });
  const selectedRun =
    filtered.find((run) => run.id === selectedRunId) ?? filtered[0] ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-border border-b px-4 py-3">
        <div className="flex flex-wrap items-start gap-3">
          <Button
            className="-ml-1 shrink-0"
            onClick={onBack}
            size="xs"
            type="button"
            variant="ghost"
          >
            <ChevronLeftIcon />
            {copy.backToAutomations}
          </Button>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="min-w-0 break-words font-semibold text-base">
                {automation.name}
              </h1>
              <ReviewBadge count={automation.waitReview} />
              <OutputBadge mode={automation.outputMode} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
              <span className="inline-flex items-center gap-1.5">
                <CalendarClockIcon aria-hidden className="size-3.5" />
                {schedule.primary}
                {schedule.secondary === null
                  ? null
                  : ` · ${schedule.secondary}`}
              </span>
              <span>
                {t("automations.columnNext")}
                {" · "}
                {automation.enabled
                  ? `${dayLabel(
                      automation.dueAt,
                      model.now,
                      i18n.language,
                      copy
                    )} · ${formatClock(automation.dueAt, i18n.language)}`
                  : t("automations.paused")}
              </span>
              <span>
                {automation.botName}
                {" · "}
                {automation.projectName ?? t("automations.noProject")}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <Button
              disabled={running}
              onClick={() => {
                model.onRunNow(automation);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              <PlayIcon />
              {t("automations.runNow")}
            </Button>
            <Button
              onClick={() => {
                model.onEdit(automation);
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              <PencilIcon />
              {t("automations.edit")}
            </Button>
          </div>
        </div>
      </header>

      {automation.runs.length === 0 ? (
        <Empty className="min-h-0 flex-1 py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarClockIcon />
            </EmptyMedia>
            <EmptyTitle>{copy.noRunsYet}</EmptyTitle>
            <EmptyDescription>{copy.noRunsBody}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]">
          <aside className="flex min-h-0 flex-col border-border border-b lg:border-r lg:border-b-0">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-border border-b px-4 py-2.5">
              <span className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                {copy.runHistory}
                <span className="ml-1.5 tabular-nums">
                  {"· "}
                  {copy.runCountLabel(automation.runCount)}
                </span>
              </span>

              <SegmentedControl size="sm">
                <SegmentedControlItem
                  data-checked={filter === "all" ? "" : undefined}
                  onClick={() => {
                    setFilter("all");
                  }}
                  type="button"
                >
                  {copy.all}
                </SegmentedControlItem>
                <SegmentedControlItem
                  data-checked={filter === "error" ? "" : undefined}
                  onClick={() => {
                    setFilter("error");
                  }}
                  type="button"
                >
                  {statusLabel("error", t)}
                  <span className="tabular-nums opacity-70">{errorCount}</span>
                </SegmentedControlItem>
                <SegmentedControlItem
                  data-checked={filter === "wait_review" ? "" : undefined}
                  onClick={() => {
                    setFilter("wait_review");
                  }}
                  type="button"
                >
                  {copy.reviewTab}
                  <span className="tabular-nums opacity-70">{reviewCount}</span>
                </SegmentedControlItem>
              </SegmentedControl>
            </div>

            <div className="scroll-fade min-h-0 flex-1 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="px-4 py-6 text-muted-foreground text-sm">
                  {copy.noRunsMatch}
                </p>
              ) : (
                <ul className="divide-y divide-border/70">
                  {filtered.map((run) => {
                    const selected = selectedRun?.id === run.id;

                    return (
                      <li key={run.id}>
                        <button
                          aria-current={selected ? "true" : undefined}
                          className={
                            selected
                              ? "flex w-full items-start gap-2.5 bg-accent px-4 py-3 text-left"
                              : "flex w-full items-start gap-2.5 px-4 py-3 text-left transition-colors hover:bg-muted/40"
                          }
                          onClick={() => {
                            setSelectedRunId(run.id);
                          }}
                          type="button"
                        >
                          <SessionStatus
                            className="mt-0.5"
                            status={run.status}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                              <span className="font-medium">
                                {statusLabel(run.status, t)}
                              </span>
                              <span className="text-muted-foreground tabular-nums">
                                {formatRelativeTime(
                                  run.startedAt,
                                  model.now,
                                  i18n.language
                                )}
                              </span>
                              {run.trigger === "manual" ? (
                                <span className="text-muted-foreground">
                                  {copy.manual}
                                </span>
                              ) : null}
                            </span>
                            <span className="mt-1 block text-muted-foreground text-xs leading-5">
                              {run.summary}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </aside>

          <section className="min-h-0 min-w-0 overflow-hidden bg-background">
            {selectedRun === null ? (
              <div className="flex h-full items-center justify-center px-6 text-muted-foreground text-sm">
                {copy.noRunsSelected}
              </div>
            ) : (
              <RunDetail
                automation={automation}
                onApprove={model.onApproveRun}
                run={selectedRun}
              />
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export function RunHistoryWorkspacePage({
  automations,
  model,
  onCreate,
}: {
  readonly automations: PrototypeAutomation[];
  readonly model: PrototypeModel;
  readonly onCreate: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = automations.find(
    (automation) => automation.id === selectedId
  );

  if (selected !== undefined) {
    return (
      <AutomationWorkspace
        automation={selected}
        model={model}
        onBack={() => {
          setSelectedId(null);
        }}
      />
    );
  }

  return (
    <RunHistoryListPage
      automations={automations}
      mode="workspace"
      model={model}
      onCreate={onCreate}
      onOpenHistory={(automation) => {
        setSelectedId(automation.id);
      }}
    />
  );
}
