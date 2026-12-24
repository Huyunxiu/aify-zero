import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTransparentTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Switch } from "@workspace/ui/components/switch";
import { ChevronDownIcon } from "@workspace/ui/icons";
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

const TOKEN_INPUT_CLASS =
  "h-7 w-auto rounded-none border-0 border-b border-border bg-transparent px-0 text-center font-semibold text-lg tabular-nums shadow-none focus-visible:border-primary aria-invalid:border-destructive dark:bg-transparent";

const sentenceValueOf = (draft: TriggerVariantProps["draft"]): string =>
  draft.kind === "interval" ? draft.intervalUnit : draft.kind;

function ClockToken({
  at,
  invalid,
  label,
  onChange,
}: {
  readonly at: string;
  readonly invalid: boolean;
  readonly label: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Input
      aria-invalid={invalid}
      aria-label={label}
      className={TOKEN_INPUT_CLASS}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      type="time"
      value={at}
    />
  );
}

export function SentenceTrigger({
  draft,
  now,
  language,
  onChange,
}: TriggerVariantProps) {
  const copy = useTriggerCopy();
  const problems = triggerProblems(draft);
  const nextRun = nextTriggerRun(draft, now);

  const wordOf = (value: string): string => {
    if (value === "minute" || value === "hour") {
      return copy.unitWord(value, draft.intervalValue);
    }

    if (value === "daily" || value === "weekly" || value === "monthly") {
      return copy.kindWord(value);
    }

    return value;
  };

  const changeKind = (value: string | null): void => {
    if (value === "minute" || value === "hour") {
      onChange({ intervalUnit: value, kind: "interval" });

      return;
    }

    if (value === "daily" || value === "weekly" || value === "monthly") {
      onChange({ kind: value });
    }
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
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <div
          className="trigger-swap flex flex-wrap items-center gap-x-1.5 gap-y-2 text-lg"
          key={`${draft.kind}-${draft.intervalUnit}`}
        >
          {copy.runPrefix === "" ? null : <span>{copy.runPrefix}</span>}
          <span>{copy.every}</span>

          {draft.kind === "interval" ? (
            <Input
              aria-invalid={problems.interval}
              aria-label={copy.intervalLabel}
              className={cn(TOKEN_INPUT_CLASS, "w-14")}
              min={1}
              onChange={(event) => {
                onChange({ intervalValue: Number(event.target.value) });
              }}
              step={1}
              type="number"
              value={draft.intervalValue}
            />
          ) : null}

          <Select onValueChange={changeKind} value={sentenceValueOf(draft)}>
            <SelectTransparentTrigger
              aria-label={copy.trigger}
              className="inline-flex h-7 items-center gap-0.5 rounded-md px-1 font-semibold text-foreground text-lg underline decoration-border decoration-2 underline-offset-[6px] transition-colors hover:bg-accent focus-visible:outline-1 focus-visible:outline-primary"
            >
              <SelectValue>{({ value }) => wordOf(String(value))}</SelectValue>
              <ChevronDownIcon
                aria-hidden
                className="size-3.5 text-muted-foreground"
              />
            </SelectTransparentTrigger>
            <SelectContent align="start">
              <SelectItem value="minute">{copy.kinds.minute}</SelectItem>
              <SelectItem value="hour">{copy.kinds.hour}</SelectItem>
              <SelectItem value="daily">{copy.kinds.daily}</SelectItem>
              <SelectItem value="weekly">{copy.kinds.weekly}</SelectItem>
              <SelectItem value="monthly">{copy.kinds.monthly}</SelectItem>
            </SelectContent>
          </Select>

          {draft.kind === "daily" ? (
            <>
              {copy.at === "" ? null : (
                <span className="text-muted-foreground">{copy.at}</span>
              )}
              <ClockToken
                at={draft.at}
                invalid={problems.at}
                label={copy.timeLabel}
                onChange={(at) => {
                  onChange({ at });
                }}
              />
            </>
          ) : null}

          {draft.kind === "weekly" ? (
            <>
              {copy.weekOn === "" ? null : (
                <span className="text-muted-foreground">{copy.weekOn}</span>
              )}
              <fieldset
                aria-label={copy.weekdayGroupLabel}
                className="m-0 inline-flex min-w-0 items-center gap-1 border-0 p-0"
              >
                {WEEKDAYS.map((day) => {
                  const selected = draft.weekdays.includes(day);

                  return (
                    <button
                      aria-label={copy.weekdayName[day]}
                      aria-pressed={selected}
                      className={cn(
                        "inline-flex size-7 items-center justify-center rounded-full border font-medium text-sm transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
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
              <ClockToken
                at={draft.at}
                invalid={problems.at}
                label={copy.timeLabel}
                onChange={(at) => {
                  onChange({ at });
                }}
              />
            </>
          ) : null}

          {draft.kind === "monthly" ? (
            <>
              {copy.onDay === "" ? null : (
                <span className="text-muted-foreground">{copy.onDay}</span>
              )}
              <Input
                aria-invalid={problems.monthlyDay}
                aria-label={copy.monthDayLabel}
                className={cn(TOKEN_INPUT_CLASS, "w-14")}
                max={31}
                min={1}
                onChange={(event) => {
                  onChange({ monthlyDay: Number(event.target.value) });
                }}
                step={1}
                type="number"
                value={draft.monthlyDay}
              />
              {copy.daySuffix === "" ? null : <span>{copy.daySuffix}</span>}
              {copy.at === "" ? null : (
                <span className="text-muted-foreground">{copy.at}</span>
              )}
              <ClockToken
                at={draft.at}
                invalid={problems.at}
                label={copy.timeLabel}
                onChange={(at) => {
                  onChange({ at });
                }}
              />
            </>
          ) : null}

          {copy.runSuffix(draft.kind === "interval") === "" ? null : (
            <span>{copy.runSuffix(draft.kind === "interval")}</span>
          )}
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
              <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-sm">
                <span className="text-muted-foreground">{copy.windowFrom}</span>
                <Input
                  aria-invalid={problems.window}
                  aria-label={copy.windowStart}
                  className="h-8 w-auto"
                  onChange={(event) => {
                    onChange({ startsAt: event.target.value });
                  }}
                  type="datetime-local"
                  value={draft.startsAt}
                />
                <span className="text-muted-foreground">
                  {copy.windowUntil}
                </span>
                <Input
                  aria-invalid={problems.window}
                  aria-label={copy.windowEnd}
                  className="h-8 w-auto"
                  onChange={(event) => {
                    onChange({ endsAt: event.target.value });
                  }}
                  type="datetime-local"
                  value={draft.endsAt}
                />
                <button
                  className="rounded-md px-1.5 py-0.5 text-muted-foreground text-xs underline underline-offset-2 transition-colors hover:text-foreground focus-visible:outline-1 focus-visible:outline-primary"
                  onClick={() => {
                    onChange({ endsAt: "", startsAt: "" });
                  }}
                  type="button"
                >
                  {copy.clear}
                </button>
              </div>
              <p className="text-muted-foreground text-xs">{copy.windowHint}</p>
            </div>
          ) : null}
        </div>
      </div>
    </TriggerSection>
  );
}
