import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AUTOMATION_CLOCK_TIME_PATTERN as CLOCK_TIME_PATTERN,
  AUTOMATION_NAME_MAX_LENGTH,
  AUTOMATION_PROMPT_MAX_LENGTH,
  DEFAULT_APPROVAL_POLICY,
  DEFAULT_AUTOMATION_OUTPUT_MODE,
  DEFAULT_BOT_ID,
  MIN_AUTOMATION_INTERVAL_SECONDS,
} from "@workspace/agent-client";
import type {
  ApprovalPolicy,
  Automation,
  AutomationOutputMode,
  RecurrenceDraft,
} from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import type { ModelRef } from "@workspace/shared/model";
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
import { toast } from "@workspace/ui/components/toast";
import { CalendarClockIcon } from "@workspace/ui/icons";
import { flattenModels } from "@workspace/ui/lib/models";
import type { ModelOption } from "@workspace/ui/lib/models";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ApprovalPolicySelect } from "../approval-policy-select";
import {
  Composer,
  ComposerEditor,
  ComposerFooter,
  ComposerTools,
  useComposerDraft,
  useComposerState,
} from "../composer";
import type { AgentCommand, AgentSkill, ComposerQuestion } from "../composer";
import { ModelSelect } from "../model-select";
import { ProjectSelect } from "../project-select";
import { invalidateAutomationReads } from "./automation-actions";
import { WEEKDAY_LABELS } from "./automation-format";
import { WaitReviewBadge } from "./automation-wait-review";

const INHERIT = "inherit";
const NO_PROJECT = "__none__";

type RecurrenceKind = RecurrenceDraft["type"];

type Draft = {
  readonly approvalPolicy: ApprovalPolicy | null;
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

const DEFAULT_DRAFT: Draft = {
  approvalPolicy: null,
  at: "09:00",
  botId: DEFAULT_BOT_ID,
  effort: INHERIT,
  enabled: true,
  everySeconds: 3600,
  modelKey: INHERIT,
  name: "",
  outputMode: DEFAULT_AUTOMATION_OUTPUT_MODE,
  projectId: NO_PROJECT,
  prompt: "",
  recurrenceKind: "daily",
  weekdays: [1, 2, 3, 4, 5],
};

const toDraft = (automation: Automation | null): Draft =>
  automation === null
    ? DEFAULT_DRAFT
    : {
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
      };

const serialize = (draft: Draft): string =>
  JSON.stringify({
    ...draft,
    weekdays: [...draft.weekdays].toSorted((left, right) => left - right),
  });

const labelOf = (labels: ReadonlyMap<string, string>, value: unknown): string =>
  labels.get(String(value)) ?? "";

const NO_COMMANDS: AgentCommand[] = [];
const NO_SKILLS: AgentSkill[] = [];
const PROMPT_PARAGRAPH = /\r?\n/u;

/** Turns a stored plain-text prompt into the paragraph document the Composer reads. */
const toParentDocument = (text: string): unknown => {
  if (text === "") {
    return undefined;
  }

  return {
    content: text.split(PROMPT_PARAGRAPH).map((line) => ({
      ...(line === "" ? {} : { content: [{ text: line, type: "text" }] }),
      type: "paragraph",
    })),
    type: "doc",
  };
};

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

type PromptComposerProps = {
  readonly initialPrompt: string;
  readonly invalid: boolean;
  readonly models: ModelOption[];
  readonly onModelChange: (model: ModelRef) => void;
  readonly onModelEffortChange: (effort: ModelEffort) => void;
  readonly onModelInherit: () => void;
  readonly onPromptChange: (prompt: string) => void;
  readonly onSubmit: (question: ComposerQuestion) => Promise<void>;
  readonly pending: boolean;
  readonly model: ModelRef | undefined;
  readonly modelEffort: ModelEffort | undefined;
};

/**
 * The prompt of an Automation, in the Composer that a session uses.
 *
 * The Composer is mounted with the current prompt once. Later prompt changes
 * come from the editor, so a parent render never rewrites the reader's caret.
 */
function PromptComposer({
  initialPrompt,
  invalid,
  models,
  model,
  modelEffort,
  onModelChange,
  onModelEffortChange,
  onModelInherit,
  onPromptChange,
  onSubmit,
  pending,
}: PromptComposerProps) {
  const { t } = useTranslation();
  const [initial] = React.useState(() => ({
    doc: toParentDocument(initialPrompt),
    text: initialPrompt,
  }));
  const draft = useComposerDraft({
    initialDoc: initial.doc,
    initialText: initial.text,
  });
  const state = useComposerState(draft);

  React.useEffect(() => {
    onPromptChange(state.text);
  }, [onPromptChange, state.text]);

  return (
    <Composer
      attachments={false}
      canSubmit={!pending}
      className="w-full"
      draft={draft}
      inputGroupClassName="bg-card"
      onSubmit={onSubmit}
    >
      <ComposerEditor
        ariaLabel={t("automations.form.prompt")}
        className="max-h-80 min-h-32 overflow-y-auto"
        commands={NO_COMMANDS}
        invalid={invalid}
        placeholder={t("automations.form.promptPlaceholder")}
        skills={NO_SKILLS}
      />
      <ComposerFooter>
        <ComposerTools>
          <ModelSelect
            inheritLabel={t("automations.form.inheritBot")}
            model={model}
            modelEffort={modelEffort}
            models={models}
            onInherit={onModelInherit}
            onModelChange={onModelChange}
            onModelEffortChange={onModelEffortChange}
            triggerId="automation-model"
          />
        </ComposerTools>
      </ComposerFooter>
    </Composer>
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
  readonly promptRevision: number;
  readonly setBaseline: React.Dispatch<React.SetStateAction<Draft>>;
  readonly setDraft: React.Dispatch<React.SetStateAction<Draft>>;
  readonly setErrors: React.Dispatch<React.SetStateAction<FormErrors>>;
  readonly setPromptRevision: React.Dispatch<React.SetStateAction<number>>;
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
  readonly automation: Automation | null;
  readonly children: React.ReactNode;
}) {
  const [baseline, setBaseline] = React.useState<Draft>(() =>
    toDraft(automation)
  );
  const [draft, setDraft] = React.useState<Draft>(baseline);
  const [errors, setErrors] = React.useState<FormErrors>({});
  const [promptRevision, setPromptRevision] = React.useState(0);

  return (
    <OverviewDraftContext.Provider
      value={{
        baseline,
        draft,
        errors,
        promptRevision,
        setBaseline,
        setDraft,
        setErrors,
        setPromptRevision,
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
  onCancel,
  onSaved,
  waiting,
}: {
  readonly automation: Automation | null;
  /** A create page leaves the page instead of restoring empty fields. */
  readonly onCancel?: () => void;
  readonly onSaved?: (automation: Automation) => void;
  readonly waiting: number;
}) {
  const { i18n, t } = useTranslation();
  const queryClient = useQueryClient();
  const {
    baseline,
    draft,
    errors,
    promptRevision,
    setBaseline,
    setDraft,
    setErrors,
    setPromptRevision,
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
  const modelRef =
    draft.modelKey === INHERIT
      ? undefined
      : {
          modelId: draft.modelKey.split("/").slice(1).join("/"),
          providerId: draft.modelKey.split("/")[0] ?? "",
        };
  const modelEffort =
    draft.effort === INHERIT ? undefined : (draft.effort as ModelEffort);
  const effectiveApprovalPolicy =
    draft.approvalPolicy ??
    bot?.defaultApprovalPolicy ??
    DEFAULT_APPROVAL_POLICY;

  const botLabels = new Map(bots.map((item) => [item.id, item.name]));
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

  const handlePromptChange = React.useCallback(
    (prompt: string): void => {
      setDraft((previous) =>
        previous.prompt === prompt ? previous : { ...previous, prompt }
      );
      setErrors((previous) =>
        previous.prompt === undefined
          ? previous
          : { ...previous, prompt: undefined }
      );
    },
    [setDraft, setErrors]
  );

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
    mutationFn: async (next: Draft) => {
      const approvalPolicy =
        next.approvalPolicy === null
          ? {}
          : { approvalPolicy: next.approvalPolicy };
      const common = {
        model:
          next.modelKey === INHERIT
            ? null
            : {
                modelId: next.modelKey.split("/").slice(1).join("/"),
                providerId: next.modelKey.split("/")[0] ?? "",
              },
        modelEffort: next.effort === INHERIT ? null : next.effort,
        name: next.name.trim() === "" ? null : next.name.trim(),
        outputMode: next.outputMode,
        projectId: next.projectId === NO_PROJECT ? null : next.projectId,
        prompt: next.prompt.trim(),
        recurrence: buildRecurrence(next),
      };

      if (automation === null) {
        return await client.automation.create({
          ...approvalPolicy,
          ...common,
          botId: next.botId,
        });
      }

      return await client.automation.update({
        ...approvalPolicy,
        ...common,
        automationId: automation.id,
        botId: next.botId,
        enabled: next.enabled,
      });
    },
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
        setPromptRevision((value) => value + 1);
      }
      await invalidateAutomationReads(queryClient, saved.automation.id);
      onSaved?.(saved.automation);
    },
  });

  const validate = (next: Draft): FormErrors => {
    const nextErrors: FormErrors = {};

    if (next.prompt.trim() === "") {
      nextErrors.prompt = t("automations.form.promptRequired");
    } else if (next.prompt.trim().length > AUTOMATION_PROMPT_MAX_LENGTH) {
      nextErrors.prompt = t("automations.form.promptTooLong", {
        max: AUTOMATION_PROMPT_MAX_LENGTH,
      });
    }
    if (
      next.recurrenceKind !== "interval" &&
      !CLOCK_TIME_PATTERN.test(next.at)
    ) {
      nextErrors.at = t("automations.form.invalidTime");
    }
    if (next.recurrenceKind === "weekly" && next.weekdays.length === 0) {
      nextErrors.weekdays = t("automations.form.invalidWeekdays");
    }
    if (
      next.recurrenceKind === "interval" &&
      next.everySeconds < MIN_AUTOMATION_INTERVAL_SECONDS
    ) {
      nextErrors.interval = t("automations.form.invalidInterval");
    }

    return nextErrors;
  };

  /** Validates and saves one draft, so the Composer can restore a refused send. */
  const persist = async (candidate: Draft): Promise<void> => {
    if (saveMutation.isPending) {
      throw new Error("An Automation save is already in progress.");
    }

    const nextErrors = validate(candidate);

    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      throw new Error("The Automation form is not valid.");
    }

    await saveMutation.mutateAsync(candidate);
  };

  const submit = (): void => {
    if (!dirty || saveMutation.isPending) {
      return;
    }

    void persist(draftRef.current).catch(() => undefined);
  };

  const cancel = (): void => {
    if (onCancel !== undefined) {
      onCancel();
      return;
    }

    setDraft(baseline);
    setErrors({});
    setPromptRevision((value) => value + 1);
  };

  const scheduleTimeZone =
    automation !== null && automation.recurrence.type !== "interval"
      ? automation.recurrence.timeZone
      : settingsQuery.data?.timeZone;
  const submitLabel =
    automation === null ? t("automations.create") : t("automations.save");

  return (
    <div
      className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-8 px-6 py-10"
      data-slot="automation-overview"
    >
      <header className="flex flex-col gap-2">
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
          {automation === null ? null : (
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
          )}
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
          {automation === null ? null : (
            <span className="inline-flex items-center gap-1">
              <span>{t("automations.overview.lastUpdate")}</span>
              <RelativeTime
                at={new Date(automation.updatedAt)}
                className="text-muted-foreground"
              />
            </span>
          )}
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
                  updateDraft({ recurrenceKind: value });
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
                id="automation-recurrence"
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
            {automation === null ? null : (
              <>
                <span className="text-muted-foreground">
                  {t("automations.overview.starting")}
                </span>
                <Token>
                  {new Intl.DateTimeFormat(i18n.language, {
                    day: "2-digit",
                    month: "2-digit",
                    year: "numeric",
                  }).format(automation.createdAt)}
                </Token>
              </>
            )}
            <span className="text-muted-foreground">
              {t("automations.overview.every")}
            </span>
            {draft.recurrenceKind === "interval" ? (
              <>
                <Input
                  aria-invalid={Boolean(errors.interval)}
                  aria-label={t("automations.form.everySeconds")}
                  className="h-8 w-24 text-center tabular-nums"
                  id="automation-interval"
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
                  id="automation-at"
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
          <p className="text-muted-foreground text-xs">
            {t("automations.form.timeZone")}
            {scheduleTimeZone === undefined
              ? ""
              : scheduleTimeZone === null
                ? `: ${t("automations.form.timeZoneHost")}`
                : `: ${scheduleTimeZone} · ${t("automations.form.timeZoneHint")}`}
          </p>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-medium text-muted-foreground text-xs">
          {t("automations.overview.instructions")}
        </h2>
        <PromptComposer
          initialPrompt={draft.prompt}
          invalid={Boolean(errors.prompt)}
          key={promptRevision}
          model={modelRef}
          modelEffort={modelEffort}
          models={models}
          onModelChange={(next) => {
            updateDraft({ modelKey: `${next.providerId}/${next.modelId}` });
          }}
          onModelEffortChange={(next) => {
            updateDraft({ effort: next });
          }}
          onModelInherit={() => {
            updateDraft({ modelKey: INHERIT });
          }}
          onPromptChange={handlePromptChange}
          onSubmit={async (question) => {
            await persist({ ...draftRef.current, prompt: question.text });
          }}
          pending={saveMutation.isPending}
        />
        {errors.prompt === undefined ? null : (
          <FieldError errors={[{ message: errors.prompt }]} />
        )}
        <div className="flex">
          <ProjectSelect
            noneLabel={t("automations.form.inheritBot")}
            onProjectChange={(next) => {
              updateDraft({ projectId: next ?? NO_PROJECT });
            }}
            projectId={
              draft.projectId === NO_PROJECT ? undefined : draft.projectId
            }
            projects={projects}
            triggerId="automation-project"
          />
        </div>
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
                id="automation-bot"
              >
                <SelectValue>
                  {({ value }) => labelOf(botLabels, value)}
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
          <SettingRow label={t("automations.form.approvalPolicy")}>
            <ApprovalPolicySelect
              approvalPolicy={effectiveApprovalPolicy}
              onApprovalPolicyChange={(next) => {
                updateDraft({ approvalPolicy: next });
              }}
            />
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
                id="automation-output"
              >
                <SelectValue>
                  {({ value }) => labelOf(outputLabels, value)}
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
              onClick={submit}
              size="sm"
              type="button"
            >
              {submitLabel}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
