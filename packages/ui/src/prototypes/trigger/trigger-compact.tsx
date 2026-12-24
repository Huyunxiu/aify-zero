import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { Switch } from "@workspace/ui/components/switch";
import { cn } from "@workspace/ui/lib/utils";

import { useTriggerCopy } from "./trigger-copy";
import { TriggerProblemsList, TriggerSection } from "./trigger-shared";
import type { TriggerVariantProps } from "./trigger-shared";
import {
  formatRunTime,
  hasTriggerProblem,
  nextTriggerRun,
  triggerProblems,
  WEEKDAYS,
} from "./trigger-state";

const SEGMENT_VALUES = [
  "minute",
  "hour",
  "daily",
  "weekly",
  "monthly",
] as const;

type SegmentValue = (typeof SEGMENT_VALUES)[number];

const segmentOf = (draft: TriggerVariantProps["draft"]): SegmentValue =>
  draft.kind === "interval" ? draft.intervalUnit : draft.kind;

export function CompactTrigger({
  draft,
  now,
  language,
  onChange,
}: TriggerVariantProps) {
  const copy = useTriggerCopy();
  const problems = triggerProblems(draft);
  const nextRun = nextTriggerRun(draft, now);

  const toggleWeekday = (day: number): void => {
    onChange({
      weekdays: draft.weekdays.includes(day)
        ? draft.weekdays.filter((value) => value !== day)
        : [...draft.weekdays, day].toSorted((left, right) => left - right),
    });
  };

  const changeSegment = (value: SegmentValue): void => {
    if (value === "minute" || value === "hour") {
      onChange({ intervalUnit: value, kind: "interval" });

      return;
    }

    onChange({ kind: value });
  };

  return (
    <TriggerSection copy={copy}>
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <SegmentedControl
          onValueChange={(value) => {
            if (value !== null) {
              changeSegment(value);
            }
          }}
          value={segmentOf(draft)}
        >
          {SEGMENT_VALUES.map((value) => (
            <SegmentedControlItem key={value} value={value}>
              {copy.kinds[value]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>

        <div
          className="trigger-swap flex flex-wrap items-center gap-2 text-sm"
          key={`${draft.kind}-${draft.intervalUnit}`}
        >
          {draft.kind === "interval" ? (
            <>
              <span className="text-muted-foreground">{copy.everyLabel}</span>
              <Input
                aria-invalid={problems.interval}
                aria-label={copy.intervalLabel}
                className="h-8 w-20 text-center tabular-nums"
                min={1}
                onChange={(event) => {
                  onChange({ intervalValue: Number(event.target.value) });
                }}
                step={1}
                type="number"
                value={draft.intervalValue}
              />
              <span>
                {copy.unitWord(draft.intervalUnit, draft.intervalValue)}
              </span>
            </>
          ) : null}

          {draft.kind === "daily" ? (
            <>
              <span className="text-muted-foreground">{copy.atLabel}</span>
              <Input
                aria-invalid={problems.at}
                aria-label={copy.timeLabel}
                className="h-8 w-auto tabular-nums"
                onChange={(event) => {
                  onChange({ at: event.target.value });
                }}
                type="time"
                value={draft.at}
              />
            </>
          ) : null}

          {draft.kind === "weekly" ? (
            <>
              <span className="text-muted-foreground">
                {copy.weekdayGroupLabel}
              </span>
              <fieldset
                aria-label={copy.weekdayGroupLabel}
                className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0"
              >
                {WEEKDAYS.map((day) => {
                  const selected = draft.weekdays.includes(day);

                  return (
                    <button
                      aria-label={copy.weekdayName[day]}
                      aria-pressed={selected}
                      className={cn(
                        "inline-flex size-8 items-center justify-center rounded-full border text-sm transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
                        selected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                      key={day}
                      onClick={() => {
                        toggleWeekday(day);
                      }}
                      type="button"
                    >
                      {copy.weekdayShort[day]}
                    </button>
                  );
                })}
              </fieldset>
              {copy.at === "" ? null : (
                <span className="text-muted-foreground">{copy.at}</span>
              )}
              <Input
                aria-invalid={problems.at}
                aria-label={copy.timeLabel}
                className="h-8 w-auto tabular-nums"
                onChange={(event) => {
                  onChange({ at: event.target.value });
                }}
                type="time"
                value={draft.at}
              />
            </>
          ) : null}

          {draft.kind === "monthly" ? (
            <>
              <span className="text-muted-foreground">
                {copy.monthDayLabel}
              </span>
              <Input
                aria-invalid={problems.monthlyDay}
                aria-label={copy.monthDayLabel}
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
              {copy.at === "" ? null : (
                <span className="text-muted-foreground">{copy.at}</span>
              )}
              <Input
                aria-invalid={problems.at}
                aria-label={copy.timeLabel}
                className="h-8 w-auto tabular-nums"
                onChange={(event) => {
                  onChange({ at: event.target.value });
                }}
                type="time"
                value={draft.at}
              />
            </>
          ) : null}
        </div>

        <TriggerProblemsList copy={copy} problems={problems} />

        {draft.kind === "monthly" ? (
          <p className="text-muted-foreground text-xs">{copy.monthRepeats}</p>
        ) : null}

        {hasTriggerProblem(problems) ? null : (
          <p className="text-muted-foreground text-xs">
            {copy.nextRun}:{" "}
            <span className="text-foreground tabular-nums">
              {nextRun === null
                ? copy.noNextRun
                : formatRunTime(
                    nextRun,
                    now,
                    language,
                    copy.today,
                    copy.tomorrow
                  )}
            </span>
          </p>
        )}

        <div className="flex flex-col gap-2 border-t border-border pt-3">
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
