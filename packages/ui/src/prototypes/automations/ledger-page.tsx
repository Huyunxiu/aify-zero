import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { Switch } from "@workspace/ui/components/switch";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import {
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
import { formatClock, formatDate } from "./prototype-format";
import {
  EmptyAutomations,
  EmptyNoMatches,
  IconAction,
  OutputBadge,
  ReviewBadge,
  usePrototypeCopy,
  useSchedule,
} from "./prototype-shared";

type LedgerFilter = "all" | "enabled" | "paused";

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
    <TableRow>
      <TableCell className="min-w-[17rem] whitespace-normal py-3 pr-3 pl-6 align-top">
        <div className="flex items-start gap-3">
          <Switch
            aria-label={t("automations.enabled")}
            checked={automation.enabled}
            className="mt-0.5"
            onCheckedChange={(checked) => {
              model.onToggle(automation.id, checked);
            }}
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{automation.name}</span>
              <ReviewBadge compact count={automation.waitReview} />
            </div>
            <p className="mt-0.5 line-clamp-2 text-muted-foreground text-xs leading-relaxed">
              {automation.prompt}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
              <span>{automation.botName}</span>
              <span>
                {automation.projectName ?? t("automations.noProject")}
              </span>
            </div>
          </div>
        </div>
      </TableCell>

      <TableCell className="whitespace-normal py-3 align-top">
        <span className="block text-xs">{schedule.primary}</span>
        {schedule.secondary === null ? null : (
          <span className="mt-0.5 block text-[11px] text-muted-foreground">
            {schedule.secondary}
          </span>
        )}
      </TableCell>

      <TableCell className="py-3 align-top tabular-nums">
        {automation.enabled ? (
          <>
            <span className="block text-xs">
              {formatDate(automation.dueAt, i18n.language)}
            </span>
            <span className="block text-muted-foreground text-xs">
              {formatClock(automation.dueAt, i18n.language)}
            </span>
          </>
        ) : (
          <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
            <PauseIcon aria-hidden className="size-3.5" />
            {t("automations.paused")}
          </span>
        )}
      </TableCell>

      <TableCell className="hidden py-3 align-top lg:table-cell">
        <OutputBadge mode={automation.outputMode} />
      </TableCell>

      <TableCell className="py-3 pr-6 text-right align-top">
        <span className="flex items-center justify-end gap-0.5">
          <IconAction
            disabled={running}
            label={t("automations.runNow")}
            loading={running}
            onClick={() => {
              model.onRunNow(automation);
            }}
          >
            <PlayIcon />
          </IconAction>
          <IconAction
            label={copy.edit}
            onClick={() => {
              model.onEdit(automation);
            }}
          >
            <PencilIcon />
          </IconAction>
          <IconAction
            destructive
            label={t("automations.delete")}
            onClick={() => {
              model.onDelete(automation);
            }}
          >
            <TrashIcon />
          </IconAction>
        </span>
      </TableCell>
    </TableRow>
  );
}

export function LedgerPage({ model }: { readonly model: PrototypeModel }) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const [filter, setFilter] = useState<LedgerFilter>("all");
  const [query, setQuery] = useState("");

  const ordered = orderAutomations(model.automations);
  const enabledCount = ordered.filter((item) => item.enabled).length;
  const pausedCount = ordered.length - enabledCount;
  const needle = query.trim().toLocaleLowerCase();
  const visible = ordered.filter((automation) => {
    if (filter === "enabled" && !automation.enabled) {
      return false;
    }

    if (filter === "paused" && automation.enabled) {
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

  const clearFilters = (): void => {
    setFilter("all");
    setQuery("");
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center justify-between gap-4 px-6 py-4">
        <h1 className="font-semibold text-lg">{t("automations.title")}</h1>
        <Button onClick={model.onCreate} size="sm" type="button">
          <PlusIcon />
          {t("automations.newAutomation")}
        </Button>
      </header>

      <div className="flex flex-wrap items-center gap-2 border-border border-y px-6 py-3">
        <SegmentedControl>
          <SegmentedControlItem
            data-checked={filter === "all" ? "" : undefined}
            onClick={() => {
              setFilter("all");
            }}
            type="button"
          >
            {copy.all}
            <span className="text-muted-foreground tabular-nums">
              {ordered.length}
            </span>
          </SegmentedControlItem>
          <SegmentedControlItem
            data-checked={filter === "enabled" ? "" : undefined}
            onClick={() => {
              setFilter("enabled");
            }}
            type="button"
          >
            {t("automations.enabled")}
            <span className="text-muted-foreground tabular-nums">
              {enabledCount}
            </span>
          </SegmentedControlItem>
          <SegmentedControlItem
            data-checked={filter === "paused" ? "" : undefined}
            onClick={() => {
              setFilter("paused");
            }}
            type="button"
          >
            {t("automations.paused")}
            <span className="text-muted-foreground tabular-nums">
              {pausedCount}
            </span>
          </SegmentedControlItem>
        </SegmentedControl>

        <div className="relative ml-auto w-full max-w-64 sm:w-64">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={copy.search}
            className="h-8 pl-8"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            placeholder={copy.search}
            value={query}
          />
        </div>
      </div>

      {model.automations.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyAutomations onCreate={model.onCreate} />
        </div>
      ) : visible.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <EmptyNoMatches onClear={clearFilters} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full min-w-[36rem] border-collapse text-sm">
            <TableHeader className="sticky top-0 z-10">
              <TableRow className="hover:bg-muted/60">
                <TableHead className="pl-6">{copy.automation}</TableHead>
                <TableHead>{t("automations.form.schedule")}</TableHead>
                <TableHead>{t("automations.columnNext")}</TableHead>
                <TableHead className="hidden lg:table-cell">
                  {t("automations.columnOutput")}
                </TableHead>
                <TableHead className="pr-6 text-right">
                  {copy.actions}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((automation) => (
                <LedgerRow
                  automation={automation}
                  key={automation.id}
                  model={model}
                />
              ))}
            </TableBody>
          </table>
        </div>
      )}
    </div>
  );
}
