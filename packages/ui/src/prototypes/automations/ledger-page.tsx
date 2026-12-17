import type { AutomationOutputMode } from "@workspace/agent-client";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Input } from "@workspace/ui/components/input";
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
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs";
import {
  ArrowDownUpIcon,
  CalendarClockIcon,
  EllipsisIcon,
  InfoIcon,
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
import {
  EmptyAutomations,
  EmptyNoMatches,
  OutputBadge,
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "./prototype-shared";

type LedgerView = "all" | "review" | "paused";
type OutputFilter = "all" | AutomationOutputMode;
type SortOrder = "next" | "name" | "runs";

const sortBy = (
  automations: readonly PrototypeAutomation[],
  order: SortOrder,
  language: string
): PrototypeAutomation[] => {
  if (order === "next") {
    return orderAutomations(automations);
  }

  const sorted = [...automations];

  if (order === "runs") {
    return sorted.toSorted(
      (left, right) =>
        right.sessionCount - left.sessionCount ||
        left.name.localeCompare(right.name, language)
    );
  }

  return sorted.toSorted((left, right) =>
    left.name.localeCompare(right.name, language)
  );
};

function LedgerMenu({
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

function LedgerCard({
  automation,
  model,
}: {
  readonly automation: PrototypeAutomation;
  readonly model: PrototypeModel;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const running = model.runningIds.has(automation.id);
  const scheduleTitle =
    schedule.secondary === null
      ? schedule.primary
      : `${schedule.primary} · ${schedule.secondary}`;

  return (
    <article className="flex h-full flex-col rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-2">
        <Switch
          aria-label={t("automations.enabled")}
          checked={automation.enabled}
          onCheckedChange={(checked) => {
            model.onToggle(automation.id, checked);
          }}
        />
        <LedgerMenu automation={automation} model={model} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="min-w-0 break-words font-medium text-sm">
          {automation.name}
        </h2>
        {running ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
            <Spinner aria-hidden className="size-3" />
            {copy.running}
          </span>
        ) : null}
        <ReviewBadge count={automation.waitReview} />
      </div>

      <p className="mt-1 line-clamp-2 break-words text-muted-foreground text-xs leading-5">
        {automation.prompt}
      </p>

      <div className="mt-auto pt-4">
        <div className="border-border border-t border-dashed pt-3">
          <span
            className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full bg-muted/70 px-2.5 py-1 text-muted-foreground text-xs"
            title={scheduleTitle}
          >
            <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate">{schedule.primary}</span>
          </span>

          <div className="mt-2 flex items-center gap-1 text-muted-foreground text-xs tabular-nums">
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
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
            <span className="min-w-0 truncate text-muted-foreground">
              {automation.botName}
              {" · "}
              {automation.projectName ?? t("automations.noProject")}
            </span>
            <OutputBadge mode={automation.outputMode} />
          </div>
        </div>
      </div>
    </article>
  );
}

function LedgerRow({
  automation,
  model,
}: {
  readonly automation: PrototypeAutomation;
  readonly model: PrototypeModel;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const running = model.runningIds.has(automation.id);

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
            <h2 className="min-w-0 break-words font-medium text-sm">
              {automation.name}
            </h2>
            {running ? (
              <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
                <Spinner aria-hidden className="size-3" />
                {copy.running}
              </span>
            ) : null}
            <ReviewBadge count={automation.waitReview} />
          </div>

          <p className="mt-1 line-clamp-1 break-words text-muted-foreground text-sm">
            {automation.prompt}
          </p>

          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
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
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <OutputBadge mode={automation.outputMode} />
          <LedgerMenu automation={automation} model={model} />
        </div>
      </div>
    </li>
  );
}

export type LedgerLayout = "cards" | "list";

export function LedgerPage({
  layout = "cards",
  model,
}: {
  readonly layout?: LedgerLayout;
  readonly model: PrototypeModel;
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const [view, setView] = useState<LedgerView>("all");
  const [outputFilter, setOutputFilter] = useState<OutputFilter>("all");
  const [sort, setSort] = useState<SortOrder>("next");
  const [query, setQuery] = useState("");

  const waitingRuns = model.automations.reduce(
    (total, automation) => total + automation.waitReview,
    0
  );
  const waitingAutomations = model.automations.filter(
    (automation) => automation.waitReview > 0
  ).length;
  const pausedCount = model.automations.filter(
    (automation) => !automation.enabled
  ).length;
  const needle = query.trim().toLocaleLowerCase();
  const sortLabels = new Map<string, string>([
    ["next", t("automations.columnNext")],
    ["name", t("automations.columnName")],
    ["runs", copy.sortRuns],
  ]);

  const visibleFor = (nextView: LedgerView): PrototypeAutomation[] => {
    const visible = model.automations.filter((automation) => {
      if (nextView === "review" && automation.waitReview === 0) {
        return false;
      }

      if (nextView === "paused" && automation.enabled) {
        return false;
      }

      if (outputFilter !== "all" && automation.outputMode !== outputFilter) {
        return false;
      }

      if (needle === "") {
        return true;
      }

      return `${automation.name} ${automation.prompt} ${automation.botName} ${
        automation.projectName ?? ""
      }`
        .toLocaleLowerCase()
        .includes(needle);
    });

    return sortBy(visible, sort, i18n.language);
  };

  const clearFilters = (): void => {
    setView("all");
    setOutputFilter("all");
    setQuery("");
  };

  const showReview = (): void => {
    setView("review");
    setOutputFilter("all");
    setQuery("");
  };

  const renderAutomations = (automations: PrototypeAutomation[]) => {
    if (automations.length === 0) {
      return <EmptyNoMatches onClear={clearFilters} />;
    }

    if (layout === "list") {
      return (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {automations.map((automation) => (
            <LedgerRow
              automation={automation}
              key={automation.id}
              model={model}
            />
          ))}
        </ul>
      );
    }

    return (
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {automations.map((automation) => (
          <li className="min-w-0" key={automation.id}>
            <LedgerCard automation={automation} model={model} />
          </li>
        ))}
      </ul>
    );
  };

  return (
    <div className="scroll-fade h-full min-h-0 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col px-[clamp(0.75rem,3vw,2.5rem)] pb-10">
        <header className="flex flex-col pt-6 pb-5 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-x-3">
          <h1 className="font-semibold text-lg sm:col-start-1 sm:row-start-1">
            {t("automations.title")}
          </h1>
          <p className="mt-1 max-w-lg text-muted-foreground text-xs sm:col-span-2 sm:row-start-2">
            {copy.subtitle}
          </p>

          <div className="mt-3 ml-auto flex shrink-0 items-center gap-2 sm:col-start-2 sm:row-start-1 sm:mt-0">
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
            <Button onClick={model.onCreate} size="sm" type="button">
              <PlusIcon />
              {t("automations.newAutomation")}
            </Button>
          </div>
        </header>

        {waitingRuns > 0 ? (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-info/20 bg-info/10 px-4 py-3 text-info">
            <InfoIcon aria-hidden className="size-4 shrink-0" />
            <p className="min-w-0 flex-1 text-sm">
              {t("automations.badgeWaitReview", { count: waitingRuns })}
            </p>
            {view === "review" ? null : (
              <Button
                className="text-info hover:bg-info/10 hover:text-info"
                onClick={showReview}
                size="xs"
                type="button"
                variant="ghost"
              >
                {copy.show}
              </Button>
            )}
          </div>
        ) : null}

        {model.automations.length === 0 ? (
          <EmptyAutomations onCreate={model.onCreate} />
        ) : (
          <Tabs
            className="gap-0"
            onValueChange={(value) => {
              if (value === "all" || value === "review" || value === "paused") {
                setView(value);
              }
            }}
            value={view}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-3 py-2">
              <TabsList className="mr-auto" variant="line">
                <TabsTrigger value="all">
                  {t("automations.title")}
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {model.automations.length}
                  </span>
                </TabsTrigger>
                <TabsTrigger value="review">
                  {copy.reviewTab}
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {waitingAutomations}
                  </span>
                </TabsTrigger>
                <TabsTrigger value="paused">
                  {t("automations.paused")}
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {pausedCount}
                  </span>
                </TabsTrigger>
              </TabsList>

              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl>
                  <SegmentedControlItem
                    data-checked={outputFilter === "all" ? "" : undefined}
                    onClick={() => {
                      setOutputFilter("all");
                    }}
                    type="button"
                  >
                    {copy.all}
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    data-checked={outputFilter === "merged" ? "" : undefined}
                    onClick={() => {
                      setOutputFilter("merged");
                    }}
                    type="button"
                  >
                    {t("automations.form.outputMerged")}
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    data-checked={outputFilter === "isolated" ? "" : undefined}
                    onClick={() => {
                      setOutputFilter("isolated");
                    }}
                    type="button"
                  >
                    {t("automations.form.outputIsolated")}
                  </SegmentedControlItem>
                </SegmentedControl>

                <Select
                  onValueChange={(value: string | null) => {
                    if (
                      value === "next" ||
                      value === "name" ||
                      value === "runs"
                    ) {
                      setSort(value);
                    }
                  }}
                  value={sort}
                >
                  <SelectTrigger aria-label={copy.sortLabel} className="w-40">
                    <ArrowDownUpIcon aria-hidden />
                    <SelectValue>
                      {({ value }) => sortLabels.get(String(value)) ?? ""}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {[...sortLabels.entries()].map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <TabsContent className="pt-2" value="all">
              {renderAutomations(visibleFor("all"))}
            </TabsContent>
            <TabsContent className="pt-2" value="review">
              {renderAutomations(visibleFor("review"))}
            </TabsContent>
            <TabsContent className="pt-2" value="paused">
              {renderAutomations(visibleFor("paused"))}
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}
