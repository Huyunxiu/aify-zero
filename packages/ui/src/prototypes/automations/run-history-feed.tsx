import { SessionStatus } from "@workspace/ui/blocks/session-status";
import { Button } from "@workspace/ui/components/button";
import {
  Empty,
  EmptyContent,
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { ChevronLeftIcon, HistoryIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import type { PrototypeRun } from "./prototype-runs";
import { usePrototypeCopy } from "./prototype-shared";
import {
  formatRelativeTime,
  formatRunDuration,
  RunDetail,
  runDayLabel,
  statusLabel,
} from "./run-history-shared";

type FeedFilter = "all" | "error" | "wait_review" | "running";

function matchesFilter(run: PrototypeRun, filter: FeedFilter): boolean {
  if (filter === "all") {
    return true;
  }

  return run.status === filter;
}

function FeedRunRow({
  automation,
  now,
  onSelect,
  run,
  selected,
}: {
  readonly automation: PrototypeAutomation;
  readonly now: number;
  readonly onSelect: (runId: string) => void;
  readonly run: PrototypeRun;
  readonly selected: boolean;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();

  return (
    <li>
      <button
        aria-current={selected ? "true" : undefined}
        className={
          selected
            ? "flex w-full items-start gap-2.5 bg-accent px-4 py-3 text-left"
            : "flex w-full items-start gap-2.5 px-4 py-3 text-left transition-colors hover:bg-muted/40"
        }
        onClick={() => {
          onSelect(run.id);
        }}
        type="button"
      >
        <SessionStatus className="mt-0.5" status={run.status} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate font-medium text-xs">
              {automation.name}
            </span>
            <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
              {formatRelativeTime(run.startedAt, now, i18n.language)}
            </span>
          </span>
          <span className="mt-1 block text-sm leading-5">{run.summary}</span>
          <span className="mt-1 block text-muted-foreground text-xs">
            {statusLabel(run.status, t)}
            {" · "}
            {run.trigger === "manual" ? copy.manual : copy.scheduled}
            {run.durationMs === null
              ? null
              : ` · ${formatRunDuration(run.durationMs)}`}
          </span>
        </span>
      </button>
    </li>
  );
}

export function RunHistoryFeedPage({
  automations,
  filterAutomationId,
  model,
  onFilterAutomationChange,
  onNavigateAutomations,
}: {
  readonly automations: PrototypeAutomation[];
  readonly filterAutomationId: string | null;
  readonly model: PrototypeModel;
  readonly onFilterAutomationChange: (automationId: string | null) => void;
  readonly onNavigateAutomations: () => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const [filter, setFilter] = useState<FeedFilter>("all");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const selectedAutomation =
    filterAutomationId === null
      ? undefined
      : automations.find((automation) => automation.id === filterAutomationId);
  const scopedRuns = automations.flatMap((automation) =>
    automation.runs
      .filter(
        (run) =>
          filterAutomationId === null || run.automationId === filterAutomationId
      )
      .map((run) => ({ automation, run }))
  );
  const visible = scopedRuns
    .filter(({ run }) => matchesFilter(run, filter))
    .toSorted((left, right) => right.run.startedAt - left.run.startedAt);
  const selected =
    visible.find(({ run }) => run.id === selectedRunId) ?? visible[0] ?? null;
  const counts = {
    all: scopedRuns.length,
    error: scopedRuns.filter(({ run }) => run.status === "error").length,
    wait_review: scopedRuns.filter(({ run }) => run.status === "wait_review")
      .length,
    running: scopedRuns.filter(({ run }) => run.status === "running").length,
  };
  const groups: {
    label: string;
    runs: { automation: PrototypeAutomation; run: PrototypeRun }[];
  }[] = [];

  for (const entry of visible) {
    const label = runDayLabel(
      entry.run.startedAt,
      model.now,
      i18n.language,
      copy
    );
    const last = groups.at(-1);

    if (last?.label === label) {
      last.runs.push(entry);
    } else {
      groups.push({ label, runs: [entry] });
    }
  }

  const noRunsForAutomation =
    selectedAutomation !== undefined && selectedAutomation.runs.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-border border-b px-4 pt-4 pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <Button
              className="-ml-1 mb-1 md:hidden"
              onClick={onNavigateAutomations}
              size="xs"
              type="button"
              variant="ghost"
            >
              <ChevronLeftIcon />
              {t("automations.title")}
            </Button>
            <h1 className="font-semibold text-base">
              {selectedAutomation === undefined
                ? copy.runsTitle
                : copy.runHistoryFor(selectedAutomation.name)}
            </h1>
            <p className="mt-0.5 text-muted-foreground text-xs">
              {copy.runCountLabel(visible.length)}
            </p>
          </div>

          <Select
            onValueChange={(value: string | null) => {
              if (typeof value !== "string") {
                return;
              }

              setSelectedRunId(null);
              onFilterAutomationChange(value === "all" ? null : value);
            }}
            value={filterAutomationId ?? "all"}
          >
            <SelectTrigger aria-label={t("automations.title")} className="w-48">
              <SelectValue>
                {({ value }) =>
                  value === "all" || value === undefined
                    ? copy.allAutomations
                    : (automations.find((automation) => automation.id === value)
                        ?.name ?? copy.allAutomations)
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{copy.allAutomations}</SelectItem>
              {automations.map((automation) => (
                <SelectItem key={automation.id} value={automation.id}>
                  {automation.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <SegmentedControl size="sm">
            <SegmentedControlItem
              data-checked={filter === "all" ? "" : undefined}
              onClick={() => {
                setFilter("all");
              }}
              type="button"
            >
              {copy.all}
              <span className="tabular-nums opacity-70">{counts.all}</span>
            </SegmentedControlItem>
            <SegmentedControlItem
              data-checked={filter === "error" ? "" : undefined}
              onClick={() => {
                setFilter("error");
              }}
              type="button"
            >
              {statusLabel("error", t)}
              <span className="tabular-nums opacity-70">{counts.error}</span>
            </SegmentedControlItem>
            <SegmentedControlItem
              data-checked={filter === "wait_review" ? "" : undefined}
              onClick={() => {
                setFilter("wait_review");
              }}
              type="button"
            >
              {copy.reviewTab}
              <span className="tabular-nums opacity-70">
                {counts.wait_review}
              </span>
            </SegmentedControlItem>
            <SegmentedControlItem
              data-checked={filter === "running" ? "" : undefined}
              onClick={() => {
                setFilter("running");
              }}
              type="button"
            >
              {statusLabel("running", t)}
              <span className="tabular-nums opacity-70">{counts.running}</span>
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      </header>

      {visible.length === 0 ? (
        <Empty className="min-h-0 flex-1 py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <HistoryIcon />
            </EmptyMedia>
            <EmptyTitle>
              {noRunsForAutomation ? copy.noRunsYet : copy.noRunsMatch}
            </EmptyTitle>
            {noRunsForAutomation ? (
              <EmptyDescription>{copy.noRunsBody}</EmptyDescription>
            ) : null}
          </EmptyHeader>
          <EmptyContent>
            <Button
              onClick={() => {
                if (noRunsForAutomation) {
                  onNavigateAutomations();
                  return;
                }

                setFilter("all");
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {noRunsForAutomation ? copy.backToAutomations : copy.clearFilters}
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(320px,420px)_minmax(0,1fr)]">
          <aside className="flex min-h-0 flex-col border-border border-b lg:border-r lg:border-b-0">
            <div className="scroll-fade min-h-0 flex-1 overflow-y-auto">
              {groups.map((group) => (
                <section key={group.label}>
                  <h2 className="sticky top-0 z-10 border-border border-b bg-background/95 px-4 py-1.5 font-medium text-muted-foreground text-xs backdrop-blur">
                    {group.label}
                  </h2>
                  <ul className="divide-y divide-border/70">
                    {group.runs.map(({ automation, run }) => (
                      <FeedRunRow
                        automation={automation}
                        key={run.id}
                        now={model.now}
                        onSelect={setSelectedRunId}
                        run={run}
                        selected={selected?.run.id === run.id}
                      />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </aside>

          <section className="min-h-0 min-w-0 overflow-hidden bg-background">
            {selected === null ? (
              <div className="flex h-full items-center justify-center px-6 text-muted-foreground text-sm">
                {copy.noRunsSelected}
              </div>
            ) : (
              <RunDetail
                automation={selected.automation}
                onApprove={model.onApproveRun}
                onEdit={() => {
                  model.onEdit(selected.automation);
                }}
                run={selected.run}
                showAutomation
              />
            )}
          </section>
        </div>
      )}
    </div>
  );
}
