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
} from "@workspace/agent-client";
import { MODEL_EFFORT_LABELS } from "@workspace/shared/constants";
import type { ModelEffort } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import { BotAvatar } from "@workspace/ui/blocks/bot-avatar";
import { RelativeTime } from "@workspace/ui/blocks/relative-time";
import { Button } from "@workspace/ui/components/button";
import { FieldError } from "@workspace/ui/components/field";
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
import { toast } from "@workspace/ui/components/toast";
import { CalendarClockIcon } from "@workspace/ui/icons";
import { flattenModels } from "@workspace/ui/lib/models";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { invalidateAutomationReads } from "./automation-actions";
import { WEEKDAY_LABELS } from "./automation-format";
import { WaitReviewBadge } from "./automation-wait-review";

const INHERIT = "inherit";
const NO_PROJECT = "__none__";
const PROMPT_PREVIEW_CHARS = 260;

type RecurrenceKind = RecurrenceDraft["type"];

type Draft = {
  readonly approvalPolicy: ApprovalPolicy;
  readonly at: string;
  readonly botId: string;
  readonly effort: string;
  readonly enabled: boolean;
  readonly everySeconds: number;
  readonly modelKey: string;
  readonly name: string;
  readonly outputMode: AutomationOutputMode;
  readonly projectId: string;
  readonly prompt: string;
  readonly recurrenceKind: RecurrenceKind;
  readonly weekdays: number[];
};

type FormErrors = {
  at?: string;
  interval?: string;
  prompt?: string;
  weekdays?: string;
};

const toDraft = (automation: Automation): Draft => ({
  approvalPolicy: automation.approvalPolicy,
  at:
    automation.recurrence.type === "interval"
      ? "09:00"
      : automation.recurrence.at,
  botId: automation.botId,
  effort: automation.modelEffort ?? INHERIT,
  enabled: automation.enabled,
  everySeconds:
    automation.recurrence.type === "interval"
      ? automation.recurrence.everySeconds
      : 3600,
  modelKey:
    automation.model === null
      ? INHERIT
      : `${automation.model.providerId}/${automation.model.modelId}`,
  name: automation.name ?? "",
  outputMode: automation.outputMode,
  projectId: automation.projectId ?? NO_PROJECT,
  prompt: automation.prompt,
  recurrenceKind: automation.recurrence.type,
  weekdays:
    automation.recurrence.type === "weekly"
      ? automation.recurrence.weekdays
      : [1, 2, 3, 4, 5],
});

const serialize = (draft: Draft): string =>
  JSON.stringify({
    ...draft,
    weekdays: [...draft.weekdays].toSorted((left, right) => left - right),
  });

const labelOf = (labels: ReadonlyMap<string, string>, value: unknown): string =>
  labels.get(String(value)) ?? "";

/** A readable value for an entry that the stored Automation still names. */
function fallback(
  labels: ReadonlyMap<string, string>,
  value: unknown,
  fallbackLabel = String(value)
): string {
  return labels.get(String(value)) ?? fallbackLabel;
}

/** A calendar date, without the browser's weekday decoration. */
function formatDate(value: number, language: string): string {
  return new Intl.DateTimeFormat(language, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(value);
}

function Token({ children }: { readonly children: React.ReactNode }) {
  return (
    <span className="inline-flex h-8 min-w-8 items-center justify-center rounded-md border border-border bg-background px-2.5 text-sm tabular-nums">
      {children}
    </span>
  );
}

function DayButton({
  children,
  onClick,
  selected,
}: {
  readonly children: React.ReactNode;
  readonly onClick: () => void;
  readonly selected: boolean;
}) {
  return (
    <button
      aria-pressed={selected}
      className={cn(
        "inline-flex size-8 items-center justify-center rounded-full border text-sm transition-colors duration-150 ease-out focus-visible:outline-1 focus-visible:outline-primary",
        selected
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

/** One setting row in the access card. */
function SettingRow({
  children,
  label,
}: {
  readonly children: React.ReactNode;
  readonly label: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <dt className="min-w-0 text-sm">{label}</dt>
      <dd className="min-w-0 w-full sm:w-56">{children}</dd>
    </div>
  );
}

const buildRecurrence = (draft: Draft): RecurrenceDraft =>
  draft.recurrenceKind === "interval"
    ? { everySeconds: draft.everySeconds, type: "interval" }
    : draft.recurrenceKind === "weekly"
      ? { at: draft.at, type: "weekly", weekdays: draft.weekdays }
      : { at: draft.at, type: "daily" };

type OverviewDraftState = {
  readonly baseline: Draft;
  readonly draft: Draft;
  readonly errors: FormErrors;
  readonly expanded: boolean;
  readonly setBaseline: React.Dispatch<React.SetStateAction<Draft>>;
  readonly setDraft: React.Dispatch<React.SetStateAction<Draft>>;
  readonly setErrors: React.Dispatch<React.SetStateAction<FormErrors>>;
  readonly setExpanded: React.Dispatch<React.SetStateAction<boolean>>;
};

const OverviewDraftContext = React.createContext<OverviewDraftState | null>(
  null
);

/**
 * Keeps the editable draft above the Island layout.
 *
 * A selected run changes the Island group, so this provider holds the unsaved
 * values across that remount.
 */
export function AutomationOverviewDraftProvider({
  automation,
  children,
}: {
  readonly automation: Automation;
  readonly children: React.ReactNode;
}) {
  const [baseline, setBaseline] = React.useState<Draft>(() =>
    toDraft(automation)
  );
  const [draft, setDraft] = React.useState<Draft>(baseline);
  const [errors, setErrors] = React.useState<FormErrors>({});
  const [expanded, setExpanded] = React.useState(false);

  return (
    <OverviewDraftContext.Provider
      value={{
        baseline,
        draft,
        errors,
        expanded,
        setBaseline,
        setDraft,
        setErrors,
        setExpanded,
      }}
    >
      {children}
    </OverviewDraftContext.Provider>
  );
}

function useOverviewDraft(): OverviewDraftState {
  const state = React.useContext(OverviewDraftContext);

  if (state === null) {
    throw new Error(
      "AutomationOverview must be inside AutomationOverviewDraftProvider."
    );
  }

  return state;
}

/** One Automation in its editable Overview. */
export function AutomationOverview({
  automation,
  waiting,
}: {
  readonly automation: Automation;
  readonly waiting: number;
}) {
  const { i18n, t } = useTranslation();
  const queryClient = useQueryClient();
  const {
    baseline,
    draft,
    errors,
    expanded,
    setBaseline,
    setDraft,
    setErrors,
    setExpanded,
  } = useOverviewDraft();
  const draftRef = React.useRef(draft);
  React.useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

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

  const bots = botsQuery.data?.bots ?? [];
  const projects = projectsQuery.data?.projects ?? [];
  const models = flattenModels(settingsQuery.data?.providers ?? []);
  const bot = bots.find((item) => item.id === draft.botId);
  const botName = bot?.name ?? draft.botId;
  const dirty = serialize(draft) !== serialize(baseline);
  const isLong = draft.prompt.length > PROMPT_PREVIEW_CHARS;

  const botLabels = new Map(bots.map((item) => [item.id, item.name]));
  const projectLabels = new Map<string, string>([
    [NO_PROJECT, t("automations.noProject")],
    ...projects.map((item) => [item.id, item.name] as [string, string]),
  ]);
  const modelLabels = new Map<string, string>([
    [INHERIT, t("automations.form.inheritBot")],
    ...models.map((item): [string, string] => [
      `${item.ref.providerId}/${item.ref.modelId}`,
      item.name,
    ]),
  ]);
  if (draft.modelKey !== INHERIT && !modelLabels.has(draft.modelKey)) {
    modelLabels.set(draft.modelKey, draft.modelKey);
  }
  const effortLabels = new Map<string, string>([
    [INHERIT, t("automations.form.inheritBot")],
    ...MODEL_EFFORT_LABELS.map((value): [string, string] => [
      value,
      t(`modelEffort.values.${value}`),
    ]),
  ]);
  const approvalLabels = new Map<string, string>(
    APPROVAL_POLICIES.map((policy) => [
      policy,
      t(`approvalPolicy.values.${policy}`),
    ])
  );
  const outputLabels = new Map<string, string>([
    ["isolated", t("automations.form.outputIsolated")],
    ["merged", t("automations.form.outputMerged")],
  ]);
  const recurrenceLabels = new Map<string, string>([
    ["daily", t("automations.form.recurrenceDaily")],
    ["weekly", t("automations.form.recurrenceWeekly")],
    ["interval", t("automations.form.recurrenceInterval")],
  ]);

  const updateDraft = (
    patch: Partial<Draft>,
    error?: keyof FormErrors
  ): void => {
    setDraft((previous) => ({ ...previous, ...patch }));

    if (error === undefined) {
      return;
    }

    setErrors((previous) =>
      previous[error] === undefined
        ? previous
        : { ...previous, [error]: undefined }
    );
  };

  const toggleWeekday = (day: number): void => {
    setDraft((previous) => ({
      ...previous,
      weekdays: previous.weekdays.includes(day)
        ? previous.weekdays.filter((value) => value !== day)
        : [...previous.weekdays, day].toSorted((left, right) => left - right),
    }));
    setErrors((previous) =>
      previous.weekdays === undefined
        ? previous
        : { ...previous, weekdays: undefined }
    );
  };

  const saveMutation = useMutation({
    mutationFn: async (next: Draft) =>
      await client.automation.update({
        approvalPolicy: next.approvalPolicy,
        automationId: automation.id,
        botId: next.botId,
        enabled: next.enabled,
        model:
          next.modelKey === INHERIT
            ? null
            : {
                modelId: next.modelKey.split("/").slice(1).join("/"),
                providerId: next.modelKey.split("/")[0] ?? "",
              },
        modelEffort:
          next.effort === INHERIT ? null : (next.effort as ModelEffort),
        name: next.name.trim() === "" ? null : next.name.trim(),
        outputMode: next.outputMode,
        projectId: next.projectId === NO_PROJECT ? null : next.projectId,
        prompt: next.prompt.trim(),
        recurrence: buildRecurrence(next),
      }),
    onError: (error: unknown) => {
      toast({
        description: getErrorMessage(error),
        type: "error",
      });
    },
    onSuccess: async (saved, submitted) => {
      const next = toDraft(saved.automation);

      setBaseline(next);
      setErrors({});
      if (serialize(draftRef.current) === serialize(submitted)) {
        setDraft(next);
      }
      await invalidateAutomationReads(queryClient, automation.id);
    },
  });

  const validate = (): FormErrors => {
    const next: FormErrors = {};

    if (draft.prompt.trim() === "") {
      next.prompt = t("automations.form.promptRequired");
    } else if (draft.prompt.trim().length > AUTOMATION_PROMPT_MAX_LENGTH) {
      next.prompt = t("automations.form.promptTooLong", {
        max: AUTOMATION_PROMPT_MAX_LENGTH,
      });
    }
    if (
      draft.recurrenceKind !== "interval" &&
      !CLOCK_TIME_PATTERN.test(draft.at)
    ) {
      next.at = t("automations.form.invalidTime");
    }
    if (draft.recurrenceKind === "weekly" && draft.weekdays.length === 0) {
      next.weekdays = t("automations.form.invalidWeekdays");
    }
    if (
      draft.recurrenceKind === "interval" &&
      draft.everySeconds < MIN_AUTOMATION_INTERVAL_SECONDS
    ) {
      next.interval = t("automations.form.invalidInterval");
    }

    return next;
  };

  const submit = (): void => {
    if (!dirty || saveMutation.isPending) {
      return;
    }

    const nextErrors = validate();

    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    saveMutation.mutate(draft);
  };

  const cancel = (): void => {
    setDraft(baseline);
    setErrors({});
  };

  return (
    <form
      className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-8 px-6 py-10"
      data-slot="automation-overview"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <header className="flex flex-col gap-3">
        <span className="grid size-8 place-items-center rounded-lg bg-info/10 text-info">
          <CalendarClockIcon aria-hidden className="size-4" />
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={t("automations.form.name")}
            className="h-auto min-w-0 border-0 bg-transparent px-0 py-0 font-semibold text-3xl shadow-none md:text-3xl dark:bg-transparent"
            maxLength={AUTOMATION_NAME_MAX_LENGTH}
            onChange={(event) => {
              updateDraft({ name: event.target.value });
            }}
            placeholder={t("automations.form.namePlaceholder")}
            value={draft.name}
          />
          {waiting > 0 ? <WaitReviewBadge count={waiting} /> : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-muted-foreground text-xs">
          <span className="inline-flex items-center gap-2">
            <span>{t("automations.enabled")}</span>
            <Switch
              aria-label={t("automations.enabled")}
              checked={draft.enabled}
              onCheckedChange={(enabled) => {
                updateDraft({ enabled });
              }}
              size="sm"
            />
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span>{t("automations.overview.ownedBy")}</span>
            <BotAvatar
              avatarPath={bot?.avatarPath ?? null}
              botId={draft.botId}
              size="xs"
              version={bot?.updatedAt}
            />
            <span className="text-foreground">{botName}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span>{t("automations.overview.lastUpdate")}</span>
            <RelativeTime
              at={new Date(automation.updatedAt)}
              className="text-muted-foreground"
            />
          </span>
        </div>
      </header>

      <section className="flex flex-col gap-2">
        <h2 className="font-medium text-muted-foreground text-xs">
          {t("automations.overview.trigger")}
        </h2>
        <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
          <div className="flex">
            <Select
              onValueChange={(value: string | null) => {
                if (
                  value === "daily" ||
                  value === "weekly" ||
                  value === "interval"
                ) {
                  updateDraft({ recurrenceKind: value }, "at");
                  setErrors((previous) => ({
                    ...previous,
                    at: undefined,
                    interval: undefined,
                    weekdays: undefined,
                  }));
                }
              }}
              value={draft.recurrenceKind}
            >
              <SelectTrigger
                aria-label={t("automations.form.recurrence")}
                className="w-auto"
                id="automation-overview-recurrence"
              >
                <CalendarClockIcon aria-hidden className="size-4" />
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
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">
              {t("automations.overview.starting")}
            </span>
            <Token>{formatDate(automation.createdAt, i18n.language)}</Token>
            <span className="text-muted-foreground">
              {t("automations.overview.every")}
            </span>
            {draft.recurrenceKind === "interval" ? (
              <>
                <Input
                  aria-invalid={Boolean(errors.interval)}
                  aria-label={t("automations.form.everySeconds")}
                  className="h-8 w-24 text-center tabular-nums"
                  id="automation-overview-interval"
                  min={MIN_AUTOMATION_INTERVAL_SECONDS}
                  onChange={(event) => {
                    updateDraft(
                      { everySeconds: Number(event.target.value) || 0 },
                      "interval"
                    );
                  }}
                  step={60}
                  type="number"
                  value={draft.everySeconds}
                />
                <Token>
                  {t("automations.overview.units.second", {
                    count: draft.everySeconds,
                  })}
                </Token>
              </>
            ) : (
              <>
                <Token>1</Token>
                <Token>
                  {draft.recurrenceKind === "weekly"
                    ? t("automations.overview.units.week", { count: 1 })
                    : t("automations.overview.units.day", { count: 1 })}
                </Token>
                <span className="text-muted-foreground">
                  {t("automations.overview.at")}
                </span>
                <Input
                  aria-invalid={Boolean(errors.at)}
                  aria-label={t("automations.form.time")}
                  className="h-8 w-auto tabular-nums"
                  id="automation-overview-at"
                  onChange={(event) => {
                    updateDraft({ at: event.target.value }, "at");
                  }}
                  type="time"
                  value={draft.at}
                />
              </>
            )}
          </div>
          {errors.interval === undefined ? null : (
            <FieldError errors={[{ message: errors.interval }]} />
          )}
          {errors.at === undefined ? null : (
            <FieldError errors={[{ message: errors.at }]} />
          )}
          {draft.recurrenceKind === "weekly" ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">
                {t("automations.overview.on")}
              </span>
              {WEEKDAY_LABELS.map((entry) => (
                <DayButton
                  key={entry.day}
                  onClick={() => {
                    toggleWeekday(entry.day);
                  }}
                  selected={draft.weekdays.includes(entry.day)}
                >
                  {t(entry.key)}
                </DayButton>
              ))}
            </div>
          ) : null}
          {errors.weekdays === undefined ? null : (
            <FieldError errors={[{ message: errors.weekdays }]} />
          )}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-medium text-muted-foreground text-xs">
          {t("automations.overview.instructions")}
        </h2>
        <div
          className={cn(
            "rounded-xl border bg-card p-5",
            errors.prompt === undefined ? "border-border" : "border-destructive"
          )}
        >
          <Textarea
            aria-invalid={Boolean(errors.prompt)}
            aria-label={t("automations.form.prompt")}
            className={cn(
              "min-h-20 resize-none border-0 bg-transparent p-0 text-sm leading-6 shadow-none dark:bg-transparent",
              !expanded && isLong && "max-h-40 overflow-y-auto"
            )}
            onChange={(event) => {
              updateDraft({ prompt: event.target.value }, "prompt");
            }}
            value={draft.prompt}
          />
          {isLong ? (
            <div className="mt-4 flex justify-center">
              <Button
                aria-expanded={expanded}
                className="rounded-full px-4"
                onClick={() => {
                  setExpanded((value) => !value);
                }}
                size="xs"
                type="button"
                variant="outline"
              >
                {expanded
                  ? t("automations.overview.collapse")
                  : t("automations.overview.expand")}
              </Button>
            </div>
          ) : null}
        </div>
        {errors.prompt === undefined ? null : (
          <FieldError errors={[{ message: errors.prompt }]} />
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-medium text-muted-foreground text-xs">
          {t("automations.overview.capabilities")}
        </h2>
        <dl className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
          <SettingRow label={t("automations.form.bot")}>
            <Select
              onValueChange={(value: string | null) => {
                if (value !== null) {
                  updateDraft({ botId: value });
                }
              }}
              value={draft.botId}
            >
              <SelectTrigger
                aria-label={t("automations.form.bot")}
                className="w-full"
                id="automation-overview-bot"
              >
                <SelectValue>
                  {({ value }) => fallback(botLabels, value)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                {bots.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
          <SettingRow label={t("automations.columnProject")}>
            <Select
              onValueChange={(value: string | null) => {
                if (value !== null) {
                  updateDraft({ projectId: value });
                }
              }}
              value={draft.projectId}
            >
              <SelectTrigger
                aria-label={t("automations.columnProject")}
                className="w-full"
                id="automation-overview-project"
              >
                <SelectValue>
                  {({ value }) => fallback(projectLabels, value)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                <SelectItem value={NO_PROJECT}>
                  {t("automations.noProject")}
                </SelectItem>
                {projects.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
          <SettingRow label={t("automations.overview.model")}>
            <Select
              onValueChange={(value: string | null) => {
                if (value !== null) {
                  updateDraft({ modelKey: value });
                }
              }}
              value={draft.modelKey}
            >
              <SelectTrigger
                aria-label={t("automations.overview.model")}
                className="w-full"
                id="automation-overview-model"
              >
                <SelectValue>
                  {({ value }) => fallback(modelLabels, value)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                <SelectItem value={INHERIT}>
                  {t("automations.form.inheritBot")}
                </SelectItem>
                {models.map((item) => (
                  <SelectItem
                    key={`${item.ref.providerId}/${item.ref.modelId}`}
                    value={`${item.ref.providerId}/${item.ref.modelId}`}
                  >
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
          <SettingRow label={t("automations.form.effort")}>
            <Select
              onValueChange={(value: string | null) => {
                if (value !== null) {
                  updateDraft({ effort: value });
                }
              }}
              value={draft.effort}
            >
              <SelectTrigger
                aria-label={t("automations.form.effort")}
                className="w-full"
                id="automation-overview-effort"
              >
                <SelectValue>
                  {({ value }) => fallback(effortLabels, value)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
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
          </SettingRow>
          <SettingRow label={t("automations.form.approvalPolicy")}>
            <Select
              onValueChange={(value: string | null) => {
                if (
                  value === "readonly" ||
                  value === "edit" ||
                  value === "auto" ||
                  value === "unrestricted"
                ) {
                  updateDraft({ approvalPolicy: value });
                }
              }}
              value={draft.approvalPolicy}
            >
              <SelectTrigger
                aria-label={t("automations.form.approvalPolicy")}
                className="w-full"
                id="automation-overview-approval"
              >
                <SelectValue>
                  {({ value }) => fallback(approvalLabels, value)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                {APPROVAL_POLICIES.map((policy) => (
                  <SelectItem key={policy} value={policy}>
                    {t(`approvalPolicy.values.${policy}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingRow>
          <SettingRow label={t("automations.form.outputMode")}>
            <Select
              onValueChange={(value: string | null) => {
                if (value === "isolated" || value === "merged") {
                  updateDraft({ outputMode: value });
                }
              }}
              value={draft.outputMode}
            >
              <SelectTrigger
                aria-label={t("automations.form.outputMode")}
                className="w-full"
                id="automation-overview-output"
              >
                <SelectValue>
                  {({ value }) => fallback(outputLabels, value)}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger>
                <SelectItem value="isolated">
                  {t("automations.form.outputIsolated")}
                </SelectItem>
                <SelectItem value="merged">
                  {t("automations.form.outputMerged")}
                </SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>
        </dl>
      </section>

      {dirty ? (
        <div
          aria-live="polite"
          className="sticky bottom-4 z-20 mt-auto flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-2.5 shadow-md"
          data-slot="automation-unsaved-bar"
        >
          <p className="text-muted-foreground text-sm">
            {t("automations.overview.unsaved")}
          </p>
          <div className="flex items-center gap-2">
            <Button
              disabled={saveMutation.isPending}
              onClick={cancel}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t("automations.cancel")}
            </Button>
            <Button
              disabled={saveMutation.isPending}
              loading={saveMutation.isPending}
              size="sm"
              type="submit"
            >
              {t("automations.save")}
            </Button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
