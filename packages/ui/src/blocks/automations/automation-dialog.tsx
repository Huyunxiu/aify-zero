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
  DEFAULT_APPROVAL_POLICY,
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
import { FieldError } from "@workspace/ui/components/field";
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
import { toastManager } from "@workspace/ui/components/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@workspace/ui/components/tooltip";
import { CircleHelpIcon, FolderIcon, SparklesIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { AUTOMATION_QUERY_KEYS } from "../../lib/automation-queries";
import { flattenModels } from "../../lib/models";
import { client } from "../../lib/orpc";
import { ModelLogo } from "../model-logo";
import { providerKeyFor } from "../provider-logo";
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
 * The group title of one settings block.
 *
 * It is quiet text, not a control label: the field under it carries its own
 * accessible name, and a group with two controls has no single control to name.
 */
function GroupLabel({ children }: { readonly children: React.ReactNode }) {
  return (
    <span className="font-medium text-muted-foreground text-xs">
      {children}
    </span>
  );
}

/**
 * The create and edit form of one Automation.
 *
 * Every field of an Automation is here: a change must never force a delete and a
 * create. An inherited field shows the Bot default as its own answer, so the
 * Operator sees what will run.
 *
 * The work sits on the left, where the reader writes it, and the settings sit on
 * the right, where the reader decides when and how it runs.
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
  const nameRef = React.useRef<HTMLInputElement>(null);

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
  const recurrenceLabels = toLabels([
    ["daily", t("automations.form.recurrenceDaily")],
    ["weekly", t("automations.form.recurrenceWeekly")],
    ["interval", t("automations.form.recurrenceInterval")],
  ]);

  const selectedModel = models.find(
    (model) => `${model.ref.providerId}/${model.ref.modelId}` === modelKey
  );
  const selectedBot = bots.find((bot) => bot.id === botId);
  const effectiveApprovalPolicy: ApprovalPolicy =
    approvalPolicy === INHERIT
      ? (selectedBot?.defaultApprovalPolicy ?? DEFAULT_APPROVAL_POLICY)
      : (approvalPolicy as ApprovalPolicy);
  const showsClock = recurrenceKind !== "interval";

  // An edited rule keeps the zone it was written with; a new rule shows the
  // setting it will freeze when it is saved.
  const scheduleTimeZone =
    automation !== null && automation.recurrence.type !== "interval"
      ? automation.recurrence.timeZone
      : timeZone;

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
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
        initialFocus={nameRef}
        size="large"
      >
        <DialogHeader className="flex shrink-0 flex-row items-start gap-3 border-b px-6 py-4 pr-12">
          <div className="min-w-0 flex-1">
            <DialogTitle className="font-semibold text-lg leading-tight">
              {automation === null
                ? t("automations.newAutomation")
                : t("automations.edit")}
            </DialogTitle>
            <DialogDescription className="mt-1">
              {t("automations.form.intro")}
            </DialogDescription>
          </div>
        </DialogHeader>

        <form
          className="flex min-h-0 flex-1 flex-col"
          id="automation-form"
          noValidate
          onSubmit={handleSubmit}
        >
          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_21rem] md:overflow-hidden">
            <div className="flex min-h-0 flex-col max-md:min-h-[22rem]">
              <div className="flex min-h-0 flex-1 flex-col gap-3 px-6 pt-5 pb-4">
                <Input
                  aria-label={t("automations.form.name")}
                  className="h-auto border-0 bg-transparent px-0 py-0 font-medium text-lg md:text-lg dark:bg-transparent"
                  id="automation-name"
                  maxLength={AUTOMATION_NAME_MAX_LENGTH}
                  onChange={(event) => {
                    setName(event.target.value);
                  }}
                  placeholder={t("automations.form.namePlaceholder")}
                  ref={nameRef}
                  value={name}
                />

                <Textarea
                  aria-invalid={Boolean(errors.prompt)}
                  aria-label={t("automations.form.prompt")}
                  className="min-h-0 flex-1 resize-none border-0 bg-transparent px-0 py-0 text-sm leading-relaxed field-sizing-fixed dark:bg-transparent"
                  id="automation-prompt"
                  maxLength={AUTOMATION_PROMPT_MAX_LENGTH}
                  onChange={(event) => {
                    setPrompt(event.target.value);
                    setErrors((previous) => ({
                      ...previous,
                      prompt: undefined,
                    }));
                  }}
                  placeholder={t("automations.form.promptPlaceholder")}
                  value={prompt}
                />

                {errors.prompt ? (
                  <FieldError errors={[{ message: errors.prompt }]} />
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-0.5 border-t border-dashed px-3 py-1.5">
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setProjectId(value);
                    }
                  }}
                  value={projectId}
                >
                  <SelectTrigger
                    aria-label={t("automations.form.project")}
                    className="h-7 w-auto max-w-44 border-0 bg-transparent px-2 text-muted-foreground hover:bg-accent hover:text-foreground dark:bg-transparent dark:hover:bg-accent"
                    id="automation-project"
                  >
                    <FolderIcon size={16} />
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

                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setModelKey(value);
                    }
                  }}
                  value={modelKey}
                >
                  <SelectTrigger
                    aria-label={t("automations.form.model")}
                    className="h-7 w-auto max-w-56 border-0 bg-transparent px-2 text-muted-foreground hover:bg-accent hover:text-foreground dark:bg-transparent dark:hover:bg-accent"
                    id="automation-model"
                  >
                    {selectedModel ? (
                      <ModelLogo
                        className="size-4"
                        model={selectedModel.name}
                        providerIcon={providerKeyFor(
                          selectedModel.providerName
                        )}
                      />
                    ) : (
                      <SparklesIcon className="size-4" />
                    )}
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
              </div>
            </div>

            <div className="flex min-h-0 flex-col gap-5 border-border border-t px-6 py-5 md:overflow-y-auto md:border-t-0 md:border-l">
              <div className="flex flex-col gap-2">
                <GroupLabel>{t("automations.form.bot")}</GroupLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setBotId(value);
                    }
                  }}
                  value={botId}
                >
                  <SelectTrigger
                    aria-label={t("automations.form.bot")}
                    className="w-full"
                    id="automation-bot"
                  >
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
              </div>

              <div className="flex flex-col gap-2">
                <GroupLabel>{t("automations.form.schedule")}</GroupLabel>
                <div className="grid grid-cols-[minmax(0,1fr)_7.5rem] gap-2">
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
                      id="automation-recurrence"
                    >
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

                  {showsClock ? (
                    <Input
                      aria-invalid={Boolean(errors.at)}
                      aria-label={t("automations.form.time")}
                      className="w-full tabular-nums"
                      id="automation-at"
                      onChange={(event) => {
                        setAt(event.target.value);
                        setErrors((previous) => ({
                          ...previous,
                          at: undefined,
                        }));
                      }}
                      type="time"
                      value={at}
                    />
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <Input
                        aria-invalid={Boolean(errors.interval)}
                        aria-label={t("automations.form.everySeconds")}
                        className="w-full tabular-nums"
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
                      <span className="shrink-0 text-muted-foreground text-xs">
                        {t("automations.form.seconds")}
                      </span>
                    </div>
                  )}
                </div>

                {errors.at ? (
                  <FieldError errors={[{ message: errors.at }]} />
                ) : null}
                {errors.interval ? (
                  <FieldError errors={[{ message: errors.interval }]} />
                ) : null}

                {recurrenceKind === "weekly" ? (
                  <fieldset className="flex min-w-0 flex-wrap gap-1">
                    <legend className="sr-only">
                      {t("automations.form.weekdays")}
                    </legend>
                    {WEEKDAY_LABELS.map(({ day, key }) => {
                      const selected = weekdays.includes(day);

                      return (
                        <Button
                          aria-pressed={selected}
                          key={day}
                          onClick={() => {
                            toggleWeekday(day);
                          }}
                          size="xs"
                          type="button"
                          variant={selected ? "secondary" : "outline"}
                        >
                          {t(key)}
                        </Button>
                      );
                    })}
                  </fieldset>
                ) : null}

                {errors.weekdays ? (
                  <FieldError errors={[{ message: errors.weekdays }]} />
                ) : null}

                <p className="text-muted-foreground text-xs">
                  {t("automations.form.timeZone")}
                  {scheduleTimeZone === undefined
                    ? ""
                    : scheduleTimeZone === null
                      ? `: ${t("automations.form.timeZoneHost")}`
                      : `: ${scheduleTimeZone} · ${t("automations.form.timeZoneHint")}`}
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-1">
                  <GroupLabel>{t("automations.form.outputMode")}</GroupLabel>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          aria-label={t("automations.form.outputHelp")}
                          className="size-5 text-muted-foreground"
                          size="icon-xs"
                          type="button"
                          variant="ghost"
                        />
                      }
                    >
                      <CircleHelpIcon className="size-3.5" />
                    </TooltipTrigger>
                    <TooltipContent className="block max-w-64">
                      <span className="block">
                        {t("automations.form.outputIsolatedHint")}
                      </span>
                      <span className="mt-1 block">
                        {t("automations.form.outputMergedHint")}
                      </span>
                    </TooltipContent>
                  </Tooltip>
                </div>
                <RadioGroup
                  aria-label={t("automations.form.outputMode")}
                  id="automation-output"
                  onValueChange={(value: string) => {
                    if (value === "merged" || value === "isolated") {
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
              </div>

              <div className="flex flex-col gap-2">
                <GroupLabel>{t("automations.form.approvalPolicy")}</GroupLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setApprovalPolicy(value);
                    }
                  }}
                  value={approvalPolicy}
                >
                  <SelectTrigger
                    aria-label={t("automations.form.approvalPolicy")}
                    className="w-full"
                    id="automation-approval"
                  >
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
                <p className="text-muted-foreground text-xs">
                  {t(`approvalPolicy.hints.${effectiveApprovalPolicy}`)}
                </p>
              </div>

              <div className="flex flex-col gap-2">
                <GroupLabel>{t("automations.form.effort")}</GroupLabel>
                <Select
                  onValueChange={(value: string | null) => {
                    if (value !== null) {
                      setEffort(value);
                    }
                  }}
                  value={effort}
                >
                  <SelectTrigger
                    aria-label={t("automations.form.effort")}
                    className="w-full"
                    id="automation-effort"
                  >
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
              </div>

              {automation === null ? null : (
                <div className="flex items-center justify-between gap-3">
                  <label
                    className="text-muted-foreground text-xs"
                    htmlFor="automation-enabled"
                  >
                    {t("automations.form.enabled")}
                  </label>
                  <Switch
                    checked={enabled}
                    id="automation-enabled"
                    onCheckedChange={setEnabled}
                  />
                </div>
              )}
            </div>
          </div>
        </form>

        <DialogFooter className="mx-0 mb-0 shrink-0 rounded-none p-4">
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
