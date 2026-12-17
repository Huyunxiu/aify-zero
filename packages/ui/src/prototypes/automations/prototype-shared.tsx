import type {
  AutomationOutputMode,
  RecurrenceRule,
} from "@workspace/agent-client";
import {
  OUTPUT_MODE_KEYS,
  weekdayLabel,
} from "@workspace/ui/blocks/automations/automation-format";
import type { RecurrenceWords } from "@workspace/ui/blocks/automations/automation-format";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import { Spinner } from "@workspace/ui/components/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import { cn } from "@workspace/ui/lib/utils";
import { AlertTriangleIcon, CalendarClockIcon, PlusIcon } from "lucide-react";
import type * as React from "react";
import { useTranslation } from "react-i18next";

import { prototypeCopy } from "./prototype-copy";
import { scheduleParts } from "./prototype-format";
import type { ScheduleParts } from "./prototype-format";

export const usePrototypeCopy = () => {
  const { i18n } = useTranslation();

  return prototypeCopy(i18n.language);
};

export const useSchedule = (rule: RecurrenceRule): ScheduleParts => {
  const copy = usePrototypeCopy();
  const { t } = useTranslation();
  const words: RecurrenceWords = {
    daily: t("automations.form.recurrenceDaily"),
    interval: t("automations.form.recurrenceInterval"),
    weekly: t("automations.form.recurrenceWeekly"),
    weekday: (day) => t(weekdayLabel(day)),
  };

  return scheduleParts(rule, words, copy);
};

export function ReviewBadge({
  compact = false,
  count,
}: {
  readonly compact?: boolean;
  readonly count: number;
}) {
  const { t } = useTranslation();

  if (count <= 0) {
    return null;
  }

  const label = t("automations.waitReviewCount", { count });

  return (
    <Badge
      aria-label={label}
      className="border-warning/40 bg-warning/10 text-warning"
      title={compact ? label : undefined}
      variant="outline"
    >
      <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
      <span className="tabular-nums">{compact ? count : label}</span>
    </Badge>
  );
}

export function OutputBadge({ mode }: { readonly mode: AutomationOutputMode }) {
  const { t } = useTranslation();

  return (
    <Badge className="font-normal text-muted-foreground" variant="outline">
      {t(OUTPUT_MODE_KEYS[mode])}
    </Badge>
  );
}

export function IconAction({
  children,
  destructive = false,
  disabled = false,
  label,
  loading = false,
  onClick,
}: {
  readonly children: React.ReactNode;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly label: string;
  readonly loading?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            className={cn(
              "text-muted-foreground",
              destructive && "hover:text-destructive"
            )}
            disabled={disabled}
            onClick={onClick}
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
      >
        {loading ? <Spinner className="size-3.5" /> : children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function EmptyAutomations({
  onCreate,
}: {
  readonly onCreate: () => void;
}) {
  const { t } = useTranslation();

  return (
    <Empty className="border-0 py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CalendarClockIcon />
        </EmptyMedia>
        <EmptyTitle>{t("automations.empty")}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onCreate} size="sm" type="button" variant="secondary">
          <PlusIcon />
          {t("automations.newAutomation")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export function EmptyNoMatches({ onClear }: { readonly onClear: () => void }) {
  const copy = usePrototypeCopy();

  return (
    <Empty className="border-0 py-16">
      <EmptyHeader>
        <EmptyTitle>{copy.noMatches}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onClear} size="sm" type="button" variant="outline">
          {copy.clearFilters}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
