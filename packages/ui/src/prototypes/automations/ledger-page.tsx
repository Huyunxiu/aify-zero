import { DEFAULT_BOT_ID } from "@workspace/agent-client";
import { BotAvatar } from "@workspace/ui/blocks/bots/bot-avatar";
import { RelativeTime } from "@workspace/ui/blocks/relative-time";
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
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import {
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EllipsisVerticalIcon,
  InfoIcon,
  LayoutGridIcon,
  ListIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  Table2Icon,
  TableIcon,
  TrashIcon,
} from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { orderAutomations, PROTOTYPE_BOTS } from "./prototype-data";
import { dayLabel, formatClock } from "./prototype-format";
import {
  EmptyAutomations,
  EmptyNoMatches,
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "./prototype-shared";

type LedgerView = "all" | "review" | "paused";
const avatarBotId = (name: string): string =>
  name === "Aify"
    ? DEFAULT_BOT_ID
    : `bot-${name.toLowerCase().replace(/\s+/gu, "-")}`;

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

function LedgerMeta({
  automation,
  now,
  variant,
}: {
  readonly automation: PrototypeAutomation;
  readonly now: number;
  readonly variant: "card" | "row";
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const nextRun = `${dayLabel(
    automation.dueAt,
    now,
    i18n.language,
    copy
  )} ${formatClock(automation.dueAt, i18n.language)}`;
  const scheduleText = `${schedule.rule} → ${
    automation.enabled ? nextRun : t("automations.paused")
  }`;

  return (
    <div
      className={
        variant === "card"
          ? "mt-auto flex flex-col gap-1.5 pt-4 text-xs"
          : "mt-2 flex flex-col gap-1.5 text-xs"
      }
    >
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {automation.enabled ? (
          <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
        ) : (
          <PauseIcon aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 truncate" title={scheduleText}>
          {schedule.rule}
          <span aria-hidden className="mx-1 text-muted-foreground/50">
            →
          </span>
          {automation.enabled ? nextRun : t("automations.paused")}
        </span>
      </div>

      <div className="flex items-center gap-1.5">
        <BotAvatar botId={avatarBotId(automation.botName)} size="xs" />
        <span className="min-w-0 truncate text-muted-foreground">
          {automation.botName}
          <span className="text-muted-foreground/60">
            {" · "}
            {automation.projectName ?? t("automations.noProject")}
          </span>
        </span>
      </div>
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
  const copy = usePrototypeCopy();
  const running = model.runningIds.has(automation.id);

  return (
    <article className="flex h-full flex-col rounded-xl border border-border bg-card p-4 transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 flex-1 break-words font-medium text-sm">
          {automation.name}
        </h2>
        <LedgerControls automation={automation} model={model} />
      </div>

      {running || automation.waitReview > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {running ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
              <Spinner aria-hidden className="size-3" />
              {copy.running}
            </span>
          ) : null}
          <ReviewBadge count={automation.waitReview} />
        </div>
      ) : null}

      <p className="mt-1 line-clamp-2 break-words text-muted-foreground text-xs leading-5">
        {automation.prompt}
      </p>

      <LedgerMeta automation={automation} now={model.now} variant="card" />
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
  const copy = usePrototypeCopy();
  const running = model.runningIds.has(automation.id);

  return (
    <li className="px-4 py-3 transition-colors hover:bg-muted/30">
      <div className="flex items-center justify-between gap-3">
        <h2 className="min-w-0 flex-1 break-words font-medium text-sm">
          {automation.name}
        </h2>
        <LedgerControls automation={automation} model={model} />
      </div>

      {running || automation.waitReview > 0 ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {running ? (
            <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
              <Spinner aria-hidden className="size-3" />
              {copy.running}
            </span>
          ) : null}
          <ReviewBadge count={automation.waitReview} />
        </div>
      ) : null}

      <p className="mt-1 line-clamp-1 break-words text-muted-foreground text-sm">
        {automation.prompt}
      </p>

      <LedgerMeta automation={automation} now={model.now} variant="row" />
    </li>
  );
}

function LedgerTableRow({
  automation,
  model,
  variant = "grouped",
}: {
  readonly automation: PrototypeAutomation;
  readonly model: PrototypeModel;
  readonly variant?: "grouped" | "flat";
}) {
  const { t, i18n } = useTranslation();
  const copy = usePrototypeCopy();
  const schedule = useSchedule(automation.recurrence);
  const running = model.runningIds.has(automation.id);
  const nextRun = `${dayLabel(
    automation.dueAt,
    model.now,
    i18n.language,
    copy
  )} ${formatClock(automation.dueAt, i18n.language)}`;
  const scheduleText = `${schedule.rule} → ${
    automation.enabled ? nextRun : t("automations.paused")
  }`;

  const grouped = variant === "grouped";
  const cellHover = grouped ? "group-hover:bg-muted/30" : undefined;

  return (
    <tr
      className={cn(
        "transition-colors",
        grouped
          ? "group"
          : "border-b border-border last:border-b-0 hover:bg-muted/30"
      )}
    >
      <th
        className={cn(
          "min-w-56 px-3 py-2.5 text-left align-top font-normal",
          grouped && "rounded-l-lg group-hover:bg-muted/30"
        )}
        scope="row"
      >
        <div className={cn(grouped && "flex items-start gap-1.5")}>
          {grouped ? (
            <>
              <span aria-hidden className="size-4 shrink-0" />
              <CalendarClockIcon
                aria-hidden
                className="mt-0.5 size-5 shrink-0 text-muted-foreground"
              />
            </>
          ) : null}
          <div className={cn(grouped && "min-w-0")}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-sm">{automation.name}</span>
              {running ? (
                <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
                  <Spinner aria-hidden className="size-3" />
                  {copy.running}
                </span>
              ) : null}
              <ReviewBadge count={automation.waitReview} />
              {automation.enabled ? null : (
                <span className="text-muted-foreground text-xs">
                  {t("automations.paused")}
                </span>
              )}
            </div>
            <p className="mt-0.5 line-clamp-2 max-w-md break-words text-muted-foreground text-xs leading-5">
              {automation.prompt}
            </p>
          </div>
        </div>
      </th>
      <td
        className={cn(
          "hidden px-3 py-2.5 align-top text-muted-foreground text-xs md:table-cell",
          cellHover
        )}
        title={scheduleText}
      >
        {schedule.rule}
      </td>
      {variant === "flat" ? (
        <td className="hidden px-3 py-2.5 align-top sm:table-cell">
          <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
            <BotAvatar botId={avatarBotId(automation.botName)} size="xs" />
            <span className="truncate">{automation.botName}</span>
          </span>
        </td>
      ) : null}
      <td
        className={cn(
          "hidden px-3 py-2.5 align-top text-muted-foreground text-xs lg:table-cell",
          cellHover
        )}
      >
        {automation.projectName ?? t("automations.noProject")}
      </td>
      <td
        className={cn(
          "hidden px-3 py-2.5 text-right align-top text-muted-foreground text-xs tabular-nums sm:table-cell",
          cellHover
        )}
      >
        {automation.sessionCount}
      </td>
      <td
        className={cn("hidden px-3 py-2.5 align-top lg:table-cell", cellHover)}
      >
        <RelativeTime
          at={new Date(automation.lastActivity)}
          className="text-muted-foreground"
        />
      </td>
      <td
        className={cn(
          "px-3 py-2.5 align-top",
          grouped && "rounded-r-lg group-hover:bg-muted/30"
        )}
      >
        <div className="flex justify-end">
          <LedgerControls automation={automation} model={model} />
        </div>
      </td>
    </tr>
  );
}

function LedgerFlatTable({
  automations,
  model,
}: {
  readonly automations: PrototypeAutomation[];
  readonly model: PrototypeModel;
}) {
  const copy = usePrototypeCopy();

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-border text-muted-foreground text-xs">
              <th className="px-3 py-2 font-normal" scope="col">
                {copy.tableName}
              </th>
              <th
                className="hidden px-3 py-2 font-normal md:table-cell"
                scope="col"
              >
                {copy.tableSchedule}
              </th>
              <th
                className="hidden px-3 py-2 font-normal sm:table-cell"
                scope="col"
              >
                {copy.tableBot}
              </th>
              <th
                className="hidden px-3 py-2 font-normal lg:table-cell"
                scope="col"
              >
                {copy.tableProject}
              </th>
              <th
                className="hidden px-3 py-2 text-right font-normal sm:table-cell"
                scope="col"
              >
                {copy.tableRuns}
              </th>
              <th
                className="hidden px-3 py-2 font-normal lg:table-cell"
                scope="col"
              >
                {copy.tableLastRun}
              </th>
              <th className="px-3 py-2" scope="col">
                <span className="sr-only">{copy.tableActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {automations.map((automation) => (
              <LedgerTableRow
                automation={automation}
                key={automation.id}
                model={model}
                variant="flat"
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LedgerTable({
  automations,
  collapsedBots,
  model,
  onToggleBot,
}: {
  readonly automations: PrototypeAutomation[];
  readonly collapsedBots: ReadonlySet<string>;
  readonly model: PrototypeModel;
  readonly onToggleBot: (botName: string) => void;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const byBot = new Map<string, PrototypeAutomation[]>();

  for (const automation of automations) {
    const rows = byBot.get(automation.botName) ?? [];

    rows.push(automation);
    byBot.set(automation.botName, rows);
  }

  const botOrder = new Map<string, number>(
    PROTOTYPE_BOTS.map((name, index): [string, number] => [name, index])
  );
  const groups = [...byBot.entries()].toSorted(
    ([left], [right]) =>
      (botOrder.get(left) ?? PROTOTYPE_BOTS.length) -
      (botOrder.get(right) ?? PROTOTYPE_BOTS.length)
  );

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 text-left">
        <thead>
          <tr className="text-muted-foreground text-xs">
            <th className="px-3 py-2 font-normal" scope="col">
              <span className="block pl-12">{copy.tableName}</span>
            </th>
            <th
              className="hidden px-3 py-2 font-normal md:table-cell"
              scope="col"
            >
              {copy.tableSchedule}
            </th>
            <th
              className="hidden px-3 py-2 font-normal lg:table-cell"
              scope="col"
            >
              {copy.tableProject}
            </th>
            <th
              className="hidden px-3 py-2 text-right font-normal sm:table-cell"
              scope="col"
            >
              {copy.tableRuns}
            </th>
            <th
              className="hidden px-3 py-2 font-normal lg:table-cell"
              scope="col"
            >
              {copy.tableLastRun}
            </th>
            <th className="px-3 py-2" scope="col">
              <span className="sr-only">{copy.tableActions}</span>
            </th>
          </tr>
        </thead>
        {groups.map(([botName, rows]) => {
          const collapsed = collapsedBots.has(botName);

          return (
            <tbody key={botName}>
              <tr aria-label={botName}>
                <th
                  className="px-0 pt-3 pb-1 text-left font-normal"
                  colSpan={6}
                  scope="colgroup"
                >
                  <div className="flex items-center gap-1.5 rounded-lg bg-muted/60 px-3">
                    <button
                      aria-expanded={!collapsed}
                      className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left"
                      onClick={() => {
                        onToggleBot(botName);
                      }}
                      type="button"
                    >
                      {collapsed ? (
                        <ChevronRightIcon
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <ChevronDownIcon
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                      )}
                      <BotAvatar botId={avatarBotId(botName)} size="xs" />
                      <span className="truncate font-medium text-sm">
                        {botName}
                      </span>
                    </button>
                    <Button
                      aria-label={t("automations.newAutomation")}
                      className="shrink-0"
                      onClick={model.onCreate}
                      size="icon-sm"
                      type="button"
                      variant="ghost"
                    >
                      <PlusIcon />
                    </Button>
                  </div>
                </th>
              </tr>
              {collapsed
                ? null
                : rows.map((automation) => (
                    <LedgerTableRow
                      automation={automation}
                      key={automation.id}
                      model={model}
                    />
                  ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

export type LedgerLayout = "cards" | "list" | "table" | "flat";

export function LedgerPage({
  layout = "cards",
  model,
}: {
  readonly layout?: LedgerLayout;
  readonly model: PrototypeModel;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const [view, setView] = useState<LedgerView>("all");
  const [activeLayout, setActiveLayout] = useState<LedgerLayout>(layout);
  const [collapsedBots, setCollapsedBots] = useState<ReadonlySet<string>>(
    () => new Set()
  );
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

    return orderAutomations(visible);
  };

  const clearFilters = (): void => {
    setView("all");
    setQuery("");
  };

  const showReview = (): void => {
    setView("review");
    setQuery("");
  };

  const toggleBot = (botName: string): void => {
    setCollapsedBots((previous) => {
      const next = new Set(previous);

      if (next.has(botName)) {
        next.delete(botName);
      } else {
        next.add(botName);
      }

      return next;
    });
  };

  const renderAutomations = (automations: PrototypeAutomation[]) => {
    if (automations.length === 0) {
      return <EmptyNoMatches onClear={clearFilters} />;
    }

    if (activeLayout === "flat") {
      return <LedgerFlatTable automations={automations} model={model} />;
    }

    if (activeLayout === "table") {
      return (
        <LedgerTable
          automations={automations}
          collapsedBots={collapsedBots}
          model={model}
          onToggleBot={toggleBot}
        />
      );
    }

    if (activeLayout === "list") {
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
            <div className="flex flex-wrap items-center gap-x-3 gap-y-3 pb-2">
              <div className="mr-auto min-w-0 max-w-full overflow-x-auto">
                <SegmentedControl
                  onValueChange={(next) => {
                    if (next !== null) {
                      setView(next);
                    }
                  }}
                  value={view}
                >
                  <SegmentedControlItem
                    className="h-7 font-normal sm:h-7"
                    value="all"
                  >
                    {t("automations.title")}
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {model.automations.length}
                    </span>
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    className="h-7 font-normal sm:h-7"
                    value="review"
                  >
                    {copy.reviewTab}
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {waitingAutomations}
                    </span>
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    className="h-7 font-normal sm:h-7"
                    value="paused"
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

                <SegmentedControl
                  onValueChange={(next) => {
                    if (next !== null) {
                      setActiveLayout(next);
                    }
                  }}
                  value={activeLayout}
                >
                  <SegmentedControlItem
                    aria-label={copy.gridView}
                    className="h-7 sm:h-7"
                    title={copy.gridView}
                    value="cards"
                  >
                    <LayoutGridIcon aria-hidden className="size-4" />
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    aria-label={copy.listView}
                    className="h-7 sm:h-7"
                    title={copy.listView}
                    value="list"
                  >
                    <ListIcon aria-hidden className="size-4" />
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    aria-label={copy.groupedTableView}
                    className="h-7 sm:h-7"
                    title={copy.groupedTableView}
                    value="table"
                  >
                    <TableIcon aria-hidden className="size-4" />
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    aria-label={copy.tableView}
                    className="h-7 sm:h-7"
                    title={copy.tableView}
                    value="flat"
                  >
                    <Table2Icon aria-hidden className="size-4" />
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>
            </div>

            <div className="pt-2">{renderAutomations(visibleFor(view))}</div>
          </>
        )}
      </div>
    </div>
  );
}
