import {
  nextAutomationFiring,
  resolveRecurrence,
  timeZoneOrHost,
} from "@workspace/agent-client";
import type { Automation } from "@workspace/agent-client";
import { DateTimeInput } from "@workspace/ui/components/date-time-input";
import { FieldError } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { Switch } from "@workspace/ui/components/switch";
import { TimeInput } from "@workspace/ui/components/time-input";
import { cn } from "@workspace/ui/lib/utils";
import { useTranslation } from "react-i18next";

import { describeNextRun, WEEKDAY_LABELS } from "./automation-format";
import {
  triggerDraftProblems,
  triggerDraftRecurrence,
  triggerDraftWindow,
  triggerDraftWindowOn,
  triggerPreviewFrom,
} from "./automation-trigger-state";
import type { TriggerDraft, TriggerProblem } from "./automation-trigger-state";

const SEGMENTS = [
  "minute",
  "hour",
  "hourly",
  "daily",
  "weekly",
  "monthly",
] as const;

type Segment = (typeof SEGMENTS)[number];

const segmentOf = (draft: TriggerDraft): Segment =>
  draft.recurrenceKind === "interval"
    ? draft.intervalUnit
    : draft.recurrenceKind;

/** The Compact trigger editor of one Automation. */
export function AutomationTriggerEditor({
  automation,
  draft,
  onChange,
  timeZone,
}: {
  readonly automation: Automation | null;
  readonly draft: TriggerDraft;
  readonly onChange: (patch: Partial<TriggerDraft>) => void;
  readonly timeZone: string | null | undefined;
}) {
  const { i18n, t } = useTranslation();
  const problems = triggerDraftProblems(draft, automation);
  const problemSet = new Set(problems);
  const windowInvalid = problemSet.has("window");
  const shownProblems = problems.filter((problem) => problem !== "window");
  const previewZone = timeZoneOrHost(timeZone);
  const now = Date.now();

  let nextRun: number | null = null;

  if (problems.length === 0) {
    const rule = resolveRecurrence(
      triggerDraftRecurrence(draft, previewZone),
      previewZone
    );
    const window = triggerDraftWindow(draft, automation);

    nextRun = nextAutomationFiring(
      { recurrence: rule, ...window },
      { from: triggerPreviewFrom(draft, automation, now), after: now }
    ).inWindow;
  }

  const segmentLabels: Record<Segment, string> = {
    minute: t("automations.form.recurrenceMinutes"),
    hour: t("automations.form.recurrenceHours"),
    hourly: t("automations.form.recurrenceHourly"),
    daily: t("automations.form.recurrenceDaily"),
    weekly: t("automations.form.recurrenceWeekly"),
    monthly: t("automations.form.recurrenceMonthly"),
  };

  const problemMessages: Record<TriggerProblem, string> = {
    interval: t("automations.form.invalidInterval"),
    minute: t("automations.form.invalidMinute"),
    at: t("automations.form.invalidTime"),
    weekdays: t("automations.form.invalidWeekdays"),
    monthlyDay: t("automations.form.invalidMonthDay"),
    window: t("automations.form.invalidWindow"),
  };

  const changeSegment = (value: Segment): void => {
    if (value === "minute" || value === "hour") {
      onChange({ intervalUnit: value, recurrenceKind: "interval" });

      return;
    }

    onChange({ recurrenceKind: value });
  };

  const toggleWeekday = (day: number): void => {
    onChange({
      weekdays: draft.weekdays.includes(day)
        ? draft.weekdays.filter((value) => value !== day)
        : [...draft.weekdays, day].toSorted((left, right) => left - right),
    });
  };

  const timeZoneText =
    timeZone === undefined
      ? ""
      : timeZone === null
        ? `: ${t("automations.form.timeZoneHost")}`
        : `: ${timeZone} · ${t("automations.form.timeZoneHint")}`;

  const atWord = t("automations.form.at");
  const windowCalendarLabels = {
    chooseDate: t("automations.form.chooseDate"),
    nextMonth: t("automations.form.nextMonth"),
    previousMonth: t("automations.form.previousMonth"),
  };
  const timeInput = (
    <TimeInput
      aria-invalid={problemSet.has("at")}
      aria-label={t("automations.form.time")}
      onValueChange={(value) => {
        onChange({ at: value ?? "" });
      }}
      value={draft.at}
    />
  );

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="font-medium text-muted-foreground text-xs">
          {t("automations.overview.trigger")}
        </h2>
        <span className="text-muted-foreground text-xs">
          {t("automations.form.timeZone")}
          {timeZoneText}
        </span>
      </div>

      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <SegmentedControl
          onValueChange={(value) => {
            if (value !== null) {
              changeSegment(value);
            }
          }}
          value={segmentOf(draft)}
        >
          {SEGMENTS.map((value) => (
            <SegmentedControlItem key={value} value={value}>
              {segmentLabels[value]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          {draft.recurrenceKind === "interval" ? (
            <>
              <span className="text-muted-foreground">
                {t("automations.overview.every")}
              </span>
              <Input
                aria-invalid={problemSet.has("interval")}
                aria-label={t("automations.form.intervalAmount")}
                className="h-8 w-20 text-center tabular-nums"
                min={0}
                onChange={(event) => {
                  onChange({ intervalValue: Number(event.target.value) });
                }}
                step={1}
                type="number"
                value={draft.intervalValue}
              />
              <span>
                {t(`automations.overview.units.${draft.intervalUnit}`, {
                  count: draft.intervalValue,
                })}
              </span>
            </>
          ) : null}

          {draft.recurrenceKind === "hourly" ? (
            <>
              <span className="text-muted-foreground">
                {t("automations.form.hourlyMinutePrefix")}
              </span>
              <Input
                aria-invalid={problemSet.has("minute")}
                aria-label={t("automations.form.hourlyMinute")}
                className="h-8 w-20 text-center tabular-nums"
                max={59}
                min={0}
                onChange={(event) => {
                  onChange({ minute: Number(event.target.value) });
                }}
                step={1}
                type="number"
                value={draft.minute}
              />
              <span className="text-muted-foreground">
                {t("automations.form.hourlyMinuteSuffix")}
              </span>
            </>
          ) : null}

          {draft.recurrenceKind === "daily" ? (
            <>
              <span className="text-muted-foreground">
                {t("automations.form.atLabel")}
              </span>
              {timeInput}
            </>
          ) : null}

          {draft.recurrenceKind === "weekly" ? (
            <>
              <span className="text-muted-foreground">
                {t("automations.form.weekdays")}
              </span>
              <fieldset
                aria-label={t("automations.form.weekdays")}
                className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0"
              >
                {WEEKDAY_LABELS.map((entry) => {
                  const selected = draft.weekdays.includes(entry.day);

                  return (
                    <button
                      aria-pressed={selected}
                      className={cn(
                        "inline-flex size-8 items-center justify-center rounded-full border text-sm transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
                        selected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                      key={entry.day}
                      onClick={() => {
                        toggleWeekday(entry.day);
                      }}
                      type="button"
                    >
                      {t(entry.key)}
                    </button>
                  );
                })}
              </fieldset>
              {atWord === "" ? null : (
                <span className="text-muted-foreground">{atWord}</span>
              )}
              {timeInput}
            </>
          ) : null}

          {draft.recurrenceKind === "monthly" ? (
            <>
              <span className="text-muted-foreground">
                {t("automations.form.monthDay")}
              </span>
              <Input
                aria-invalid={problemSet.has("monthlyDay")}
                aria-label={t("automations.form.monthDay")}
                className="h-8 w-20 text-center tabular-nums"
                max={31}
                min={1}
                onChange={(event) => {
                  onChange({ monthlyDay: Number(event.target.value) });
                }}
                step={1}
                type="number"
                value={draft.monthlyDay}
              />
              {atWord === "" ? null : (
                <span className="text-muted-foreground">{atWord}</span>
              )}
              {timeInput}
            </>
          ) : null}
        </div>

        {shownProblems.length === 0 ? null : (
          <div className="flex flex-col gap-1" role="alert">
            {shownProblems.map((problem) => (
              <FieldError
                errors={[{ message: problemMessages[problem] }]}
                key={problem}
              />
            ))}
          </div>
        )}

        {draft.recurrenceKind === "monthly" ? (
          <p className="text-muted-foreground text-xs">
            {t("automations.form.monthHint")}
          </p>
        ) : null}

        {problems.length === 0 ? (
          <p className="text-muted-foreground text-xs">
            {t("automations.form.nextRun")}:{" "}
            <span className="text-foreground tabular-nums">
              {nextRun === null
                ? t("automations.form.noNextRun")
                : describeNextRun(nextRun, now, i18n.language, {
                    today: t("automations.today"),
                    tomorrow: t("automations.tomorrow"),
                  })}
            </span>
          </p>
        ) : null}

        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <label className="flex items-center gap-2 text-sm">
            <Switch
              aria-label={t("automations.form.windowTitle")}
              checked={draft.windowEnabled}
              onCheckedChange={(checked) => {
                onChange(
                  checked
                    ? triggerDraftWindowOn(draft, Date.now())
                    : { endsAt: "", startsAt: "", windowEnabled: false }
                );
              }}
              size="sm"
            />
            <span>{t("automations.form.windowTitle")}</span>
          </label>
          {draft.windowEnabled ? (
            <div className="flex flex-col gap-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="flex flex-col gap-1 text-muted-foreground text-xs">
                  {t("automations.form.windowStart")}
                  <DateTimeInput
                    invalid={problemSet.has("window")}
                    labels={{
                      ...windowCalendarLabels,
                      date: t("automations.form.windowStartDate"),
                      time: t("automations.form.windowStartTime"),
                    }}
                    onChange={(value) => {
                      onChange({ startsAt: value });
                    }}
                    value={draft.startsAt}
                  />
                </div>
                <div className="flex flex-col gap-1 text-muted-foreground text-xs">
                  {t("automations.form.windowEnd")}
                  <DateTimeInput
                    invalid={problemSet.has("window")}
                    labels={{
                      ...windowCalendarLabels,
                      date: t("automations.form.windowEndDate"),
                      time: t("automations.form.windowEndTime"),
                    }}
                    onChange={(value) => {
                      onChange({ endsAt: value });
                    }}
                    value={draft.endsAt}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                <p className="text-muted-foreground">
                  {t("automations.form.windowHint")}
                </p>
                {windowInvalid ? (
                  <p className="ml-auto text-destructive" role="alert">
                    {problemMessages.window}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
