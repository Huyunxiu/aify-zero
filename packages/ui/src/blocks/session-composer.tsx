import type {
  AgentTurn,
  AgentToolSet,
  AllowRule,
  ApprovalPolicy,
  BranchMetrics,
  ContextBreakdown,
  InboxItem,
} from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  CornerRightDownIcon,
  PlusIcon,
  Rows3Icon,
  ShieldCheckIcon,
} from "@workspace/ui/icons";
import type { ChatStatus } from "ai";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import type { ComposerDraft } from "../lib/composer-draft";
import type { ModelOption } from "../lib/models";
import { sameModel } from "../lib/models";
import type { SubmitMode } from "../lib/session-client";
import { cn } from "../lib/utils";
import { AllowRulesList } from "./allow-rules-list";
import { ApprovalPolicySelect } from "./approval-policy-select";
import { ActivityDock } from "./background-activity/activity-dock";
import { BackgroundActivityProvider } from "./background-activity/context";
import type { BackgroundActivityValue } from "./background-activity/context";
import { SubagentApprovalBar } from "./background-activity/subagent-approval-bar";
import type { ToolApprovalAnswer } from "./chain-of-turn";
import {
  Composer,
  ComposerAddAttachments,
  ComposerAttachments,
  ComposerButton,
  ComposerEditor,
  ComposerFooter,
  ComposerStop,
  ComposerSubmit,
  ComposerTools,
  useComposerRuntime,
  useComposerState,
} from "./composer";
import type { AgentCommand, AgentSkill, ComposerQuestion } from "./composer";
import { InboxDock } from "./inbox-dock";
import { ModelSelect } from "./model-select";
import type { ProjectSummary } from "./project-dialog";
import { ProjectSelect } from "./project-select";
import { QuestionnaireComposer } from "./questionnaire";
import type { QuestionnairePart } from "./questionnaire";
import { SESSION_COLUMN } from "./session-column";
import { SessionStatistics } from "./session-statistics";
import { ContextOccupancy } from "./token-context";

/**
 * What a session shows under its record: the queue, the background work, and
 * the Composer.
 *
 * The block takes plain values and callbacks, so it renders without a router, a
 * query client, or a server. A caller that holds the state keeps it; this block
 * only draws it and reports one event for each reader action.
 */
export type SessionComposerProps = {
  /** The background activity the `Background Dock` draws. */
  activity: BackgroundActivityValue;
  /**
   * Whether the selected Model takes an image.
   *
   * A surface that follows another session's Model has no Model list of its
   * own, so it states the fact instead of leaving the attachments disabled.
   */
  acceptsImage?: boolean;
  /** Active Allow Rules on this session. */
  allowRules?: readonly AllowRule[];
  /** The Approval Policy a new turn runs with. */
  approvalPolicy: ApprovalPolicy;
  /** The Context Breakdown a caller already holds; absent reads it on open. */
  breakdown?: ContextBreakdown;
  /** The commands the editor offers after `@`. */
  commands: AgentCommand[];
  /** Whether the Compact action may run now. */
  compactDisabled: boolean;
  /** The Draft the Composer edits and sends. */
  draft: ComposerDraft;
  /** Changes when a Shortcut asks this Composer for the focus. */
  focusRequest?: number;
  /** The window of the selected model. */
  maxTokens: number;
  /** The cumulative facts of the branch, inherited turns included. */
  metrics: BranchMetrics;
  /** The Bot's Model that settings no longer resolve, when there is one. */
  missingModel?: ModelRef;
  /** The selected Model. */
  model?: ModelRef;
  /** The effort the selected Model takes. */
  modelEffort?: ModelEffort;
  /** Every Model the reader can pick. */
  models: ModelOption[];
  onAllowRulesChange?: (rules: AllowRule[]) => void;
  onApprovalPolicyChange: (policy: ApprovalPolicy) => void;
  /** Picks what Enter means while a turn runs. */
  onBusyModeChange: (mode: SubmitMode) => void;
  /** Starts a compaction; absent when this view cannot compact. */
  onCompact?: () => void;
  /** Opens the Bot settings, where a missing Model is fixed. */
  onConfigureModel: () => void;
  onModelChange: (model: ModelRef) => void;
  onModelEffortChange: (effort: ModelEffort) => void;
  onProjectChange: (projectId: string | undefined) => void;
  /** Removes one queued item. */
  onQueueCancel: (itemId: string) => void;
  /** Removes every queued item. */
  onQueueClear: () => void;
  /** Sends the queue now. */
  onQueueSend: () => void;
  /** Answers the questionnaire the turn is held on. */
  onRespond: (
    approvalId: string,
    approved: boolean,
    answer?: ToolApprovalAnswer
  ) => void;
  /** Sends the Draft. The Composer puts the Draft back when this rejects. */
  onSubmit: (
    question: ComposerQuestion,
    mode?: SubmitMode
  ) => Promise<void> | void;
  /** Stops the reply and the work it started. */
  onStop: () => void;
  /** Stops the reply and leaves the subagents running. */
  onStopReplyOnly: () => void;
  /** The items the server holds for the next run. */
  pendingMessages: InboxItem[];
  /** The questionnaire whose form takes the Composer's place. */
  pendingQuestionnaire?: QuestionnairePart;
  /** The project the session runs in. */
  projectId?: string;
  /** A session keeps the project it was created in. */
  projectLocked: boolean;
  /** Every project the reader can pick. */
  projects: ProjectSummary[];
  /** Changes when a turn settles, so the breakdown refreshes at the seam. */
  revisionKey: string;
  /** The session whose breakdown is read; absent before the session exists. */
  sessionId?: string;
  /**
   * Whether the Composer draws the project, Model, and Approval Policy selects.
   *
   * A Side Session follows its host, so it has nothing to pick here.
   */
  showConfiguration?: boolean;
  /** The skills the editor offers after `/`. */
  skills: AgentSkill[];
  /** The state of the current turn. */
  status: ChatStatus;
  /** The loaded branch, for the recent output speeds. */
  turns: readonly AgentTurn<AgentToolSet>[];
  /** The settled Assistant Turns older than the loaded page. */
  unloadedTurnCount: number;
  /** The footprint of the prompt the next call will read. */
  usedTokens: number;
};

/** The slot the block fills: the reading column, at the bottom of a session. */
function Column({ children }: { readonly children: ReactNode }) {
  return (
    <div className="px-[var(--scrollbar-size)]">
      {/* The bar's width comes out of the record's box, so the input box
        reserves the same on both sides; the two blocks then center on one
        axis. */}
      <div
        className={cn(SESSION_COLUMN, "@container gap-2 border-t-0 pt-1 pb-4")}
      >
        {children}
      </div>
    </div>
  );
}

type BusyFooterActionsProps = {
  /** Picks what Enter means after a send. */
  onModeChange: (mode: SubmitMode) => void;
  /** Sends the Draft in the mode the reader picked. */
  onSubmit: (
    question: ComposerQuestion,
    mode?: SubmitMode
  ) => Promise<void> | void;
  /** Stops the reply and the work it started. */
  onStop: () => void;
  /** Stops the reply and leaves the subagents running. */
  onStopReplyOnly: () => void;
};

/**
 * The footer actions of a running turn.
 *
 * A Draft with content offers the two ways to add to the turn: wait for it, or
 * steer it. An empty Draft offers only Stop, because a send has nothing to
 * carry. One read of the Draft decides both sets, so they never show together.
 */
function BusyFooterActions({
  onModeChange,
  onSubmit,
  onStop,
  onStopReplyOnly,
}: BusyFooterActionsProps) {
  const { t } = useTranslation();
  const { canSubmit, draft } = useComposerRuntime();
  const { isEmpty } = useComposerState(draft);

  if (isEmpty) {
    return (
      <div className="flex shrink-0 items-center">
        <ComposerStop className="rounded-r-none" onStop={onStop} />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <ComposerButton
                aria-label={t("composer.stop.options")}
                className="-ml-px rounded-l-none border-l border-l-primary-foreground/20"
                size="icon-sm"
                variant="default"
              />
            }
          >
            <ChevronDownIcon aria-hidden="true" className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onStop}>
              {t("composer.stop.everything")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onStopReplyOnly}>
              {t("composer.stop.replyOnly")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }

  const send = (mode: SubmitMode) => {
    onModeChange(mode);
    void draft.send((question) => onSubmit(question, mode));
  };

  return (
    <div className="flex shrink-0 items-center gap-2">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label={t("composer.mode.followup")}
              className="text-muted-foreground"
              disabled={!canSubmit}
              onClick={() => send("followup")}
              size="sm"
              type="button"
              variant="ghost"
            />
          }
        >
          <Rows3Icon aria-hidden="true" />
          {t("composer.mode.followup")}
        </TooltipTrigger>
        <TooltipContent side="top">
          {t("composer.mode.followup")}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label={t("composer.mode.steering")}
              disabled={!canSubmit}
              onClick={() => send("steering")}
              size="sm"
              type="button"
              variant="default"
            />
          }
        >
          <CornerRightDownIcon aria-hidden="true" />
          {t("composer.mode.steering")}
        </TooltipTrigger>
        <TooltipContent side="top">
          {t("composer.mode.steering")}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

/**
 * The bottom area of one session, from the queue down to the Composer.
 *
 * The block owns the `Background Dock`'s value, because the dock and the
 * Composer read one snapshot. A caller that also draws the panel keeps its own
 * provider for that surface.
 */
export function SessionComposer({
  acceptsImage,
  activity,
  allowRules,
  approvalPolicy,
  breakdown,
  commands,
  compactDisabled,
  draft,
  focusRequest,
  maxTokens,
  metrics,
  missingModel,
  model,
  modelEffort,
  models,
  onAllowRulesChange,
  onApprovalPolicyChange,
  onBusyModeChange,
  onCompact,
  onConfigureModel,
  onModelChange,
  onModelEffortChange,
  onProjectChange,
  onQueueCancel,
  onQueueClear,
  onQueueSend,
  onRespond,
  onSubmit,
  onStop,
  onStopReplyOnly,
  pendingMessages,
  pendingQuestionnaire,
  projectId,
  projectLocked,
  projects,
  revisionKey,
  sessionId,
  showConfiguration = true,
  skills,
  status,
  turns,
  unloadedTurnCount,
  usedTokens,
}: SessionComposerProps) {
  const { t } = useTranslation();
  const isGenerating = status === "submitted" || status === "streaming";
  const selectedModel = models.find((option) => sameModel(option.ref, model));

  return (
    <BackgroundActivityProvider value={activity}>
      <Column>
        {missingModel === undefined ? null : (
          <div
            className="flex items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-warning text-xs"
            role="alert"
          >
            <div className="flex items-center gap-2">
              <AlertTriangleIcon className="size-4 shrink-0" />
              <span>
                {t("bots.model.missingWarning", {
                  model: `${missingModel.providerId}/${missingModel.modelId}`,
                })}
              </span>
            </div>
            <Button
              onClick={onConfigureModel}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("bots.actions.configure")}
            </Button>
          </div>
        )}
        <InboxDock
          busy={isGenerating}
          messages={pendingMessages}
          onCancel={onQueueCancel}
          onClear={onQueueClear}
          onSend={onQueueSend}
        />
        <SubagentApprovalBar />
        <ActivityDock />
        {pendingQuestionnaire === undefined ? (
          <>
            <Composer
              canSubmit={model !== undefined}
              draft={draft}
              multiple
              onSubmit={onSubmit}
            >
              <ComposerAttachments />
              <ComposerEditor
                commands={commands}
                focusRequest={focusRequest}
                skills={skills}
              />
              <ComposerFooter className="flex-wrap">
                <ComposerTools className="flex-wrap gap-0">
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<ComposerButton />}>
                      <PlusIcon className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="min-w-max">
                      <ComposerAddAttachments
                        disabled={
                          !(acceptsImage ?? selectedModel?.acceptsImage)
                        }
                      />
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {showConfiguration ? (
                    <>
                      <ModelSelect
                        models={models}
                        model={model}
                        modelEffort={modelEffort}
                        onModelChange={onModelChange}
                        onModelEffortChange={onModelEffortChange}
                      />
                      <ApprovalPolicySelect
                        approvalPolicy={approvalPolicy}
                        onApprovalPolicyChange={onApprovalPolicyChange}
                      />
                      {allowRules &&
                      allowRules.length > 0 &&
                      onAllowRulesChange ? (
                        <Popover>
                          <PopoverTrigger
                            render={
                              <ComposerButton
                                aria-label={t("allowRules.count", {
                                  count: allowRules.length,
                                })}
                              />
                            }
                          >
                            <ShieldCheckIcon className="size-4" />
                            <span className="tabular-nums">
                              {allowRules.length}
                            </span>
                          </PopoverTrigger>
                          <PopoverContent align="start" className="w-80 p-3">
                            <div className="mb-2 font-medium text-sm">
                              {t("allowRules.sessionTitle")}
                            </div>
                            <AllowRulesList
                              onChange={onAllowRulesChange}
                              rules={allowRules}
                            />
                          </PopoverContent>
                        </Popover>
                      ) : null}
                    </>
                  ) : null}
                </ComposerTools>
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  <SessionStatistics
                    metrics={metrics}
                    modelName={selectedModel?.name}
                    turns={turns}
                    unloadedTurnCount={unloadedTurnCount}
                  />
                  <ContextOccupancy
                    breakdown={breakdown}
                    compactDisabled={compactDisabled}
                    maxTokens={maxTokens}
                    modelName={selectedModel?.name}
                    onCompact={onCompact}
                    revisionKey={revisionKey}
                    sessionId={sessionId}
                    usedTokens={usedTokens}
                  />
                  {isGenerating ? (
                    <BusyFooterActions
                      onModeChange={onBusyModeChange}
                      onSubmit={onSubmit}
                      onStop={onStop}
                      onStopReplyOnly={onStopReplyOnly}
                    />
                  ) : (
                    <ComposerSubmit
                      label={t("composer.send.default")}
                      status={status}
                    />
                  )}
                </div>
              </ComposerFooter>
            </Composer>
            {showConfiguration ? (
              <div className="flex">
                <ProjectSelect
                  locked={projectLocked}
                  onProjectChange={onProjectChange}
                  projectId={projectId}
                  projects={projects}
                />
              </div>
            ) : null}
          </>
        ) : (
          <QuestionnaireComposer
            onRespond={onRespond}
            part={pendingQuestionnaire}
          />
        )}
      </Column>
    </BackgroundActivityProvider>
  );
}
