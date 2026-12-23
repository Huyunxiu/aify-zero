import { APPROVAL_POLICIES } from "@workspace/agent-client";
import type {
  AutomationOutputMode,
  RecurrenceRule,
} from "@workspace/agent-client";
import { Button } from "@workspace/ui/components/button";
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
import { Textarea } from "@workspace/ui/components/textarea";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { nextDueFor } from "../prototype-data";
import { formatRunTime, useDetailCopy } from "./copy";
import {
  BOT_NAMES,
  MODEL_NAMES,
  PROTOTYPE_TIME_ZONE,
  PROJECT_NAMES,
} from "./data";
import type { ApprovalPolicy, AutomationDetail, AutomationDraft } from "./data";

const NO_PROJECT = "__none__";
const INHERIT = "__inherit__";
const PROMPT_MAX = 4000;

const WEEKDAYS = [
  { day: 1, key: "mon" },
  { day: 2, key: "tue" },
  { day: 3, key: "wed" },
  { day: 4, key: "thu" },
  { day: 5, key: "fri" },
  { day: 6, key: "sat" },
  { day: 7, key: "sun" },
] as const;

type RecurrenceKind = "daily" | "interval" | "weekly";

type FormErrors = {
  at?: string;
  interval?: string;
  prompt?: string;
  weekdays?: string;
};

const labelOf = (labels: ReadonlyMap<string, string>, value: unknown): string =>
  typeof value === "string" ? (labels.get(value) ?? "") : "";

function Field({
  children,
  error,
  hint,
  htmlFor,
  label,
}: {
  readonly children: React.ReactNode;
  readonly error?: string;
  readonly hint?: string;
  readonly htmlFor?: string;
  readonly label: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {htmlFor === undefined ? (
        <span className="font-medium text-xs">{label}</span>
      ) : (
        <label className="font-medium text-xs" htmlFor={htmlFor}>
          {label}
        </label>
      )}
      {children}
      {error !== undefined ? (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : hint === undefined ? null : (
        <p className="text-muted-foreground text-xs">{hint}</p>
      )}
    </div>
  );
}

/**
 * The Automation form. It is the body of an edit page, of the Settings tab,
 * or of the second pane in a split; the header says Save and Cancel in all.
 */
export function AutomationEditor({
  automation,
  formId,
  header = true,
  now,
  onCancel,
  onSave,
}: {
  readonly automation: AutomationDetail | null;
  /** Lets a caller's Save button submit this form from outside it. */
  readonly formId?: string;
  /** When false, the caller draws the title, Save, and Cancel in its own bar. */
  readonly header?: boolean;
  readonly now: number;
  readonly onCancel: () => void;
  readonly onSave: (draft: AutomationDraft) => void;
}) {
  const { i18n, t } = useTranslation();
  const copy = useDetailCopy();
  const [name, setName] = React.useState(automation?.name ?? "");
  const [prompt, setPrompt] = React.useState(automation?.prompt ?? "");
  const [bot, setBot] = React.useState(automation?.bot ?? BOT_NAMES[0]);
  const [project, setProject] = React.useState(
    automation?.project ?? NO_PROJECT
  );
  const [model, setModel] = React.useState(automation?.model ?? INHERIT);
  const [approvalPolicy, setApprovalPolicy] = React.useState<ApprovalPolicy>(
    automation?.approvalPolicy ?? "edit"
  );
  const [outputMode, setOutputMode] = React.useState<AutomationOutputMode>(
    automation?.outputMode ?? "merged"
  );
  const [recurrenceKind, setRecurrenceKind] = React.useState<RecurrenceKind>(
    automation?.recurrence.type ?? "daily"
  );
  const [at, setAt] = React.useState(
    automation?.recurrence.type === "interval"
      ? "09:00"
      : (automation?.recurrence.at ?? "09:00")
  );
  const [weekdays, setWeekdays] = React.useState<number[]>(
    automation?.recurrence.type === "weekly"
      ? automation.recurrence.weekdays
      : [1, 2, 3, 4, 5]
  );
  const [intervalHours, setIntervalHours] = React.useState(
    automation?.recurrence.type === "interval"
      ? automation.recurrence.everySeconds / 3600
      : 6
  );
  const [errors, setErrors] = React.useState<FormErrors>({});

  const draftRule: RecurrenceRule =
    recurrenceKind === "interval"
      ? {
          everySeconds: Math.max(300, Math.round(intervalHours * 3600) || 0),
          type: "interval",
        }
      : recurrenceKind === "weekly"
        ? {
            at: at.length > 0 ? at : "09:00",
            timeZone: PROTOTYPE_TIME_ZONE,
            type: "weekly",
            weekdays,
          }
        : {
            at: at.length > 0 ? at : "09:00",
            timeZone: PROTOTYPE_TIME_ZONE,
            type: "daily",
          };

  const previewNow = now;
  const nextPreview = formatRunTime(
    nextDueFor(draftRule, previewNow),
    previewNow,
    i18n.language
  );

  const botLabels = new Map(BOT_NAMES.map((item) => [item, item]));
  const projectLabels = new Map<string, string>([
    [NO_PROJECT, t("automations.noProject")],
    ...PROJECT_NAMES.map((item) => [item, item] as [string, string]),
  ]);
  const modelLabels = new Map<string, string>([
    [INHERIT, t("automations.form.inheritBot")],
    ...MODEL_NAMES.map((item) => [item, item] as [string, string]),
  ]);
  const recurrenceLabels = new Map<string, string>([
    ["daily", t("automations.form.recurrenceDaily")],
    ["weekly", t("automations.form.recurrenceWeekly")],
    ["interval", t("automations.form.recurrenceInterval")],
  ]);
  const approvalLabels = new Map<string, string>(
    APPROVAL_POLICIES.map((policy) => [
      policy,
      t(`approvalPolicy.values.${policy}`),
    ])
  );

  const toggleWeekday = (day: number): void => {
    setWeekdays((previous) =>
      previous.includes(day)
        ? previous.filter((value) => value !== day)
        : [...previous, day].toSorted((left, right) => left - right)
    );
    setErrors((previous) => ({ ...previous, weekdays: undefined }));
  };

  const save = (): void => {
    const nextErrors: FormErrors = {};

    if (prompt.trim().length === 0) {
      nextErrors.prompt = t("automations.form.promptRequired");
    }

    if (recurrenceKind !== "interval" && !/^\d{2}:\d{2}$/u.test(at)) {
      nextErrors.at = t("automations.form.invalidTime");
    }

    if (recurrenceKind === "weekly" && weekdays.length === 0) {
      nextErrors.weekdays = t("automations.form.invalidWeekdays");
    }

    if (
      recurrenceKind === "interval" &&
      (!Number.isFinite(intervalHours) || intervalHours <= 0)
    ) {
      nextErrors.interval = t("automations.form.invalidInterval");
    }

    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    onSave({
      approvalPolicy,
      bot,
      model: model === INHERIT ? null : model,
      name,
      outputMode,
      project: project === NO_PROJECT ? null : project,
      prompt: prompt.trim(),
      recurrence: draftRule,
    });
  };

  return (
    <form
      className="flex h-full min-h-0 flex-col"
      id={formId}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      {header ? (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-3">
          <h2 className="truncate font-semibold text-base">
            {automation === null
              ? t("automations.newAutomation")
              : t("automations.edit")}
          </h2>
          <div className="flex shrink-0 items-center gap-2">
            <Button onClick={onCancel} size="sm" type="button" variant="ghost">
              {t("automations.cancel")}
            </Button>
            <Button size="sm" type="submit">
              {automation === null
                ? t("automations.create")
                : t("automations.save")}
            </Button>
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-5 py-5">
          <Field
            htmlFor="detail-automation-name"
            label={t("automations.form.name")}
          >
            <Input
              autoComplete="off"
              id="detail-automation-name"
              onChange={(event) => {
                setName(event.target.value);
              }}
              placeholder={t("automations.form.namePlaceholder")}
              value={name}
            />
          </Field>

          <Field error={errors.prompt} label={t("automations.form.prompt")}>
            <Textarea
              aria-invalid={Boolean(errors.prompt)}
              className="min-h-40 resize-y text-sm leading-relaxed"
              id="detail-automation-prompt"
              maxLength={PROMPT_MAX}
              onChange={(event) => {
                setPrompt(event.target.value);
                setErrors((previous) => ({ ...previous, prompt: undefined }));
              }}
              placeholder={t("automations.form.promptPlaceholder")}
              value={prompt}
            />
            <p
              className="text-right text-muted-foreground text-xs tabular-nums"
              aria-hidden
            >
              {prompt.length}/{PROMPT_MAX}
            </p>
          </Field>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              htmlFor="detail-automation-bot"
              label={t("automations.form.bot")}
            >
              <Select
                onValueChange={(value: string | null) => {
                  if (value !== null) {
                    setBot(value);
                  }
                }}
                value={bot}
              >
                <SelectTrigger
                  aria-label={t("automations.form.bot")}
                  className="w-full"
                  id="detail-automation-bot"
                >
                  <SelectValue>
                    {({ value }) => labelOf(botLabels, value)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {BOT_NAMES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field
              htmlFor="detail-automation-project"
              label={t("automations.columnProject")}
            >
              <Select
                onValueChange={(value: string | null) => {
                  if (value !== null) {
                    setProject(value);
                  }
                }}
                value={project}
              >
                <SelectTrigger
                  aria-label={t("automations.columnProject")}
                  className="w-full"
                  id="detail-automation-project"
                >
                  <SelectValue>
                    {({ value }) => labelOf(projectLabels, value)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PROJECT}>
                    {t("automations.noProject")}
                  </SelectItem>
                  {PROJECT_NAMES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field htmlFor="detail-automation-model" label={copy.model}>
              <Select
                onValueChange={(value: string | null) => {
                  if (value !== null) {
                    setModel(value);
                  }
                }}
                value={model}
              >
                <SelectTrigger
                  aria-label={copy.model}
                  className="w-full"
                  id="detail-automation-model"
                >
                  <SelectValue>
                    {({ value }) => labelOf(modelLabels, value)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={INHERIT}>
                    {t("automations.form.inheritBot")}
                  </SelectItem>
                  {MODEL_NAMES.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field
            error={errors.at ?? errors.interval ?? errors.weekdays}
            hint={`${copy.nextRun} · ${nextPreview}`}
            label={t("automations.form.schedule")}
          >
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_9rem]">
              <Select
                onValueChange={(value: string | null) => {
                  if (
                    value === "daily" ||
                    value === "weekly" ||
                    value === "interval"
                  ) {
                    setRecurrenceKind(value);
                    setErrors({});
                  }
                }}
                value={recurrenceKind}
              >
                <SelectTrigger
                  aria-label={t("automations.form.recurrence")}
                  className="w-full"
                  id="detail-automation-recurrence"
                >
                  <SelectValue>
                    {({ value }) => labelOf(recurrenceLabels, value)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">
                    {t("automations.form.recurrenceDaily")}
                  </SelectItem>
                  <SelectItem value="weekly">
                    {t("automations.form.recurrenceWeekly")}
                  </SelectItem>
                  <SelectItem value="interval">
                    {t("automations.form.recurrenceInterval")}
                  </SelectItem>
                </SelectContent>
              </Select>

              {recurrenceKind === "interval" ? (
                <div className="flex min-w-0 items-center gap-1.5">
                  <Input
                    aria-label={t("automations.form.recurrenceInterval")}
                    className="w-full tabular-nums"
                    id="detail-automation-interval"
                    min={1}
                    onChange={(event) => {
                      setIntervalHours(event.target.valueAsNumber);
                      setErrors((previous) => ({
                        ...previous,
                        interval: undefined,
                      }));
                    }}
                    step={1}
                    type="number"
                    value={Number.isFinite(intervalHours) ? intervalHours : ""}
                  />
                  <span className="shrink-0 text-muted-foreground text-xs">
                    {copy.hours}
                  </span>
                </div>
              ) : (
                <Input
                  aria-invalid={Boolean(errors.at)}
                  aria-label={t("automations.form.time")}
                  className="w-full tabular-nums"
                  id="detail-automation-time"
                  onChange={(event) => {
                    setAt(event.target.value);
                    setErrors((previous) => ({ ...previous, at: undefined }));
                  }}
                  type="time"
                  value={at}
                />
              )}
            </div>

            {recurrenceKind === "weekly" ? (
              <fieldset
                aria-label={t("automations.form.weekdays")}
                className="flex min-w-0 flex-wrap items-center gap-1 border-0 p-0"
              >
                {WEEKDAYS.map(({ day, key }) => {
                  const active = weekdays.includes(day);

                  return (
                    <button
                      aria-pressed={active}
                      className={cn(
                        "h-7 min-w-9 rounded-md border px-2 font-medium text-xs transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
                        active
                          ? "border-primary/50 bg-primary/10 text-foreground"
                          : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                      key={key}
                      onClick={() => {
                        toggleWeekday(day);
                      }}
                      type="button"
                    >
                      {t(`automations.weekdays.${key}`)}
                    </button>
                  );
                })}
              </fieldset>
            ) : null}
          </Field>

          <Field
            hint={
              outputMode === "isolated"
                ? t("automations.form.outputIsolatedHint")
                : t("automations.form.outputMergedHint")
            }
            label={t("automations.form.outputMode")}
          >
            <RadioGroup
              aria-label={t("automations.form.outputMode")}
              className="flex flex-col gap-2"
              onValueChange={(value) => {
                if (value === "isolated" || value === "merged") {
                  setOutputMode(value);
                }
              }}
              value={outputMode}
            >
              <RadioGroupItem value="isolated">
                {t("automations.form.outputIsolated")}
              </RadioGroupItem>
              <RadioGroupItem value="merged">
                {t("automations.form.outputMerged")}
              </RadioGroupItem>
            </RadioGroup>
          </Field>

          <Field
            hint={t(`approvalPolicy.hints.${approvalPolicy}`)}
            htmlFor="detail-automation-approval"
            label={t("automations.form.approvalPolicy")}
          >
            <Select
              onValueChange={(value: string | null) => {
                if (
                  value === "readonly" ||
                  value === "edit" ||
                  value === "auto" ||
                  value === "unrestricted"
                ) {
                  setApprovalPolicy(value);
                }
              }}
              value={approvalPolicy}
            >
              <SelectTrigger
                aria-label={t("automations.form.approvalPolicy")}
                className="w-full"
                id="detail-automation-approval"
              >
                <SelectValue>
                  {({ value }) => labelOf(approvalLabels, value)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {APPROVAL_POLICIES.map((policy) => (
                  <SelectItem key={policy} value={policy}>
                    {t(`approvalPolicy.values.${policy}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
      </div>
    </form>
  );
}
