import { Input } from "@workspace/ui/components/input";
import { Switch } from "@workspace/ui/components/switch";
import { CalendarClockIcon, ClockIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";

import { useTriggerCopy } from "./trigger-copy";
import type { TriggerCopy } from "./trigger-copy";
import { TriggerProblemsList, TriggerSection } from "./trigger-shared";
import type { TriggerVariantProps } from "./trigger-shared";
import {
  currentMonth,
  currentWeekDays,
  formatRunTime,
  hasTriggerProblem,
  triggerProblems,
  upcomingTriggerRuns,
  WEEKDAYS,
} from "./trigger-state";

const RAIL_VALUES = ["minute", "hour", "daily", "weekly", "monthly"] as const;

type RailValue = (typeof RAIL_VALUES)[number];

const INTERVAL_PRESETS: Record<"minute" | "hour", readonly number[]> = {
  hour: [1, 2, 4, 6, 12],
  minute: [1, 5, 15, 30, 60],
};

const QUICK_TIMES = ["06:00", "09:00", "12:00", "18:00", "21:00"] as const;

const railValueOf = (draft: TriggerVariantProps["draft"]): RailValue =>
  draft.kind === "interval" ? draft.intervalUnit : draft.kind;

function Chip({
  ariaLabel,
  children,
  onClick,
  pressed,
}: {
  readonly ariaLabel?: string;
  readonly children: React.ReactNode;
  readonly onClick: () => void;
  readonly pressed: boolean;
}) {
  return (
    <button
      aria-label={ariaLabel}
      aria-pressed={pressed}
      className={cn(
        "inline-flex h-7 min-w-7 items-center justify-center rounded-md border px-2 text-sm tabular-nums transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
        pressed
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
      )}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

function TimeField({
  at,
  copy,
  invalid,
  onChange,
}: {
  readonly at: string;
  readonly copy: TriggerCopy;
  readonly invalid: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground text-sm">{copy.atLabel}</span>
      <Input
        aria-invalid={invalid}
        aria-label={copy.timeLabel}
        className="h-9 w-32 text-base tabular-nums"
        onChange={(event) => {
          onChange(event.target.value);
        }}
        type="time"
        value={at}
      />
    </div>
  );
}

export function CalendarTrigger({
  draft,
  now,
  language,
  onChange,
}: TriggerVariantProps) {
  const copy = useTriggerCopy();
  const problems = triggerProblems(draft);
  const upcoming = upcomingTriggerRuns(draft, now, 3);
  const weekDays = currentWeekDays(now);
  const month = currentMonth(now);
  const monthLabel = new Intl.DateTimeFormat(language, {
    month: "long",
    year: "numeric",
  }).format(new Date(month.year, month.month, 1));

  const changeRail = (value: RailValue): void => {
    if (value === "minute" || value === "hour") {
      onChange({ intervalUnit: value, kind: "interval" });

      return;
    }

    onChange({ kind: value });
  };

  const toggleWeekday = (day: number): void => {
    onChange({
      weekdays: draft.weekdays.includes(day)
        ? draft.weekdays.filter((value) => value !== day)
        : [...draft.weekdays, day].toSorted((left, right) => left - right),
    });
  };

  return (
    <TriggerSection copy={copy}>
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="grid gap-1.5 p-1.5 md:grid-cols-[190px_1fr]">
          <fieldset
            aria-label={copy.trigger}
            className="m-0 flex min-w-0 flex-col gap-0.5 border-0 p-1.5"
          >
            {RAIL_VALUES.map((value) => {
              const active = railValueOf(draft) === value;

              return (
                <button
                  aria-pressed={active}
                  className={cn(
                    "flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
                    active
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                  key={value}
                  onClick={() => {
                    changeRail(value);
                  }}
                  type="button"
                >
                  {value === "minute" || value === "hour" ? (
                    <ClockIcon aria-hidden className="size-4 opacity-70" />
                  ) : (
                    <CalendarClockIcon
                      aria-hidden
                      className="size-4 opacity-70"
                    />
                  )}
                  {copy.kinds[value]}
                </button>
              );
            })}
          </fieldset>

          <div
            className="trigger-swap flex flex-col gap-4 p-2.5"
            key={`${draft.kind}-${draft.intervalUnit}`}
          >
            {draft.kind === "interval" ? (
              <>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
                  <span className="text-muted-foreground text-sm">
                    {copy.everyLabel}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      aria-label={copy.intervalDecrease}
                      className="inline-flex size-9 items-center justify-center rounded-lg border border-border bg-background text-lg transition-colors duration-150 ease-out hover:bg-accent focus-visible:outline-1 focus-visible:outline-primary"
                      onClick={() => {
                        onChange({
                          intervalValue: Math.max(1, draft.intervalValue - 1),
                        });
                      }}
                      type="button"
                    >
                      −
                    </button>
                    <Input
                      aria-invalid={problems.interval}
                      aria-label={copy.intervalLabel}
                      className="h-11 w-20 text-center font-semibold text-2xl tabular-nums"
                      min={1}
                      onChange={(event) => {
                        onChange({
                          intervalValue: Number(event.target.value),
                        });
                      }}
                      step={1}
                      type="number"
                      value={draft.intervalValue}
                    />
                    <button
                      aria-label={copy.intervalIncrease}
                      className="inline-flex size-9 items-center justify-center rounded-lg border border-border bg-background text-lg transition-colors duration-150 ease-out hover:bg-accent focus-visible:outline-1 focus-visible:outline-primary"
                      onClick={() => {
                        onChange({ intervalValue: draft.intervalValue + 1 });
                      }}
                      type="button"
                    >
                      +
                    </button>
                  </div>
                  <span className="text-muted-foreground text-sm">
                    {copy.unitWord(draft.intervalUnit, draft.intervalValue)}
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="text-muted-foreground text-xs">
                    {copy.quickPicks}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {INTERVAL_PRESETS[draft.intervalUnit].map((value) => (
                      <Chip
                        ariaLabel={`${value} ${copy.unitWord(draft.intervalUnit, value)}`}
                        key={value}
                        onClick={() => {
                          onChange({ intervalValue: value });
                        }}
                        pressed={draft.intervalValue === value}
                      >
                        {value}
                      </Chip>
                    ))}
                  </div>
                </div>
              </>
            ) : null}

            {draft.kind === "daily" ? (
              <>
                <TimeField
                  at={draft.at}
                  copy={copy}
                  invalid={problems.at}
                  onChange={(at) => {
                    onChange({ at });
                  }}
                />
                <div className="flex flex-col gap-1.5">
                  <span className="text-muted-foreground text-xs">
                    {copy.quickPicks}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_TIMES.map((time) => (
                      <Chip
                        key={time}
                        onClick={() => {
                          onChange({ at: time });
                        }}
                        pressed={draft.at === time}
                      >
                        {time}
                      </Chip>
                    ))}
                  </div>
                </div>
              </>
            ) : null}

            {draft.kind === "weekly" ? (
              <>
                <div className="flex flex-col gap-2">
                  <fieldset
                    aria-label={copy.weekdayGroupLabel}
                    className="m-0 grid min-w-0 grid-cols-7 gap-1.5 border-0 p-0"
                  >
                    {weekDays.map((day, index) => {
                      const selected = draft.weekdays.includes(day.weekday);

                      return (
                        <button
                          aria-label={`${copy.weekdayName[day.weekday]} ${day.date}`}
                          aria-pressed={selected}
                          className={cn(
                            "trigger-tile flex flex-col items-center gap-0.5 rounded-lg border px-1 py-2 transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
                            selected
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                          )}
                          key={day.weekday}
                          onClick={() => {
                            toggleWeekday(day.weekday);
                          }}
                          style={{ animationDelay: `${index * 14}ms` }}
                          type="button"
                        >
                          <span className="font-medium text-sm">
                            {copy.weekdayShort[day.weekday]}
                          </span>
                          <span className="text-xs tabular-nums opacity-70">
                            {day.date}
                          </span>
                        </button>
                      );
                    })}
                  </fieldset>
                  <p className="text-muted-foreground text-xs">
                    {copy.weekRepeats}
                  </p>
                </div>
                <TimeField
                  at={draft.at}
                  copy={copy}
                  invalid={problems.at}
                  onChange={(at) => {
                    onChange({ at });
                  }}
                />
              </>
            ) : null}

            {draft.kind === "monthly" ? (
              <>
                <div className="flex flex-col gap-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-sm">{monthLabel}</span>
                    <span className="text-muted-foreground text-xs">
                      {copy.monthDayLabel}
                    </span>
                  </div>
                  <fieldset
                    aria-label={copy.monthDayLabel}
                    className="m-0 grid min-w-0 grid-cols-7 gap-1 border-0 p-0 text-center"
                  >
                    {WEEKDAYS.map((day) => (
                      <span className="text-muted-foreground text-xs" key={day}>
                        {copy.weekdayShort[day]}
                      </span>
                    ))}
                    {Array.from({ length: month.leading }, (_, index) => (
                      <span key={`blank-${index}`} />
                    ))}
                    {Array.from({ length: month.days }, (_, index) => {
                      const day = index + 1;
                      const selected = draft.monthlyDay === day;

                      return (
                        <button
                          aria-label={String(day)}
                          aria-pressed={selected}
                          className={cn(
                            "mx-auto inline-flex size-8 items-center justify-center rounded-md text-sm tabular-nums transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
                            selected
                              ? "bg-primary text-primary-foreground"
                              : "text-foreground hover:bg-accent"
                          )}
                          key={day}
                          onClick={() => {
                            onChange({ monthlyDay: day });
                          }}
                          type="button"
                        >
                          {day}
                        </button>
                      );
                    })}
                  </fieldset>
                  <p className="text-muted-foreground text-xs">
                    {copy.monthRepeats}
                  </p>
                </div>
                <TimeField
                  at={draft.at}
                  copy={copy}
                  invalid={problems.at}
                  onChange={(at) => {
                    onChange({ at });
                  }}
                />
              </>
            ) : null}

            <TriggerProblemsList copy={copy} problems={problems} />

            {hasTriggerProblem(problems) ? null : (
              <div className="flex flex-col gap-2 border-t border-border pt-3">
                <span className="text-muted-foreground text-xs">
                  {copy.nextRuns}
                </span>
                {upcoming.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    {copy.noNextRun}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-1 text-sm tabular-nums">
                    {upcoming.map((run) => (
                      <li className="flex items-center gap-2" key={run}>
                        <span
                          aria-hidden
                          className="size-1.5 shrink-0 rounded-full bg-primary/60"
                        />
                        {formatRunTime(
                          run,
                          now,
                          language,
                          copy.today,
                          copy.tomorrow
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-border p-4">
          <label className="flex items-center gap-2 text-sm">
            <Switch
              aria-label={copy.windowTitle}
              checked={draft.windowEnabled}
              onCheckedChange={(checked) => {
                onChange({ windowEnabled: checked });
              }}
              size="sm"
            />
            <span>{copy.windowTitle}</span>
          </label>
          {draft.windowEnabled ? (
            <div className="trigger-rise flex flex-col gap-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-muted-foreground text-xs">
                  {copy.windowStart}
                  <Input
                    aria-invalid={problems.window}
                    aria-label={copy.windowStart}
                    onChange={(event) => {
                      onChange({ startsAt: event.target.value });
                    }}
                    type="datetime-local"
                    value={draft.startsAt}
                  />
                </label>
                <label className="flex flex-col gap-1 text-muted-foreground text-xs">
                  {copy.windowEnd}
                  <Input
                    aria-invalid={problems.window}
                    aria-label={copy.windowEnd}
                    onChange={(event) => {
                      onChange({ endsAt: event.target.value });
                    }}
                    type="datetime-local"
                    value={draft.endsAt}
                  />
                </label>
              </div>
              <p className="text-muted-foreground text-xs">{copy.windowHint}</p>
            </div>
          ) : null}
        </div>
      </div>
    </TriggerSection>
  );
}
