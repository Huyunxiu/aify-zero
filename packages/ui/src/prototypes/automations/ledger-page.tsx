import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { BotAvatar } from "@workspace/ui/blocks/bot-avatar";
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
  ArrowDownUpIcon,
  CalendarClockIcon,
  EllipsisVerticalIcon,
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
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "./prototype-shared";

type LedgerView = "all" | "review" | "paused";
type SortOrder = "next" | "name" | "runs";

const avatarBotId = (name: string): string =>
  name === "Aify"
    ? DEFAULT_BOT_ID
    : `bot-${name.toLowerCase().replace(/\s+/gu, "-")}`;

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
        <EllipsisVerticalIcon />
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

function LedgerControls({
  automation,
  model,
}: {
  readonly automation: PrototypeAutomation;
  readonly model: PrototypeModel;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex shrink-0 items-center gap-1">
      <Switch
        aria-label={t("automations.enabled")}
        checked={automation.enabled}
        onCheckedChange={(checked) => {
          model.onToggle(automation.id, checked);
        }}
      />
      <LedgerMenu automation={automation} model={model} />
    </div>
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
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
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
        <LedgerControls automation={automation} model={model} />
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

          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <BotAvatar botId={avatarBotId(automation.botName)} size="xs" />
              <span className="min-w-0 truncate">
                {automation.botName}
                {" · "}
                {automation.projectName ?? t("automations.noProject")}
              </span>
            </span>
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

            <span className="inline-flex min-w-0 items-center gap-1.5">
              <BotAvatar botId={avatarBotId(automation.botName)} size="xs" />
              <span className="min-w-0 truncate">
                {automation.botName}
                {" · "}
                {automation.projectName ?? t("automations.noProject")}
              </span>
            </span>
          </div>
        </div>

        <LedgerControls automation={automation} model={model} />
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
    setQuery("");
  };

  const showReview = (): void => {
    setView("review");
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
      <header className="flex flex-col px-4 pt-4 pb-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <h1 className="font-semibold text-base">{t("automations.title")}</h1>

        <div className="mt-3 ml-auto flex shrink-0 items-center gap-2 sm:mt-0">
          <Button onClick={model.onCreate} size="sm" type="button">
            <PlusIcon />
            {t("automations.newAutomation")}
          </Button>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-col px-[clamp(0.75rem,3vw,2.5rem)] pt-5 pb-10">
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
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-3 py-2">
              <div className="mr-auto min-w-0 max-w-full overflow-x-auto">
                <SegmentedControl>
                  <SegmentedControlItem
                    data-checked={view === "all" ? "" : undefined}
                    onClick={() => {
                      setView("all");
                    }}
                    type="button"
                  >
                    {t("automations.title")}
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {model.automations.length}
                    </span>
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    data-checked={view === "review" ? "" : undefined}
                    onClick={() => {
                      setView("review");
                    }}
                    type="button"
                  >
                    {copy.reviewTab}
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {waitingAutomations}
                    </span>
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    data-checked={view === "paused" ? "" : undefined}
                    onClick={() => {
                      setView("paused");
                    }}
                    type="button"
                  >
                    {t("automations.paused")}
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {pausedCount}
                    </span>
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-48 lg:w-56">
                  <SearchIcon
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    aria-label={copy.search}
                    className="h-8 pl-8 text-sm"
                    onChange={(event) => {
                      setQuery(event.target.value);
                    }}
                    placeholder={copy.search}
                    value={query}
                  />
                </div>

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

            <div className="pt-2">{renderAutomations(visibleFor(view))}</div>
          </>
        )}
      </div>
    </div>
  );
}
