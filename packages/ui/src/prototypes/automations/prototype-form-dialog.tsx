import type {
  AutomationOutputMode,
  RecurrenceRule,
} from "@workspace/agent-client";
import {
  AUTOMATION_CLOCK_TIME_PATTERN,
  AUTOMATION_NAME_MAX_LENGTH,
  AUTOMATION_PROMPT_MAX_LENGTH,
  MIN_AUTOMATION_INTERVAL_SECONDS,
} from "@workspace/agent-client";
import {
  deriveAutomationName,
  WEEKDAY_LABELS,
} from "@workspace/ui/blocks/automations/automation-format";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import {
  RadioGroup,
  RadioGroupItem,
} from "@workspace/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Switch } from "@workspace/ui/components/switch";
import { Textarea } from "@workspace/ui/components/textarea";
import { useState } from "react";
import type { ReactNode, SubmitEventHandler } from "react";
import { useTranslation } from "react-i18next";

import {
  nextDueFor,
  PROTOTYPE_BOTS,
  PROTOTYPE_PROJECTS,
  PROTOTYPE_TIME_ZONE,
} from "./prototype-data";
import type { PrototypeAutomation } from "./prototype-data";

type RecurrenceKind = RecurrenceRule["type"];

type FormErrors = {
  at?: string;
  interval?: string;
  prompt?: string;
  weekdays?: string;
};

const labelOf = (labels: Map<string, string>, value: unknown): string =>
  labels.get(String(value)) ?? "";

function FieldLabel({
  children,
  htmlFor,
}: {
  readonly children: ReactNode;
  readonly htmlFor: string;
}) {
  return (
    <label
      className="font-medium text-muted-foreground text-xs"
      htmlFor={htmlFor}
    >
      {children}
    </label>
  );
}

function GroupLabel({ children }: { readonly children: ReactNode }) {
  return (
    <span className="font-medium text-muted-foreground text-xs">
      {children}
    </span>
  );
}

export function AutomationFormDialog({
  automation,
  onClose,
  onSave,
}: {
  readonly automation: PrototypeAutomation | null;
  readonly onClose: () => void;
  readonly onSave: (automation: PrototypeAutomation) => void;
}) {
  const { t } = useTranslation();
  const initialRecurrence = automation?.recurrence;
  const [name, setName] = useState(automation?.name ?? "");
  const [prompt, setPrompt] = useState(automation?.prompt ?? "");
  const [botName, setBotName] = useState(automation?.botName ?? "Aify");
  const [projectName, setProjectName] = useState<string | null>(
    automation?.projectName ?? null
  );
  const [outputMode, setOutputMode] = useState<AutomationOutputMode>(
    automation?.outputMode ?? "merged"
  );
  const [recurrenceKind, setRecurrenceKind] = useState<RecurrenceKind>(
    initialRecurrence?.type ?? "daily"
  );
  const [at, setAt] = useState(
    initialRecurrence?.type === "daily" || initialRecurrence?.type === "weekly"
      ? initialRecurrence.at
      : "09:00"
  );
  const [weekdays, setWeekdays] = useState<number[]>(
    initialRecurrence?.type === "weekly"
      ? initialRecurrence.weekdays
      : [1, 2, 3, 4, 5]
  );
  const [everySeconds, setEverySeconds] = useState(
    initialRecurrence?.type === "interval"
      ? initialRecurrence.everySeconds
      : 3600
  );
  const [timeZone] = useState(
    initialRecurrence?.type === "daily" || initialRecurrence?.type === "weekly"
      ? initialRecurrence.timeZone
      : PROTOTYPE_TIME_ZONE
  );
  const [enabled, setEnabled] = useState(automation?.enabled ?? true);
  const [errors, setErrors] = useState<FormErrors>({});

  const botLabels = new Map(PROTOTYPE_BOTS.map((bot) => [bot, bot]));
  const projectLabels = new Map<string, string>([
    ["none", t("automations.noProject")],
    ...PROTOTYPE_PROJECTS.map((project): [string, string] => [
      project,
      project,
    ]),
  ]);
  const recurrenceLabels = new Map<string, string>([
    ["daily", t("automations.form.recurrenceDaily")],
    ["weekly", t("automations.form.recurrenceWeekly")],
    ["interval", t("automations.form.recurrenceInterval")],
  ]);
  const showsClock = recurrenceKind !== "interval";
  const editing = automation !== null;

  const toggleWeekday = (day: number, checked: boolean): void => {
    setWeekdays((previous) =>
      checked
        ? [...new Set([...previous, day])].toSorted(
            (left, right) => left - right
          )
        : previous.filter((value) => value !== day)
    );
  };

  const handleSubmit: SubmitEventHandler<HTMLFormElement> = (event) => {
    event.preventDefault();

    const nextErrors: FormErrors = {};
    const trimmedPrompt = prompt.trim();

    if (trimmedPrompt === "") {
      nextErrors.prompt = t("automations.form.promptRequired");
    }

    if (showsClock && !AUTOMATION_CLOCK_TIME_PATTERN.test(at)) {
      nextErrors.at = t("automations.form.invalidTime");
    }

    if (
      recurrenceKind === "interval" &&
      everySeconds < MIN_AUTOMATION_INTERVAL_SECONDS
    ) {
      nextErrors.interval = t("automations.form.invalidInterval");
    }

    if (recurrenceKind === "weekly" && weekdays.length === 0) {
      nextErrors.weekdays = t("automations.form.invalidWeekdays");
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);

      return;
    }

    let recurrence: RecurrenceRule;

    if (recurrenceKind === "interval") {
      recurrence = { type: "interval", everySeconds };
    } else if (recurrenceKind === "weekly") {
      recurrence = {
        type: "weekly",
        at,
        weekdays: [...weekdays].toSorted((left, right) => left - right),
        timeZone,
      };
    } else {
      recurrence = { type: "daily", at, timeZone };
    }

    const trimmedName = name.trim();
    const now = Date.now();

    onSave({
      id: automation?.id ?? `automation-${now}`,
      name:
        trimmedName === "" ? deriveAutomationName(trimmedPrompt) : trimmedName,
      prompt: trimmedPrompt,
      botName,
      projectName,
      outputMode,
      recurrence,
      enabled,
      dueAt: nextDueFor(recurrence, now),
      waitReview: automation?.waitReview ?? 0,
      unread: automation?.unread ?? 0,
      sessionCount: automation?.sessionCount ?? 0,
      lastActivity: automation?.lastActivity ?? 0,
      sourceSessionId: automation?.sourceSessionId ?? null,
    });
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <DialogContent
        className="flex max-h-[min(46rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0"
        size="large"
      >
        <DialogHeader className="px-6 pt-5 pb-3">
          <DialogTitle>
            {editing ? t("automations.edit") : t("automations.newAutomation")}
          </DialogTitle>
        </DialogHeader>

        <form
          className="min-h-0 flex-1 overflow-y-auto px-6 pb-5"
          id="prototype-automation-form"
          onSubmit={handleSubmit}
        >
          <div className="grid gap-4">
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="prototype-automation-name">
                {t("automations.form.name")}
              </FieldLabel>
              <Input
                autoFocus={!editing}
                id="prototype-automation-name"
                maxLength={AUTOMATION_NAME_MAX_LENGTH}
                onChange={(event) => {
                  setName(event.target.value);
                }}
                placeholder={t("automations.form.namePlaceholder")}
                value={name}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor="prototype-automation-prompt">
                {t("automations.form.prompt")}
              </FieldLabel>
              <Textarea
                aria-invalid={Boolean(errors.prompt)}
                id="prototype-automation-prompt"
                maxLength={AUTOMATION_PROMPT_MAX_LENGTH}
                onChange={(event) => {
                  setPrompt(event.target.value);
                }}
                placeholder={t("automations.form.promptPlaceholder")}
                rows={6}
                value={prompt}
              />
              {errors.prompt === undefined ? null : (
                <p className="text-destructive text-xs">{errors.prompt}</p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="flex flex-col gap-1.5">
                <GroupLabel>{t("automations.form.bot")}</GroupLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setBotName(value);
                    }
                  }}
                  value={botName}
                >
                  <SelectTrigger
                    aria-label={t("automations.form.bot")}
                    className="w-full"
                  >
                    <SelectValue>
                      {({ value }) => labelOf(botLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {PROTOTYPE_BOTS.map((bot) => (
                      <SelectItem key={bot} value={bot}>
                        {bot}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5">
                <GroupLabel>{t("automations.columnProject")}</GroupLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setProjectName(value === "none" ? null : value);
                    }
                  }}
                  value={projectName ?? "none"}
                >
                  <SelectTrigger
                    aria-label={t("automations.columnProject")}
                    className="w-full"
                  >
                    <SelectValue>
                      {({ value }) => labelOf(projectLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {[...projectLabels.entries()].map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <GroupLabel>{t("automations.form.schedule")}</GroupLabel>
              <div className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-2">
                <Select
                  onValueChange={(value: string | null) => {
                    if (
                      value === "daily" ||
                      value === "weekly" ||
                      value === "interval"
                    ) {
                      setRecurrenceKind(value);
                    }
                  }}
                  value={recurrenceKind}
                >
                  <SelectTrigger
                    aria-label={t("automations.form.recurrence")}
                    className="w-full"
                  >
                    <SelectValue>
                      {({ value }) => labelOf(recurrenceLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {[...recurrenceLabels.entries()].map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {showsClock ? (
                  <Input
                    aria-invalid={Boolean(errors.at)}
                    aria-label={t("automations.form.time")}
                    className="tabular-nums"
                    onChange={(event) => {
                      setAt(event.target.value);
                    }}
                    value={at}
                  />
                ) : (
                  <Input
                    aria-invalid={Boolean(errors.interval)}
                    aria-label={t("automations.form.everySeconds")}
                    className="tabular-nums"
                    min={MIN_AUTOMATION_INTERVAL_SECONDS}
                    onChange={(event) => {
                      setEverySeconds(Number(event.target.value));
                    }}
                    type="number"
                    value={everySeconds}
                  />
                )}
              </div>

              {errors.at === undefined ? null : (
                <p className="text-destructive text-xs">{errors.at}</p>
              )}
              {errors.interval === undefined ? null : (
                <p className="text-destructive text-xs">{errors.interval}</p>
              )}

              {recurrenceKind === "weekly" ? (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {WEEKDAY_LABELS.map((day) => (
                    <label
                      className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 text-xs"
                      key={day.day}
                    >
                      <Checkbox
                        checked={weekdays.includes(day.day)}
                        onCheckedChange={(checked) => {
                          toggleWeekday(day.day, checked === true);
                        }}
                      />
                      {t(day.key)}
                    </label>
                  ))}
                </div>
              ) : null}

              {errors.weekdays === undefined ? null : (
                <p className="text-destructive text-xs">{errors.weekdays}</p>
              )}
            </div>

            <div className="grid grid-cols-[minmax(0,1fr)_10rem] gap-4">
              <div className="flex flex-col gap-1.5">
                <GroupLabel>{t("automations.form.outputMode")}</GroupLabel>
                <RadioGroup
                  aria-label={t("automations.form.outputMode")}
                  onValueChange={(value) => {
                    if (value === "merged" || value === "isolated") {
                      setOutputMode(value);
                    }
                  }}
                  value={outputMode}
                >
                  <RadioGroupItem value="merged">
                    {t("automations.form.outputMerged")}
                  </RadioGroupItem>
                  <RadioGroupItem value="isolated">
                    {t("automations.form.outputIsolated")}
                  </RadioGroupItem>
                </RadioGroup>
              </div>

              <div className="flex items-center justify-between gap-3 self-end pb-0.5">
                <label
                  className="text-muted-foreground text-xs"
                  htmlFor="prototype-automation-enabled"
                >
                  {t("automations.form.enabled")}
                </label>
                <Switch
                  checked={enabled}
                  id="prototype-automation-enabled"
                  onCheckedChange={setEnabled}
                />
              </div>
            </div>
          </div>
        </form>

        <DialogFooter className="mx-0 mb-0 shrink-0 rounded-none p-4">
          <DialogClose render={<Button type="button" variant="ghost" />}>
            {t("automations.cancel")}
          </DialogClose>
          <Button form="prototype-automation-form" type="submit">
            {editing ? t("automations.save") : t("automations.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
