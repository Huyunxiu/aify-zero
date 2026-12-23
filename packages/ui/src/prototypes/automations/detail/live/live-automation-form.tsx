import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  APPROVAL_POLICIES,
  AUTOMATION_CLOCK_TIME_PATTERN as CLOCK_TIME_PATTERN,
  AUTOMATION_NAME_MAX_LENGTH,
  AUTOMATION_PROMPT_MAX_LENGTH,
  MIN_AUTOMATION_INTERVAL_SECONDS,
} from "@workspace/agent-client";
import type {
  ApprovalPolicy,
  Automation,
  AutomationOutputMode,
  RecurrenceDraft,
  RecurrenceRule,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import type { ModelRef } from "@workspace/shared/model";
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
import { toast } from "@workspace/ui/components/toast";
import { AUTOMATION_QUERY_KEYS } from "@workspace/ui/lib/automation-queries";
import { flattenModels } from "@workspace/ui/lib/models";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { nextDueFor } from "../../prototype-data";
import { formatRunTime, useDetailCopy } from "../copy";

const NO_PROJECT = "__none__";
const INHERIT = "__inherit__";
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

const modelKeyOf = (ref: ModelRef): string =>
  `${ref.providerId}/${ref.modelId}`;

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

export type LiveAutomationFormProps = {
  readonly automation: Automation | null;
  readonly bots: readonly { readonly id: string; readonly name: string }[];
  readonly onCancel: () => void;
  readonly onSaved: (automation: Automation) => void;
  readonly projects: readonly {
    readonly id: string;
    readonly name: string;
  }[];
  /** The title and the actions sit in the caller's bar when this is absent. */
  readonly formId?: string;
  readonly header?: boolean;
};

/**
 * The Automation form against the real API.
 *
 * It is the body of the Settings tab and of the New automation page. The
 * Host Bot, Prompt, Schedule, Output Mode, and Approval Policy write through
 * `automation.create` and `automation.update`; Model and effort that the form
 * does not show stay as they are on an edit.
 */
export function LiveAutomationForm({
  automation,
  bots,
  formId,
  header = true,
  onCancel,
  onSaved,
  projects,
}: LiveAutomationFormProps) {
  const { i18n, t } = useTranslation();
  const copy = useDetailCopy();
  const queryClient = useQueryClient();
  const [name, setName] = React.useState(automation?.name ?? "");
  const [prompt, setPrompt] = React.useState(automation?.prompt ?? "");
  const [botId, setBotId] = React.useState(automation?.botId ?? "");
  const [projectId, setProjectId] = React.useState(
    automation?.projectId ?? NO_PROJECT
  );
  const [modelKey, setModelKey] = React.useState(
    automation?.model === null || automation?.model === undefined
      ? INHERIT
      : modelKeyOf(automation.model)
  );
  const [approvalPolicy, setApprovalPolicy] = React.useState<
    ApprovalPolicy | typeof INHERIT
  >(automation?.approvalPolicy ?? INHERIT);
  const [outputMode, setOutputMode] = React.useState<AutomationOutputMode>(
    automation?.outputMode ?? "merged"
  );
  const [recurrenceKind, setRecurrenceKind] = React.useState<RecurrenceKind>(
    automation?.recurrence.type ?? "daily"
  );
  const [at, setAt] = React.useState(
    automation?.recurrence.type === "daily" ||
      automation?.recurrence.type === "weekly"
      ? automation.recurrence.at
      : "09:00"
  );
  const [weekdays, setWeekdays] = React.useState<number[]>(
    automation?.recurrence.type === "weekly"
      ? automation.recurrence.weekdays
      : [1, 2, 3, 4, 5]
  );
  const [everySeconds, setEverySeconds] = React.useState(
    automation?.recurrence.type === "interval"
      ? automation.recurrence.everySeconds
      : 3600
  );
  const [errors, setErrors] = React.useState<FormErrors>({});

  const settingsQuery = useQuery({
    queryKey: ["get_settings"],
    queryFn: async () => await client.setting.get(),
  });
  const models = flattenModels(settingsQuery.data?.providers ?? []);
  const timeZone = settingsQuery.data?.timeZone ?? "Asia/Shanghai";

  const effectiveBotId =
    botId !== "" ? botId : (automation?.botId ?? bots[0]?.id ?? "");

  const botLabels = new Map(bots.map((bot) => [bot.id, bot.name]));
  const projectLabels = new Map<string, string>([
    [NO_PROJECT, t("automations.noProject")],
    ...projects.map((project): [string, string] => [project.id, project.name]),
  ]);
  const modelLabels = new Map<string, string>([
    [INHERIT, t("automations.form.inheritBot")],
    ...models.map((model): [string, string] => [
      modelKeyOf(model.ref),
      model.name,
    ]),
  ]);
  const approvalLabels = new Map<string, string>([
    [INHERIT, t("automations.form.inheritBot")],
    ...APPROVAL_POLICIES.map((policy): [string, string] => [
      policy,
      t(`approvalPolicy.values.${policy}`),
    ]),
  ]);
  const recurrenceLabels = new Map<string, string>([
    ["daily", t("automations.form.recurrenceDaily")],
    ["weekly", t("automations.form.recurrenceWeekly")],
    ["interval", t("automations.form.recurrenceInterval")],
  ]);

  const previewRule: RecurrenceRule | null =
    recurrenceKind === "interval"
      ? {
          everySeconds,
          type: "interval",
        }
      : recurrenceKind === "weekly"
        ? CLOCK_TIME_PATTERN.test(at) && weekdays.length > 0
          ? { at, timeZone, type: "weekly", weekdays }
          : null
        : CLOCK_TIME_PATTERN.test(at)
          ? { at, timeZone, type: "daily" }
          : null;
  const previewNow = Date.now();
  const nextPreview =
    previewRule === null
      ? null
      : formatRunTime(
          nextDueFor(previewRule, previewNow),
          previewNow,
          i18n.language
        );

  const saveMutation = useMutation({
    mutationFn: async () => {
      const recurrence: RecurrenceDraft =
        recurrenceKind === "interval"
          ? { everySeconds, type: "interval" }
          : recurrenceKind === "weekly"
            ? { at, type: "weekly", weekdays }
            : { at, type: "daily" };
      const model: ModelRef | null =
        modelKey === INHERIT
          ? null
          : (models.find(
              (modelOption) => modelKeyOf(modelOption.ref) === modelKey
            )?.ref ??
            (automation?.model !== null &&
            automation?.model !== undefined &&
            modelKeyOf(automation.model) === modelKey
              ? automation.model
              : null));
      const common = {
        model,
        name: name.trim() === "" ? null : name.trim(),
        outputMode,
        projectId: projectId === NO_PROJECT ? null : projectId,
        prompt: prompt.trim(),
        recurrence,
      };
      const policy = approvalPolicy === INHERIT ? undefined : approvalPolicy;

      if (automation === null) {
        return await client.automation.create({
          ...common,
          botId: effectiveBotId,
          ...(policy === undefined ? {} : { approvalPolicy: policy }),
        });
      }

      return await client.automation.update({
        ...common,
        automationId: automation.id,
        botId: effectiveBotId,
        ...(policy === undefined ? {} : { approvalPolicy: policy }),
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({
        queryKey: AUTOMATION_QUERY_KEYS.list,
      });
      await queryClient.invalidateQueries({
        queryKey: AUTOMATION_QUERY_KEYS.folders,
      });
      await queryClient.invalidateQueries({
        queryKey: AUTOMATION_QUERY_KEYS.badge,
      });
      onSaved(saved.automation);
    },
  });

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

    if (prompt.trim().length > AUTOMATION_PROMPT_MAX_LENGTH) {
      nextErrors.prompt = t("automations.form.promptTooLong", {
        max: AUTOMATION_PROMPT_MAX_LENGTH,
      });
    }

    if (recurrenceKind !== "interval" && !CLOCK_TIME_PATTERN.test(at)) {
      nextErrors.at = t("automations.form.invalidTime");
    }

    if (recurrenceKind === "weekly" && weekdays.length === 0) {
      nextErrors.weekdays = t("automations.form.invalidWeekdays");
    }

    if (
      recurrenceKind === "interval" &&
      everySeconds < MIN_AUTOMATION_INTERVAL_SECONDS
    ) {
      nextErrors.interval = t("automations.form.invalidInterval");
    }

    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    saveMutation.mutate();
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
            <Button loading={saveMutation.isPending} size="sm" type="submit">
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
            htmlFor="live-automation-name"
            label={t("automations.form.name")}
          >
            <Input
              autoComplete="off"
              id="live-automation-name"
              maxLength={AUTOMATION_NAME_MAX_LENGTH}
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
              id="live-automation-prompt"
              maxLength={AUTOMATION_PROMPT_MAX_LENGTH}
              onChange={(event) => {
                setPrompt(event.target.value);
                setErrors((previous) => ({ ...previous, prompt: undefined }));
              }}
              placeholder={t("automations.form.promptPlaceholder")}
              value={prompt}
            />
            <p
              aria-hidden
              className="text-right text-muted-foreground text-xs tabular-nums"
            >
              {prompt.length}/{AUTOMATION_PROMPT_MAX_LENGTH}
            </p>
          </Field>

          <div className="grid gap-4 sm:grid-cols-3">
            <Field
              htmlFor="live-automation-bot"
              label={t("automations.form.bot")}
            >
              <Select
                onValueChange={(value: string | null) => {
                  if (value !== null) {
                    setBotId(value);
                  }
                }}
                value={effectiveBotId}
              >
                <SelectTrigger
                  aria-label={t("automations.form.bot")}
                  className="w-full"
                  id="live-automation-bot"
                >
                  <SelectValue>
                    {({ value }) => labelOf(botLabels, value) || effectiveBotId}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger>
                  {bots.map((bot) => (
                    <SelectItem key={bot.id} value={bot.id}>
                      {bot.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field
              htmlFor="live-automation-project"
              label={t("automations.columnProject")}
            >
              <Select
                onValueChange={(value: string | null) => {
                  if (value !== null) {
                    setProjectId(value);
                  }
                }}
                value={projectId}
              >
                <SelectTrigger
                  aria-label={t("automations.columnProject")}
                  className="w-full"
                  id="live-automation-project"
                >
                  <SelectValue>
                    {({ value }) => labelOf(projectLabels, value)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger>
                  <SelectItem value={NO_PROJECT}>
                    {t("automations.noProject")}
                  </SelectItem>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field htmlFor="live-automation-model" label={copy.model}>
              <Select
                onValueChange={(value: string | null) => {
                  if (value !== null) {
                    setModelKey(value);
                  }
                }}
                value={modelKey}
              >
                <SelectTrigger
                  aria-label={copy.model}
                  className="w-full"
                  id="live-automation-model"
                >
                  <SelectValue>
                    {({ value }) => labelOf(modelLabels, value)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger>
                  <SelectItem value={INHERIT}>
                    {t("automations.form.inheritBot")}
                  </SelectItem>
                  {models.map((model) => (
                    <SelectItem
                      key={modelKeyOf(model.ref)}
                      value={modelKeyOf(model.ref)}
                    >
                      {model.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field
            error={errors.at ?? errors.interval ?? errors.weekdays}
            hint={
              nextPreview === null
                ? undefined
                : `${copy.nextRun} · ${nextPreview}`
            }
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
                  id="live-automation-recurrence"
                >
                  <SelectValue>
                    {({ value }) => labelOf(recurrenceLabels, value)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger>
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
                    aria-label={t("automations.form.everySeconds")}
                    className="w-full tabular-nums"
                    id="live-automation-interval"
                    min={MIN_AUTOMATION_INTERVAL_SECONDS}
                    onChange={(event) => {
                      setEverySeconds(Number(event.target.value) || 0);
                      setErrors((previous) => ({
                        ...previous,
                        interval: undefined,
                      }));
                    }}
                    step={60}
                    type="number"
                    value={everySeconds}
                  />
                  <span className="shrink-0 text-muted-foreground text-xs">
                    {t("automations.form.seconds")}
                  </span>
                </div>
              ) : (
                <Input
                  aria-invalid={Boolean(errors.at)}
                  aria-label={t("automations.form.time")}
                  className="w-full tabular-nums"
                  id="live-automation-at"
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
            hint={
              approvalPolicy === INHERIT
                ? undefined
                : t(`approvalPolicy.hints.${approvalPolicy}`)
            }
            htmlFor="live-automation-approval"
            label={t("automations.form.approvalPolicy")}
          >
            <Select
              onValueChange={(value: string | null) => {
                if (
                  value === INHERIT ||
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
                id="live-automation-approval"
              >
                <SelectValue>
                  {({ value }) => labelOf(approvalLabels, value)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                <SelectItem value={INHERIT}>
                  {t("automations.form.inheritBot")}
                </SelectItem>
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
