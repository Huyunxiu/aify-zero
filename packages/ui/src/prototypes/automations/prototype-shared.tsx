import type { RecurrenceRule } from "@workspace/agent-client";
import { weekdayLabel } from "@workspace/ui/blocks/automations/automation-format";
import type { RecurrenceWords } from "@workspace/ui/blocks/automations/automation-format";
import { Button } from "@workspace/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@workspace/ui/components/empty";
import { CalendarClockIcon, PlusIcon } from "@workspace/ui/icons";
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
    hourly: (minute) => t("automations.hourlyAt", { minute }),
    daily: t("automations.form.recurrenceDaily"),
    interval: t("automations.form.recurrenceInterval"),
    monthly: t("automations.form.recurrenceMonthly"),
    weekly: t("automations.form.recurrenceWeekly"),
    weekday: (day) => t(weekdayLabel(day)),
  };

  return scheduleParts(rule, words, copy);
};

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
