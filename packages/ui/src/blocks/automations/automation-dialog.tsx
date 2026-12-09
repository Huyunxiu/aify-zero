import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ApprovalPolicy,
  Automation,
  AutomationOutputMode,
  RecurrenceDraft,
} from "@workspace/agent-client";
import {
  APPROVAL_POLICIES,
  AUTOMATION_CLOCK_TIME_PATTERN as CLOCK_TIME_PATTERN,
  AUTOMATION_NAME_MAX_LENGTH,
  AUTOMATION_PROMPT_MAX_LENGTH,
  DEFAULT_BOT_ID,
  MIN_AUTOMATION_INTERVAL_SECONDS,
} from "@workspace/agent-client";
import { MODEL_EFFORT_LABELS } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Switch } from "@workspace/ui/components/switch";
import { Textarea } from "@workspace/ui/components/textarea";
import { toastManager } from "@workspace/ui/components/toast";
import { CalendarClockIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { AUTOMATION_QUERY_KEYS } from "../../lib/automation-queries";
import { flattenModels } from "../../lib/models";
import { client } from "../../lib/orpc";
import { WEEKDAY_LABELS } from "./automation-format";

/** The value of a select that means "follow the Bot". */
const INHERIT = "inherit";

/** The labels one trigger shows, keyed by the value the wire carries. */
const toLabels = (pairs: [string, string][]): Map<string, string> =>
  new Map(pairs);

/** One label for a trigger, falling back to the value so it is never blank. */
const labelOf = (labels: Map<string, string>, value: unknown): string =>
  labels.get(String(value)) ?? "";

type RecurrenceKind = RecurrenceDraft["type"];

type FormErrors = {
  prompt?: string;
  at?: string;
  weekdays?: string;
  interval?: string;
};

/**
 * The create and edit form of one Automation.
 *
 * Every field of an Automation is here: a change must never force a delete and a
 * create. An inherited field shows the Bot default as its own answer, so the
 * Operator sees what will run.
 */
export function AutomationDialog({
  open,
  onOpenChange,
  automation,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  automation: Automation | null;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const botsQuery = useQuery({
    queryKey: ["list_bots"],
    queryFn: async () => await client.bot.list(),
  });
  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });
  const settingsQuery = useQuery({
    queryKey: ["get_settings"],
    queryFn: async () => await client.setting.get(),
  });

  const [name, setName] = React.useState(automation?.name ?? "");
  const [prompt, setPrompt] = React.useState(automation?.prompt ?? "");
  const [botId, setBotId] = React.useState(automation?.botId ?? DEFAULT_BOT_ID);
  const [projectId, setProjectId] = React.useState(
    automation?.projectId ?? INHERIT
  );
  const [modelKey, setModelKey] = React.useState(
    automation?.model === null || automation?.model === undefined
      ? INHERIT
      : `${automation.model.providerId}/${automation.model.modelId}`
  );
  const [effort, setEffort] = React.useState(
    automation?.modelEffort ?? INHERIT
  );
  const [approvalPolicy, setApprovalPolicy] = React.useState(
    automation?.approvalPolicy ?? INHERIT
  );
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
  const [enabled, setEnabled] = React.useState(automation?.enabled ?? true);
  const [errors, setErrors] = React.useState<FormErrors>({});

  const bots = botsQuery.data?.bots ?? [];
  const projects = projectsQuery.data?.projects ?? [];
  const models = flattenModels(settingsQuery.data?.providers ?? []);
  const timeZone = settingsQuery.data?.timeZone;

  const botLabels = toLabels(bots.map((bot) => [bot.id, bot.name]));
  const projectLabels = toLabels([
    [INHERIT, t("automations.form.inheritBot")],
    ...projects.map((project): [string, string] => [project.id, project.name]),
  ]);
  const modelLabels = toLabels([
    [INHERIT, t("automations.form.inheritBot")],
    ...models.map((model): [string, string] => [
      `${model.ref.providerId}/${model.ref.modelId}`,
      `${model.providerName} · ${model.name}`,
    ]),
  ]);
  const effortLabels = toLabels([
    [INHERIT, t("automations.form.inheritBot")],
    ...MODEL_EFFORT_LABELS.map((value): [string, string] => [
      value,
      t(`modelEffort.values.${value}`),
    ]),
  ]);
  const approvalLabels = toLabels([
    [INHERIT, t("automations.form.inheritBot")],
    ...APPROVAL_POLICIES.map((policy): [string, string] => [
      policy,
      t(`approvalPolicy.values.${policy}`),
    ]),
  ]);
  const outputLabels = toLabels([
    ["merged", t("automations.form.outputMerged")],
    ["isolated", t("automations.form.outputIsolated")],
  ]);
  const recurrenceLabels = toLabels([
    ["daily", t("automations.form.recurrenceDaily")],
    ["weekly", t("automations.form.recurrenceWeekly")],
    ["interval", t("automations.form.recurrenceInterval")],
  ]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const recurrence: RecurrenceDraft =
        recurrenceKind === "interval"
          ? { type: "interval", everySeconds }
          : recurrenceKind === "weekly"
            ? { type: "weekly", at, weekdays }
            : { type: "daily", at };
      const common = {
        prompt: prompt.trim(),
        name: name.trim() === "" ? null : name.trim(),
        projectId: projectId === INHERIT ? null : projectId,
        model:
          modelKey === INHERIT
            ? null
            : {
                providerId: modelKey.split("/")[0] ?? "",
                modelId: modelKey.split("/").slice(1).join("/"),
              },
        modelEffort: effort === INHERIT ? null : effort,
        outputMode,
        recurrence,
      };
      const approvalPolicyValue =
        approvalPolicy === INHERIT
          ? undefined
          : (approvalPolicy as ApprovalPolicy);

      if (automation === null) {
        return await client.automation.create({
          ...common,
          botId,
          ...(approvalPolicyValue === undefined
            ? {}
            : { approvalPolicy: approvalPolicyValue }),
        });
      }

      return await client.automation.update({
        ...common,
        automationId: automation.id,
        botId,
        ...(approvalPolicyValue === undefined
          ? {}
          : { approvalPolicy: approvalPolicyValue }),
        enabled,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: AUTOMATION_QUERY_KEYS.list,
      });
      await queryClient.invalidateQueries({
        queryKey: AUTOMATION_QUERY_KEYS.folders,
      });
      await queryClient.invalidateQueries({
        queryKey: AUTOMATION_QUERY_KEYS.badge,
      });
      onSaved();
      onOpenChange(false);
    },
    onError: (error: unknown) => {
      toastManager.add({
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const handleSubmit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (saveMutation.isPending) {
      return;
    }

    const nextErrors: FormErrors = {};

    if (prompt.trim() === "") {
      nextErrors.prompt = t("automations.form.promptRequired");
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

  const toggleWeekday = (day: number): void => {
    setWeekdays((previous) =>
      previous.includes(day)
        ? previous.filter((value) => value !== day)
        : [...previous, day].toSorted((left, right) => left - right)
    );
    setErrors((previous) => ({ ...previous, weekdays: undefined }));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="medium">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClockIcon className="size-5" />
            {automation === null
              ? t("automations.newAutomation")
              : t("automations.edit")}
          </DialogTitle>
          <DialogDescription>
            {t("automations.form.promptPlaceholder")}
          </DialogDescription>
        </DialogHeader>

        <div className="scroll-fade -mx-4 max-h-[60vh] overflow-y-auto px-4">
          <form id="automation-form" noValidate onSubmit={handleSubmit}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="automation-name">
                  {t("automations.form.name")}
                </FieldLabel>
                <Input
                  autoComplete="off"
                  id="automation-name"
                  maxLength={AUTOMATION_NAME_MAX_LENGTH}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                  placeholder={t("automations.form.namePlaceholder")}
                  value={name}
                />
              </Field>

              <Field data-invalid={Boolean(errors.prompt)}>
                <FieldLabel htmlFor="automation-prompt">
                  {t("automations.form.prompt")}
                </FieldLabel>
                <Textarea
                  aria-invalid={Boolean(errors.prompt)}
                  className="min-h-24"
                  id="automation-prompt"
                  maxLength={AUTOMATION_PROMPT_MAX_LENGTH}
                  onChange={(event) => {
                    setPrompt(event.target.value);
                    setErrors((previous) => ({
                      ...previous,
                      prompt: undefined,
                    }));
                  }}
                  value={prompt}
                />
                {errors.prompt ? (
                  <FieldError errors={[{ message: errors.prompt }]} />
                ) : null}
              </Field>

              <Field>
                <FieldLabel htmlFor="automation-bot">
                  {t("automations.form.bot")}
                </FieldLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setBotId(value);
                    }
                  }}
                  value={botId}
                >
                  <SelectTrigger className="w-full" id="automation-bot">
                    <SelectValue>
                      {(value: unknown) => labelOf(botLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {bots.map((bot) => (
                      <SelectItem key={bot.id} value={bot.id}>
                        {bot.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="automation-project">
                  {t("automations.form.project")}
                </FieldLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setProjectId(value);
                    }
                  }}
                  value={projectId}
                >
                  <SelectTrigger className="w-full" id="automation-project">
                    <SelectValue>
                      {(value: unknown) => labelOf(projectLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={INHERIT}>
                      {t("automations.form.inheritBot")}
                    </SelectItem>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="automation-model">
                  {t("automations.form.model")}
                </FieldLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setModelKey(value);
                    }
                  }}
                  value={modelKey}
                >
                  <SelectTrigger className="w-full" id="automation-model">
                    <SelectValue>
                      {(value: unknown) => labelOf(modelLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={INHERIT}>
                      {t("automations.form.inheritBot")}
                    </SelectItem>
                    {models.map((model) => (
                      <SelectItem
                        key={`${model.ref.providerId}/${model.ref.modelId}`}
                        value={`${model.ref.providerId}/${model.ref.modelId}`}
                      >
                        {model.providerName} · {model.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="automation-effort">
                  {t("automations.form.effort")}
                </FieldLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setEffort(value);
                    }
                  }}
                  value={effort}
                >
                  <SelectTrigger className="w-full" id="automation-effort">
                    <SelectValue>
                      {(value: unknown) => labelOf(effortLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={INHERIT}>
                      {t("automations.form.inheritBot")}
                    </SelectItem>
                    {MODEL_EFFORT_LABELS.map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`modelEffort.values.${value}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="automation-approval">
                  {t("automations.form.approvalPolicy")}
                </FieldLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setApprovalPolicy(value);
                    }
                  }}
                  value={approvalPolicy}
                >
                  <SelectTrigger className="w-full" id="automation-approval">
                    <SelectValue>
                      {(value: unknown) => labelOf(approvalLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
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

              <Field>
                <FieldLabel htmlFor="automation-output">
                  {t("automations.form.outputMode")}
                </FieldLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value === "merged" || value === "isolated") {
                      setOutputMode(value);
                    }
                  }}
                  value={outputMode}
                >
                  <SelectTrigger className="w-full" id="automation-output">
                    <SelectValue>
                      {(value: unknown) => labelOf(outputLabels, value)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="merged">
                      {t("automations.form.outputMerged")}
                    </SelectItem>
                    <SelectItem value="isolated">
                      {t("automations.form.outputIsolated")}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="automation-recurrence">
                  {t("automations.form.recurrence")}
                </FieldLabel>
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
                  <SelectTrigger className="w-full" id="automation-recurrence">
                    <SelectValue>
                      {(value: unknown) => labelOf(recurrenceLabels, value)}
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
              </Field>

              {recurrenceKind === "interval" ? (
                <Field data-invalid={Boolean(errors.interval)}>
                  <FieldLabel htmlFor="automation-interval">
                    {t("automations.form.everySeconds")}
                  </FieldLabel>
                  <Input
                    aria-invalid={Boolean(errors.interval)}
                    id="automation-interval"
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
                  {errors.interval ? (
                    <FieldError errors={[{ message: errors.interval }]} />
                  ) : null}
                </Field>
              ) : (
                <Field data-invalid={Boolean(errors.at)}>
                  <FieldLabel htmlFor="automation-at">
                    {t("automations.form.time")}
                  </FieldLabel>
                  <Input
                    aria-invalid={Boolean(errors.at)}
                    id="automation-at"
                    onChange={(event) => {
                      setAt(event.target.value);
                      setErrors((previous) => ({ ...previous, at: undefined }));
                    }}
                    type="time"
                    value={at}
                  />
                  {errors.at ? (
                    <FieldError errors={[{ message: errors.at }]} />
                  ) : null}
                </Field>
              )}

              {recurrenceKind === "weekly" ? (
                <Field data-invalid={Boolean(errors.weekdays)}>
                  <FieldLabel>{t("automations.form.weekdays")}</FieldLabel>
                  <div className="flex flex-wrap gap-1">
                    {WEEKDAY_LABELS.map(({ day, key }) => {
                      const selected = weekdays.includes(day);

                      return (
                        <Button
                          aria-pressed={selected}
                          key={day}
                          onClick={() => {
                            toggleWeekday(day);
                          }}
                          size="sm"
                          type="button"
                          variant={selected ? "secondary" : "outline"}
                        >
                          {t(key)}
                        </Button>
                      );
                    })}
                  </div>
                  {errors.weekdays ? (
                    <FieldError errors={[{ message: errors.weekdays }]} />
                  ) : null}
                </Field>
              ) : null}

              <p className="text-muted-foreground text-xs">
                {t("automations.form.timeZone")}
                {timeZone === undefined
                  ? ""
                  : timeZone === null
                    ? `: ${t("automations.form.timeZoneHost")}`
                    : `: ${timeZone} · ${t("automations.form.timeZoneHint")}`}
              </p>

              {automation === null ? null : (
                <Field>
                  <div className="flex items-center justify-between">
                    <FieldLabel htmlFor="automation-enabled">
                      {t("automations.form.enabled")}
                    </FieldLabel>
                    <Switch
                      checked={enabled}
                      id="automation-enabled"
                      onCheckedChange={setEnabled}
                    />
                  </div>
                </Field>
              )}
            </FieldGroup>
          </form>
        </div>

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="ghost" />}>
            {t("automations.cancel")}
          </DialogClose>
          <Button
            disabled={saveMutation.isPending}
            form="automation-form"
            loading={saveMutation.isPending}
            type="submit"
          >
            {automation === null
              ? t("automations.create")
              : t("automations.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
