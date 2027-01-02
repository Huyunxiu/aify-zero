import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import type { ShouldBlockFn } from "@tanstack/react-router";
import {
  AUTOMATION_NAME_MAX_LENGTH,
  DEFAULT_APPROVAL_POLICY,
  DEFAULT_AUTOMATION_OUTPUT_MODE,
  DEFAULT_BOT_ID,
  DEFAULT_RUN_GUARD_SETTINGS,
  timeZoneOrHost,
} from "@workspace/agent-client";
import type {
  ApprovalPolicy,
  Automation,
  AutomationOutputMode,
} from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import type { ModelRef } from "@workspace/shared/model";
import { BotAvatar } from "@workspace/ui/blocks/bots/bot-avatar";
import { RelativeTime } from "@workspace/ui/blocks/relative-time";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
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
import { AlertTriangleIcon } from "@workspace/ui/icons";
import { flattenModels, sameModel } from "@workspace/ui/lib/models";
import type { ModelOption } from "@workspace/ui/lib/models";
import {
  formatBudgetK,
  parseBudgetK,
} from "@workspace/ui/lib/run-guard-budget";
import { client } from "@workspace/ui/lib/transport/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { BotSelect } from "../bots/bot-select";
import {
  PromptComposer,
  useComposerDraft,
  useComposerSkills,
  useComposerState,
} from "../composer";
import type { AgentCommand, AgentSkill, ComposerQuestion } from "../composer";
import { textToJSONContent } from "../composer/prompt-tag";
import { ProjectSelect } from "../projects/project-select";
import { RunGuardBudgetInput } from "../run-guard-budget-input";
import { invalidateAutomationReads } from "./automation-actions";
import {
  automationDetailTab,
  validateAutomationDetailSearch,
} from "./automation-detail-search";
import { automationPromptIssues } from "./automation-prompt";
import { AutomationTriggerEditor } from "./automation-trigger";
import {
  DEFAULT_TRIGGER_DRAFT,
  triggerDraftFromAutomation,
  triggerDraftProblems,
  triggerDraftRecurrence,
  triggerDraftWindow,
} from "./automation-trigger-state";
import type { TriggerDraft } from "./automation-trigger-state";
import { WaitReviewBadge } from "./automation-wait-review";

const INHERIT = "inherit";
const NO_PROJECT = "__none__";

type BudgetMode = "inherit" | "unlimited" | "custom";

type Draft = TriggerDraft & {
  readonly approvalPolicy: ApprovalPolicy | null;
  readonly botId: string;
  readonly computerId: string;
  readonly effort: string;
  readonly enabled: boolean;
  readonly modelKey: string;
  readonly name: string;
  readonly outputMode: AutomationOutputMode;
  readonly projectId: string;
  readonly prompt: string;
  readonly runBudgetMode: BudgetMode;
  readonly runBudgetK: string;
};

type FormErrors = {
  prompt?: string;
};

const DEFAULT_DRAFT: Draft = {
  ...DEFAULT_TRIGGER_DRAFT,
  approvalPolicy: null,
  botId: DEFAULT_BOT_ID,
  computerId: INHERIT,
  effort: INHERIT,
  enabled: true,
  modelKey: INHERIT,
  name: "",
  outputMode: DEFAULT_AUTOMATION_OUTPUT_MODE,
  projectId: NO_PROJECT,
  prompt: "",
  runBudgetMode: "inherit",
  runBudgetK: formatBudgetK(DEFAULT_RUN_GUARD_SETTINGS.automationBudgetTokens),
};

const toDraft = (automation: Automation | null): Draft =>
  automation === null
    ? DEFAULT_DRAFT
    : {
        ...triggerDraftFromAutomation(automation),
        approvalPolicy: automation.approvalPolicy,
        botId: automation.botId,
        computerId: automation.computerId ?? INHERIT,
        effort: automation.modelEffort ?? INHERIT,
        enabled: automation.enabled,
        modelKey:
          automation.model === null
            ? INHERIT
            : `${automation.model.providerId}/${automation.model.modelId}`,
        name: automation.name ?? "",
        outputMode: automation.outputMode,
        projectId: automation.projectId ?? NO_PROJECT,
        prompt: automation.prompt,
        runBudgetMode:
          automation.runGuard?.budgetTokens === undefined
            ? "inherit"
            : automation.runGuard.budgetTokens === null
              ? "unlimited"
              : "custom",
        runBudgetK:
          typeof automation.runGuard?.budgetTokens === "number"
            ? formatBudgetK(automation.runGuard.budgetTokens)
            : DEFAULT_DRAFT.runBudgetK,
      };

const serialize = (draft: Draft): string =>
  JSON.stringify({
    ...draft,
    weekdays: [...draft.weekdays].toSorted((left, right) => left - right),
  });

const labelOf = (labels: ReadonlyMap<string, string>, value: unknown): string =>
  labels.get(String(value)) ?? "";

const leaveTabOf = (search: unknown): "overview" | "runs" => {
  const record =
    typeof search === "object" && search !== null
      ? (search as Record<string, unknown>)
      : {};

  return automationDetailTab(validateAutomationDetailSearch(record));
};

const NO_COMMANDS: AgentCommand[] = [];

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

type InstructionsComposerProps = {
  readonly approvalPolicy: ApprovalPolicy;
  readonly initialPrompt: string;
  readonly invalid: boolean;
  readonly model: ModelRef | undefined;
  readonly modelEffort: ModelEffort | undefined;
  readonly models: ModelOption[];
  readonly onApprovalPolicyChange: (policy: ApprovalPolicy) => void;
  readonly onModelChange: (model: ModelRef) => void;
  readonly onModelEffortChange: (effort: ModelEffort) => void;
  readonly onModelInherit: () => void;
  readonly onPromptChange: (prompt: string) => void;
  readonly onSaveShortcut: () => void;
  readonly onSubmit: (question: ComposerQuestion) => Promise<void>;
  readonly skills: AgentSkill[];
};

/**
 * The prompt of an Automation, in the shared Composer surface.
 *
 * The Composer is mounted with the current prompt once. Later prompt changes
 * come from the editor, so a parent render never rewrites the reader's caret.
 * The prompt is kept as serialized text, so a skill link restores as a tag.
 */
function InstructionsComposer({
  approvalPolicy,
  initialPrompt,
  invalid,
  models,
  model,
  modelEffort,
  onApprovalPolicyChange,
  onModelChange,
  onModelEffortChange,
  onModelInherit,
  onPromptChange,
  onSaveShortcut,
  onSubmit,
  skills,
}: InstructionsComposerProps) {
  const { t } = useTranslation();
  const [initial] = React.useState(() => ({
    doc: textToJSONContent(initialPrompt),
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
    <PromptComposer
      approvalPolicy={approvalPolicy}
      ariaLabel={t("automations.form.prompt")}
      attachments={false}
      canSubmit={false}
      className="w-full"
      commands={NO_COMMANDS}
      draft={draft}
      editorClassName="max-h-80 min-h-32 overflow-y-auto"
      inheritLabel={t("automations.form.inheritBot")}
      inputGroupClassName="bg-card"
      invalid={invalid}
      model={model}
      modelEffort={modelEffort}
      models={models}
      modelTriggerId="automation-model"
      onApprovalPolicyChange={onApprovalPolicyChange}
      onModelChange={onModelChange}
      onModelEffortChange={onModelEffortChange}
      onModelInherit={onModelInherit}
      onSaveShortcut={onSaveShortcut}
      onSubmit={onSubmit}
      placeholder={t("automations.form.promptPlaceholder")}
      skills={skills}
      submitOnEnter={false}
    />
  );
}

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
  const { t } = useTranslation();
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
  const computersQuery = useQuery({
    queryKey: ["list_computers"],
    queryFn: async () => await client.computer.list(),
  });
  const settingsQuery = useQuery({
    queryKey: ["get_settings"],
    queryFn: async () => await client.setting.get(),
  });

  const bots = botsQuery.data?.bots ?? [];
  const projects = projectsQuery.data?.projects ?? [];
  const computers = computersQuery.data?.computers ?? [];
  const models = flattenModels(settingsQuery.data?.providers ?? []);
  const { isReady: skillsReady, skills } = useComposerSkills({
    botId: draft.botId,
    projectId: draft.projectId === NO_PROJECT ? undefined : draft.projectId,
  });
  const bot = bots.find((item) => item.id === draft.botId);
  const botName = bot?.name ?? draft.botId;
  const dirty = serialize(draft) !== serialize(baseline);
  const dirtyRef = React.useRef(dirty);
  React.useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  const skipOnSavedRef = React.useRef(false);
  const shouldBlockLeave = React.useCallback<ShouldBlockFn>(
    ({ current, next }) => {
      if (!dirtyRef.current) {
        return false;
      }

      if (current.pathname === next.pathname) {
        return (
          leaveTabOf(current.search) === "overview" &&
          leaveTabOf(next.search) === "runs"
        );
      }

      return true;
    },
    []
  );
  const beforeUnload = React.useCallback(() => dirtyRef.current, []);
  const leaveBlocker = useBlocker({
    enableBeforeUnload: beforeUnload,
    shouldBlockFn: shouldBlockLeave,
    withResolver: true,
  });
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
  const resolvedModel = modelRef ?? bot?.defaultModel ?? undefined;
  const modelUnavailable =
    botsQuery.isSuccess &&
    settingsQuery.isSuccess &&
    (resolvedModel === undefined ||
      !models.some((option) => sameModel(option.ref, resolvedModel)));
  const availableSkillLocations = new Set(
    skills.map((skill) => skill.location)
  );
  const promptIssueMessage = (
    issues: ReturnType<typeof automationPromptIssues>
  ): string | undefined =>
    issues.length === 0
      ? undefined
      : issues
          .map((issue) =>
            issue.type === "tooLong"
              ? t("automations.form.promptTooLong", {
                  length: issue.length,
                  max: issue.max,
                })
              : t("automations.form.skillsUnavailable", {
                  skills: issue.names.join(", "),
                })
          )
          .join(" ");
  const promptIssueFor = (prompt: string): string | undefined =>
    promptIssueMessage(
      automationPromptIssues(prompt, availableSkillLocations, skillsReady)
    );
  const livePromptError = promptIssueFor(draft.prompt);
  const promptError = livePromptError ?? errors.prompt;
  const parsedCustomBudget = parseBudgetK(draft.runBudgetK);
  const customBudgetInvalid =
    draft.runBudgetMode === "custom" &&
    (!parsedCustomBudget.ok || parsedCustomBudget.value === null);
  const saveBlocked =
    modelUnavailable || livePromptError !== undefined || customBudgetInvalid;

  const outputLabels = new Map<string, string>([
    ["isolated", t("automations.form.outputIsolated")],
    ["merged", t("automations.form.outputMerged")],
  ]);
  const budgetModeLabels = new Map<string, string>([
    ["inherit", t("automations.form.runBudgetInherit")],
    ["unlimited", t("automations.form.runBudgetUnlimited")],
    ["custom", t("automations.form.runBudgetCustom")],
  ]);
  const updateDraft = (patch: Partial<Draft>): void => {
    setDraft((previous) => ({ ...previous, ...patch }));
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

  const scheduleTimeZone =
    automation !== null && automation.recurrence.type !== "interval"
      ? automation.recurrence.timeZone
      : settingsQuery.data?.timeZone;
  const effectiveTimeZone = timeZoneOrHost(scheduleTimeZone);

  const saveMutation = useMutation({
    mutationFn: async (next: Draft) => {
      const approvalPolicy =
        next.approvalPolicy === null
          ? {}
          : { approvalPolicy: next.approvalPolicy };
      const window = triggerDraftWindow(next, automation);
      const customBudget = parseBudgetK(next.runBudgetK);
      const runGuard =
        next.runBudgetMode === "inherit"
          ? null
          : next.runBudgetMode === "unlimited"
            ? { budgetTokens: null }
            : {
                budgetTokens: customBudget.ok ? customBudget.value : null,
              };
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
        computerId:
          next.projectId !== NO_PROJECT || next.computerId === INHERIT
            ? null
            : next.computerId,
        prompt: next.prompt.trim(),
        recurrence: triggerDraftRecurrence(next, effectiveTimeZone),
        startsAt: window.startsAt,
        endsAt: window.endsAt,
        runGuard,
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
      if (!skipOnSavedRef.current) {
        onSaved?.(saved.automation);
      }
    },
  });

  const validate = (next: Draft): FormErrors => {
    const nextErrors: FormErrors = {};

    if (next.prompt.trim() === "") {
      nextErrors.prompt = t("automations.form.promptRequired");
    }

    return nextErrors;
  };

  /** Validates and saves one draft, so the Composer can restore a refused send. */
  const persist = async (candidate: Draft): Promise<void> => {
    if (saveMutation.isPending) {
      throw new Error("An Automation save is already in progress.");
    }
    if (modelUnavailable) {
      throw new Error("The Automation has no available model.");
    }

    const nextErrors = validate(candidate);
    const candidatePromptError = promptIssueFor(candidate.prompt);

    setErrors(nextErrors);

    if (
      candidatePromptError !== undefined ||
      Object.keys(nextErrors).length > 0 ||
      triggerDraftProblems(candidate, automation).length > 0
    ) {
      throw new Error("The Automation form is not valid.");
    }

    await saveMutation.mutateAsync(candidate);
  };

  const submit = (): void => {
    if (!dirty || saveMutation.isPending || saveBlocked) {
      return;
    }

    void persist(draftRef.current).catch(() => undefined);
  };

  const resetDraft = (): void => {
    setDraft(baseline);
    setErrors({});
    setPromptRevision((value) => value + 1);
  };

  const cancel = (): void => {
    if (onCancel !== undefined) {
      onCancel();
      return;
    }

    resetDraft();
  };

  const discardAndLeave = (): void => {
    if (leaveBlocker.status !== "blocked") {
      return;
    }

    resetDraft();
    leaveBlocker.proceed();
  };

  const saveAndLeave = async (): Promise<void> => {
    if (leaveBlocker.status !== "blocked") {
      return;
    }

    skipOnSavedRef.current = automation === null;

    try {
      await persist(draftRef.current);
      leaveBlocker.proceed();
    } catch {
      leaveBlocker.reset();
    } finally {
      skipOnSavedRef.current = false;
    }
  };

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

      <AutomationTriggerEditor
        automation={automation}
        draft={draft}
        onChange={updateDraft}
        timeZone={scheduleTimeZone}
      />

      <section className="flex flex-col gap-2">
        <h2 className="font-medium text-muted-foreground text-xs">
          {t("automations.overview.instructions")}
        </h2>
        {modelUnavailable ? (
          <div
            className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-warning text-xs"
            role="alert"
          >
            <AlertTriangleIcon className="size-4 shrink-0" />
            <span>{t("automations.form.modelUnavailable")}</span>
          </div>
        ) : null}
        <InstructionsComposer
          approvalPolicy={effectiveApprovalPolicy}
          initialPrompt={draft.prompt}
          invalid={Boolean(promptError)}
          key={promptRevision}
          model={modelRef}
          modelEffort={modelEffort}
          models={models}
          onApprovalPolicyChange={(next) => {
            updateDraft({ approvalPolicy: next });
          }}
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
          onSaveShortcut={submit}
          onSubmit={async (question) => {
            await persist({ ...draftRef.current, prompt: question.text });
          }}
          skills={skills}
        />
        {promptError === undefined ? null : (
          <FieldError errors={[{ message: promptError }]} />
        )}
        <div className="flex flex-wrap items-center gap-1">
          <BotSelect
            botId={draft.botId}
            bots={bots}
            onBotChange={(next) => {
              updateDraft({ botId: next });
            }}
            triggerId="automation-bot"
          />
          <ProjectSelect
            noneLabel={t("projects.none")}
            onProjectChange={(next) => {
              updateDraft({
                projectId: next ?? NO_PROJECT,
                ...(next !== undefined ? { computerId: INHERIT } : {}),
              });
            }}
            projectId={
              draft.projectId === NO_PROJECT ? undefined : draft.projectId
            }
            projects={projects}
            triggerId="automation-project"
          />
          {draft.projectId === NO_PROJECT && computers.length > 1 ? (
            <Select
              items={[
                { value: INHERIT, label: t("automations.form.inheritBot") },
                ...computers.map((computer) => ({
                  value: computer.id,
                  label: computer.name,
                })),
              ]}
              value={draft.computerId}
              onValueChange={(value) => {
                if (value) {
                  updateDraft({ computerId: value });
                }
              }}
            >
              <SelectTrigger
                className="h-8 w-auto min-w-36 text-xs"
                id="automation-computer"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={INHERIT}>
                  {t("automations.form.inheritBot")}
                </SelectItem>
                {computers.map((computer) => (
                  <SelectItem key={computer.id} value={computer.id}>
                    {computer.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-medium text-muted-foreground text-xs">
          {t("automations.overview.capabilities")}
        </h2>
        <dl className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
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
          <SettingRow label={t("automations.form.runBudget")}>
            <div className="flex items-center gap-2">
              <Select
                onValueChange={(value: string | null) => {
                  if (
                    value === "inherit" ||
                    value === "unlimited" ||
                    value === "custom"
                  ) {
                    updateDraft({ runBudgetMode: value });
                  }
                }}
                value={draft.runBudgetMode}
              >
                <SelectTrigger
                  aria-label={t("automations.form.runBudget")}
                  className="w-full"
                  id="automation-run-budget"
                >
                  <SelectValue>
                    {({ value }) => labelOf(budgetModeLabels, value)}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent alignItemWithTrigger>
                  <SelectItem value="inherit">
                    {t("automations.form.runBudgetInherit")}
                  </SelectItem>
                  <SelectItem value="unlimited">
                    {t("automations.form.runBudgetUnlimited")}
                  </SelectItem>
                  <SelectItem value="custom">
                    {t("automations.form.runBudgetCustom")}
                  </SelectItem>
                </SelectContent>
              </Select>
              {draft.runBudgetMode === "custom" ? (
                <RunGuardBudgetInput
                  ariaLabel={t("automations.form.runBudgetCustom")}
                  className="w-20"
                  invalid={customBudgetInvalid}
                  onChange={(value) => {
                    updateDraft({ runBudgetK: value });
                  }}
                  value={draft.runBudgetK}
                />
              ) : null}
            </div>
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
              disabled={saveMutation.isPending || saveBlocked}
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

      <AlertDialog
        onOpenChange={(open) => {
          if (!open && leaveBlocker.status === "blocked") {
            leaveBlocker.reset();
          }
        }}
        open={leaveBlocker.status === "blocked"}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {automation === null
                ? t("automations.leaveTitleNew")
                : t("automations.leaveTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {automation === null
                ? t("automations.leaveDescriptionNew")
                : t("automations.leaveDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction
              disabled={saveMutation.isPending}
              onClick={discardAndLeave}
              variant="destructive"
            >
              {t("automations.discard")}
            </AlertDialogAction>
            <AlertDialogCancel disabled={saveMutation.isPending}>
              {t("automations.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={saveMutation.isPending || saveBlocked}
              loading={saveMutation.isPending}
              onClick={() => {
                void saveAndLeave();
              }}
            >
              {t("automations.save")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
