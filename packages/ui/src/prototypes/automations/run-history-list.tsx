import { SessionStatus } from "@workspace/ui/blocks/session-status";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Input } from "@workspace/ui/components/input";
import { Switch } from "@workspace/ui/components/switch";
import {
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisIcon,
  HistoryIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { orderAutomations } from "./prototype-data";
import { dayLabel, formatClock } from "./prototype-format";
import type { PrototypeRun } from "./prototype-runs";
import {
  EmptyAutomations,
  EmptyNoMatches,
  OutputBadge,
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "./prototype-shared";
import { formatRelativeTime, statusLabel } from "./run-history-shared";

function RowMenu({
  automation,
  model,
}: {
  readonly automation: PrototypeAutomation;
  readonly model: PrototypeModel;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const running = model.runningIds.has(automation.id);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={t("automations.actions")}
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        <DropdownMenuItem
          disabled={running}
          onClick={() => {
            model.onRunNow(automation);
          }}
        >
          <PlayIcon />
          {t("automations.runNow")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            model.onEdit(automation);
          }}
        >
          <PencilIcon />
          {copy.edit}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            model.onDelete(automation);
          }}
          variant="destructive"
        >
          <TrashIcon />
          {t("automations.delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function InlineRunList({
  automation,
  limit,
  model,
  onOpenRun,
  onShowMore,
}: {
  readonly automation: PrototypeAutomation;
  readonly limit: number;
  readonly model: PrototypeModel;
  readonly onOpenRun?: (
    automation: PrototypeAutomation,
    run: PrototypeRun
  ) => void;
  readonly onShowMore: () => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const { runs } = automation;

  if (runs.length === 0) {
    return (
      <p className="text-muted-foreground text-xs leading-5">
        {copy.noRunsBody}
      </p>
    );
  }

  const visible = runs.slice(0, limit);

  return (
    <div className="flex flex-col gap-1">
      {visible.map((run) => (
        <button
          className="group/run flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted"
          key={run.id}
          onClick={() => {
            onOpenRun?.(automation, run);
          }}
          type="button"
        >
          <SessionStatus className="mt-0.5" status={run.status} />
          <span className="min-w-0 flex-1">
            <span className="block text-sm leading-5">{run.summary}</span>
            <span className="mt-0.5 block text-muted-foreground text-xs">
              {statusLabel(run.status, t)}
              {" · "}
              {formatRelativeTime(run.startedAt, model.now, i18n.language)}
              {" · "}
              {run.trigger === "manual" ? copy.manual : copy.scheduled}
            </span>
          </span>
          <ChevronRightIcon
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/run:opacity-100"
          />
        </button>
      ))}

      {limit < runs.length ? (
        <div className="pl-7">
          <Button onClick={onShowMore} size="xs" type="button" variant="ghost">
            {copy.showOlderRuns}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RunHistoryRow({
  automation,
  expanded,
  limit,
  mode,
  model,
  onOpenHistory,
  onOpenRun,
  onShowMore,
  onToggle,
}: {
  readonly automation: PrototypeAutomation;
  readonly expanded: boolean;
  readonly limit: number;
  readonly mode: "workspace" | "inline" | "feed";
  readonly model: PrototypeModel;
  readonly onOpenHistory?: (automation: PrototypeAutomation) => void;
  readonly onOpenRun?: (
    automation: PrototypeAutomation,
    run: PrototypeRun
  ) => void;
  readonly onShowMore: (automationId: string) => void;
  readonly onToggle: (automationId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const [latest] = automation.runs;
  const inline = mode === "inline";
  const handleHistory = (): void => {
    if (inline) {
      onToggle(automation.id);
      return;
    }

    onOpenHistory?.(automation);
  };
  const actionLabel = inline ? copy.recentRuns : copy.viewRuns;

  return (
    <li className="px-4 py-3 transition-colors hover:bg-muted/30">
      <div className="flex items-start gap-3">
        <Switch
          aria-label={t("automations.enabled")}
          checked={automation.enabled}
          onCheckedChange={(checked) => {
            model.onToggle(automation.id, checked);
          }}
        />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <button
              aria-expanded={inline ? expanded : undefined}
              className="min-w-0 text-left font-medium text-sm underline-offset-4 hover:underline"
              onClick={handleHistory}
              type="button"
            >
              {automation.name}
            </button>
            <ReviewBadge count={automation.waitReview} />
            <OutputBadge mode={automation.outputMode} />
          </div>

          <p className="mt-1 line-clamp-1 break-words text-muted-foreground text-sm">
            {automation.prompt}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-muted-foreground text-xs">
            <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full bg-muted/70 px-2.5 py-1">
              <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {schedule.primary}
                {schedule.secondary === null
                  ? null
                  : ` · ${schedule.secondary}`}
              </span>
            </span>

            <span className="inline-flex items-center gap-1 tabular-nums">
              {automation.enabled ? (
                <>
                  <span>{t("automations.columnNext")}</span>
                  <span aria-hidden>·</span>
                  {dayLabel(automation.dueAt, model.now, i18n.language, copy)}
                  <span aria-hidden>·</span>
                  {formatClock(automation.dueAt, i18n.language)}
                </>
              ) : (
                <>
                  <PauseIcon aria-hidden className="size-3.5" />
                  {t("automations.paused")}
                </>
              )}
            </span>

            <span className="min-w-0 truncate">
              {automation.botName}
              {" · "}
              {automation.projectName ?? t("automations.noProject")}
            </span>
          </div>

          {latest === undefined ? (
            <div className="mt-2.5 inline-flex max-w-full items-center gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5 text-muted-foreground text-xs">
              {copy.noRunsYet}
            </div>
          ) : (
            <button
              aria-expanded={inline ? expanded : undefined}
              className="mt-2.5 flex w-full items-start gap-2 rounded-md border border-border/70 bg-muted/30 px-2.5 py-1.5 text-left transition-colors hover:bg-muted/60"
              onClick={handleHistory}
              type="button"
            >
              <SessionStatus className="mt-0.5" status={latest.status} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs">
                  <span className="font-medium">
                    {statusLabel(latest.status, t)}
                  </span>
                  <span className="text-muted-foreground">
                    {" · "}
                    {formatRelativeTime(
                      latest.startedAt,
                      model.now,
                      i18n.language
                    )}
                    {" · "}
                    {latest.summary}
                  </span>
                </span>
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground text-xs">
                {actionLabel}
                {inline ? (
                  <ChevronDownIcon
                    aria-hidden
                    className={
                      expanded
                        ? "size-3.5 rotate-180 transition-transform"
                        : "size-3.5 transition-transform"
                    }
                  />
                ) : (
                  <ChevronRightIcon aria-hidden className="size-3.5" />
                )}
              </span>
            </button>
          )}

          {inline && expanded ? (
            <div className="mt-2 rounded-md border border-border/70 bg-muted/20 px-2 py-2">
              <div className="mb-1 flex items-center justify-between gap-2 px-2">
                <span className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                  {copy.recentRuns}
                </span>
                <span className="text-muted-foreground text-xs tabular-nums">
                  {copy.runCountLabel(automation.runCount)}
                </span>
              </div>
              <InlineRunList
                automation={automation}
                limit={limit}
                model={model}
                onOpenRun={onOpenRun}
                onShowMore={() => {
                  onShowMore(automation.id);
                }}
              />
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <RowMenu automation={automation} model={model} />
        </div>
      </div>
    </li>
  );
}

export function RunHistoryList({
  automations,
  mode,
  model,
  onOpenHistory,
  onOpenRun,
}: {
  readonly automations: PrototypeAutomation[];
  readonly mode: "workspace" | "inline" | "feed";
  readonly model: PrototypeModel;
  readonly onOpenHistory?: (automation: PrototypeAutomation) => void;
  readonly onOpenRun?: (
    automation: PrototypeAutomation,
    run: PrototypeRun
  ) => void;
}) {
  const [expanded, setExpanded] = useState<Map<string, number>>(
    () => new Map()
  );
  const limitFor = (automationId: string): number =>
    expanded.get(automationId) ?? 5;

  const toggle = (automationId: string): void => {
    setExpanded((previous) => {
      const next = new Map(previous);

      if (next.has(automationId)) {
        next.delete(automationId);
      } else {
        next.set(automationId, 5);
      }

      return next;
    });
  };

  const showMore = (automationId: string): void => {
    setExpanded((previous) => {
      const next = new Map(previous);

      next.set(automationId, (next.get(automationId) ?? 5) + 10);
      return next;
    });
  };

  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {automations.map((automation) => (
        <RunHistoryRow
          automation={automation}
          expanded={expanded.has(automation.id)}
          key={automation.id}
          limit={limitFor(automation.id)}
          mode={mode}
          model={model}
          onOpenHistory={onOpenHistory}
          onOpenRun={onOpenRun}
          onShowMore={showMore}
          onToggle={toggle}
        />
      ))}
    </ul>
  );
}

export function RunHistoryListPage({
  automations,
  mode,
  model,
  onOpenHistory,
  onOpenRun,
  onOpenRuns,
  onCreate,
}: {
  readonly automations: PrototypeAutomation[];
  readonly mode: "workspace" | "inline" | "feed";
  readonly model: PrototypeModel;
  readonly onOpenHistory?: (automation: PrototypeAutomation) => void;
  readonly onOpenRun?: (
    automation: PrototypeAutomation,
    run: PrototypeRun
  ) => void;
  readonly onOpenRuns?: () => void;
  readonly onCreate: () => void;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const [query, setQuery] = useState("");
  const sorted = orderAutomations(automations);
  const needle = query.trim().toLocaleLowerCase();
  const visible =
    needle === ""
      ? sorted
      : sorted.filter((automation) =>
          `${automation.name} ${automation.prompt} ${automation.botName} ${
            automation.projectName ?? ""
          }`
            .toLocaleLowerCase()
            .includes(needle)
        );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 flex-col px-4 pt-4 pb-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <h1 className="font-semibold text-base">{t("automations.title")}</h1>

        <div className="mt-3 ml-auto flex shrink-0 items-center gap-2 sm:mt-0">
          {onOpenRuns === undefined ? null : (
            <Button
              className="md:hidden"
              onClick={onOpenRuns}
              size="sm"
              type="button"
              variant="outline"
            >
              <HistoryIcon />
              {copy.runsTitle}
            </Button>
          )}
          <div className="relative w-40 lg:w-48">
            <SearchIcon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label={copy.search}
              className="h-7 pl-7 text-xs"
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder={copy.search}
              value={query}
            />
          </div>
          <Button onClick={onCreate} size="sm" type="button">
            <PlusIcon />
            {t("automations.newAutomation")}
          </Button>
        </div>
      </header>

      <div className="scroll-fade min-h-0 flex-1 overflow-y-auto px-4 pb-10">
        <div className="mx-auto w-full max-w-5xl pt-1">
          {automations.length === 0 ? (
            <EmptyAutomations onCreate={onCreate} />
          ) : visible.length === 0 ? (
            <EmptyNoMatches
              onClear={() => {
                setQuery("");
              }}
            />
          ) : (
            <RunHistoryList
              automations={visible}
              mode={mode}
              model={model}
              onOpenHistory={onOpenHistory}
              onOpenRun={onOpenRun}
            />
          )}
        </div>
      </div>
    </div>
  );
}
