import { isAgentToolPart, summarizeSteps } from "@workspace/agent-client";
import type {
  AgentAssistantTurn,
  AgentToolSet,
  SessionStatus,
  TurnSummary,
} from "@workspace/agent-client";
import {
  extractInlineViewHandles,
  extractPluginHookGuardFailure,
} from "@workspace/shared/plugin";
import { AlertTriangleIcon, SplitIcon } from "@workspace/ui/icons";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/button";
import { CopyButton } from "../../components/copy-button";
import { Spinner } from "../../components/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../components/tooltip";
import { useElapsedMs } from "../../hooks/use-elapsed-ms";
import { useTouchPrimary } from "../../hooks/use-touch-primary";
import type { TurnStepsState } from "../../lib/session/session-client";
import { subagentSessionIdOf } from "../../lib/session/subagent-call";
import { cn } from "../../lib/utils";
import type { QuestionnairePlacement } from "../approval/questionnaire";
import { PluginGuardEscapeBanner } from "../capabilities/plugins/plugin-guard-escape-banner";
import { TurnUsagePopover } from "../metrics/turn-usage";
import {
  FramedPluginViewStack,
  StreamingPluginToolCard,
} from "../plugin-view/inline-plugin-view";
import {
  PluginViewTurnProvider,
  useSessionPluginCanvas,
} from "../plugin-view/plugin-view-context";
import {
  collectTurnDeliverables,
  DeliverableStrip,
} from "../preview/deliverable-strip";
import { SurfacedSubagentCard } from "../steps/create-subagent";
import {
  describeActiveStep,
  isVisibleStepPart,
  StepView,
} from "../steps/registry";
import {
  buildChainEntries,
  extractPendingApprovals,
  extractSurfacedSubagents,
  extractTurnPluginViews,
  shouldLoadStepsOnExpand,
  splitAssistantSteps,
} from "./assistant-entries";
import type { TurnContentStep } from "./assistant-entries";
import {
  AgentActivity,
  AgentActivityContent,
  AgentActivityHeader,
} from "./chain-of-turn";
import type { ToolApprovalAnswer } from "./chain-of-turn";
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageResponse,
} from "./message";
import { AssistantAvatar } from "./message-avatar";
import type { BotIdentity } from "./message-avatar";
import { formatDuration, getPartDurationMs, getPartStatus } from "./tool-step";

type AssistantMessageProps = {
  turn: AgentAssistantTurn<AgentToolSet>;
  /** Lightweight turn index supplied by the transcript page or live delta tracker. */
  summary?: TurnSummary;
  /** Live child session statuses keyed by child session id. */
  subagentStatuses?: Readonly<Record<string, SessionStatus>>;
  /** On-demand paginated steps for this turn, when hydrated from the transcript API. */
  turnStepState?: TurnStepsState;
  /** Requests an older or initial page of steps when expanding this turn's chain. */
  onLoadTurnSteps?: (turnId: string) => void;
  /** The Bot that owns the session; its face stands beside every answer. */
  bot?: BotIdentity | null;
  onFork?: (turnId: string) => void;
  /** Opens the session's Trace View focused on this turn. */
  onOpenTrace?: (turnId: string) => void;
  /** Opens a presented Output (`Deliverable`) in the session workbench panel. */
  onOpenDeliverable?: (target: {
    readonly deliverableId: string;
    readonly revisionNumber?: number;
  }) => void;
  /**
   * Answers a call the turn was held on. The turn is not re-run here: the caller
   * resumes it with the answer, and the resumed stream is what moves the step
   * on. Only the approval id is named — the step and the call it belongs to are
   * the caller's to look up in the transcript.
   */
  onRespondToolApproval?: (
    approvalId: string,
    approved: boolean,
    answer?: ToolApprovalAnswer
  ) => void;
  /**
   * Where a held questionnaire draws its form. `"inline"` — the default for a
   * transcript rendered on its own — keeps it beside the call that asked;
   * `"composer"` leaves it to the page, which draws it in the Composer's place
   * and passes this back as something other than `"inline"`.
   */
  questionnairePlacement?: QuestionnairePlacement;
  /** Session owning the message, used by Artifact Strip new-tab actions. */
  sessionId?: string;
};

/**
 * The turn's elapsed time, kept in its own component so the once-a-second tick
 * re-renders this span and nothing else. Holding the clock in `AssistantMessage`
 * would re-render every step row on every tick.
 */
const TurnElapsed = ({ turn }: { turn: AgentAssistantTurn<AgentToolSet> }) => {
  const running = turn.status === "streaming";
  const elapsedMs = useElapsedMs({
    startedAt: turn.createdAt,
    endedAt: turn.completedAt,
    running,
  });

  // The tick lands wherever it lands within the second, so floor it: a timer
  // reading `3.4s` and then `4.4s` looks broken next to one that counts
  // seconds.
  return (
    <span className="tabular-nums">
      {formatDuration(
        running ? Math.floor(elapsedMs / 1000) * 1000 : elapsedMs
      )}
    </span>
  );
};

const TURN_HEADING = {
  streaming: "Working",
  // A turn whose calls were held for approval: the model is not working, and
  // it is not finished either — the user is what it is waiting on.
  wait_review: "Awaiting review",
  aborted: "Stopped",
  error: "Failed",
} as const;

function resolveSubagentStatus(
  subagentSessionId: string,
  subagentStatuses: Readonly<Record<string, SessionStatus>> | undefined,
  part: ReturnType<typeof extractSurfacedSubagents>[number]["part"],
  turnStatus: AgentAssistantTurn<AgentToolSet>["status"]
): SessionStatus {
  const live = subagentStatuses?.[subagentSessionId];
  if (live !== undefined) {
    return live;
  }
  const outputStatus = (
    part.output as { metadata?: { status?: unknown } } | undefined
  )?.metadata?.status;
  if (outputStatus === "error") {
    return "error";
  }
  if (outputStatus === "aborted") {
    return "canceled";
  }
  if (turnStatus === "aborted") {
    return "canceled";
  }
  return "running";
}

function hasTurnChain(
  turn: AgentAssistantTurn<AgentToolSet>,
  summary: TurnSummary
): boolean {
  if (summary.hasChain) {
    return true;
  }
  // Streaming turns carry live steps in `turn.content` before `TurnSummary` catches up.
  const { answerKey } = splitAssistantSteps(turn.content);
  for (const step of turn.content) {
    if (step.type === "steering") {
      continue;
    }
    for (const [partIndex, part] of step.content.entries()) {
      if (
        answerKey !== undefined &&
        step.id === answerKey.stepId &&
        partIndex === answerKey.partIndex
      ) {
        continue;
      }
      if (isVisibleStepPart(part)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * One assistant turn rendered as an IM transcript entry.
 *
 * The Step Chain starts collapsed for both running and finished turns, omits its
 * header on plain-text replies, surfaces started subagents and pending
 * approvals below the collapsed header, and pages steps on demand when opened.
 */
export const AssistantMessage = ({
  bot,
  turn,
  summary,
  subagentStatuses,
  turnStepState,
  onLoadTurnSteps,
  onFork,
  onOpenDeliverable,
  onOpenTrace,
  onRespondToolApproval,
  questionnairePlacement = "inline",
  sessionId,
}: AssistantMessageProps) => {
  const { t } = useTranslation();
  const isTouch = useTouchPrimary();
  const [expandedPaths, setExpandedPaths] = React.useState<Set<string>>(
    () => new Set()
  );
  // The action row stays visible while its Popover is open, or moving the
  // pointer into the Popover would hide the button that opened it.
  const [usageOpen, setUsageOpen] = React.useState(false);

  const isRunning = turn.status === "streaming";
  const isExpanded = expandedPaths.has("root");
  // Compute derived views directly per render because streaming mutates steps and parts in place.
  const effectiveSummary = summary ?? summarizeSteps(turn.content);
  const { answerPart, answerKey } = splitAssistantSteps(turn.content);
  const surfacedSubagents = extractSurfacedSubagents(turn.content);
  const pendingApprovals = extractPendingApprovals(turn.content);
  const turnDeliverables = collectTurnDeliverables(turn, effectiveSummary);
  const pluginCanvas = useSessionPluginCanvas();
  const loadedSteps: TurnContentStep[] = turnStepState?.loaded
    ? turnStepState.steps
        .map((entry) => entry.step)
        .filter(
          (step): step is TurnContentStep =>
            step.type !== "user" && step.type !== "session.title"
        )
    : [];
  const turnPluginViews = extractTurnPluginViews(
    loadedSteps.length === 0 ? turn.content : [...turn.content, ...loadedSteps],
    pluginCanvas?.uiToolNames
  );
  const inlineHandles = React.useMemo(
    () =>
      answerPart
        ? extractInlineViewHandles(answerPart.text)
        : new Set<string>(),
    [answerPart]
  );
  const hasUnresolvedInlineView = [...inlineHandles].some(
    (handle) => !turnPluginViews.viewsByHandle.has(handle)
  );
  React.useEffect(() => {
    if (
      !hasUnresolvedInlineView ||
      turnStepState === undefined ||
      turnStepState.loaded ||
      turnStepState.loading ||
      turnStepState.error !== undefined ||
      onLoadTurnSteps === undefined
    ) {
      return;
    }
    onLoadTurnSteps(turn.id);
  }, [hasUnresolvedInlineView, onLoadTurnSteps, turn.id, turnStepState]);
  const bottomPluginViews = turnPluginViews.views.filter(
    (view) => !inlineHandles.has(view.viewHandle)
  );
  const chainEntries = isExpanded
    ? buildChainEntries(
        turnStepState?.loaded ? turnStepState.steps : undefined,
        turn.content,
        answerKey
      )
    : [];

  const showChain =
    hasTurnChain(turn, effectiveSummary) ||
    (isRunning && answerPart === undefined) ||
    (answerPart === undefined &&
      (turn.status === "aborted" ||
        turn.status === "error" ||
        turn.status === "interrupted")) ||
    surfacedSubagents.length > 0 ||
    pendingApprovals.length > 0;

  const headerSummary =
    isRunning && !isExpanded ? describeActiveStep(turn) : undefined;

  // Usage is a settled fact: a streaming turn has not spent its total yet.
  const showUsage = !isRunning && turn.usage !== undefined;

  // A turn can settle, open the Popover, and then resume for an answered call.
  // The row goes away with it; the open state must not come back with it.
  React.useEffect(() => {
    if (isRunning) {
      setUsageOpen(false);
    }
  }, [isRunning]);

  const handleExpandedChange = React.useCallback(
    (next: Set<string>) => {
      setExpandedPaths(next);
      if (shouldLoadStepsOnExpand(next.has("root"), turnStepState)) {
        onLoadTurnSteps?.(turn.id);
      }
    },
    [onLoadTurnSteps, turn.id, turnStepState]
  );

  const loadStepsForTurn = React.useCallback(() => {
    onLoadTurnSteps?.(turn.id);
  }, [onLoadTurnSteps, turn.id]);

  return (
    <div
      className="group flex w-full items-start gap-3 pr-8"
      data-slot="assistant-message"
      data-turn-status={turn.status}
    >
      {/* A narrow pane does not draw the face: the title bar already names the
          Bot, and a 36px column would be taken from every line of the turn. */}
      <div className="hidden shrink-0 @min-[420px]:block">
        <AssistantAvatar bot={bot} />
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col gap-3",
          !showChain && "pt-1"
        )}
      >
        {showChain && (
          <AgentActivity
            expanded={expandedPaths}
            onExpandedChange={handleExpandedChange}
          >
            <AgentActivityHeader
              duration={
                turn.status === "done" ? undefined : <TurnElapsed turn={turn} />
              }
              loading={isRunning}
              path="root"
              summary={headerSummary}
            >
              {turn.status === "done" ? (
                <>
                  Worked for <TurnElapsed turn={turn} />
                </>
              ) : turn.status === "interrupted" ? (
                t("sessions.status.interrupted")
              ) : (
                TURN_HEADING[turn.status]
              )}
            </AgentActivityHeader>
            <AgentActivityContent path="root">
              {turnStepState?.loading && turnStepState.steps.length === 0 ? (
                <div className="flex items-center gap-2 py-1.5 text-muted-foreground text-xs">
                  <Spinner className="size-3.5" />
                  <span>{t("sessions.loadingSteps")}</span>
                </div>
              ) : turnStepState?.error && turnStepState.steps.length === 0 ? (
                <div className="flex items-center gap-2 py-1.5 text-destructive text-xs">
                  <span>{t("sessions.loadStepsFailed")}</span>
                  <Button
                    className="h-6 px-2 text-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none motion-reduce:transform-none"
                    onClick={loadStepsForTurn}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    {t("sessions.retry")}
                  </Button>
                </div>
              ) : (
                <>
                  {turnStepState?.hasMore && (
                    <div className="pb-1">
                      <Button
                        className="h-6 gap-1.5 px-2 text-muted-foreground text-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none motion-reduce:transform-none"
                        disabled={turnStepState.loading}
                        onClick={loadStepsForTurn}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        {turnStepState.loading ? (
                          <Spinner className="size-3" />
                        ) : null}
                        <span>{t("sessions.loadEarlierSteps")}</span>
                      </Button>
                    </div>
                  )}
                  {chainEntries.map(({ part, step }, index) => {
                    const durationMs = getPartDurationMs(part, step);
                    const subId =
                      part.type === "tool-create-subagent"
                        ? subagentSessionIdOf(part)
                        : undefined;
                    const childStatus = subId
                      ? subagentStatuses?.[subId]
                      : undefined;

                    return (
                      <StepView
                        duration={
                          durationMs === undefined
                            ? undefined
                            : formatDuration(durationMs)
                        }
                        key={`${step.id}-${index}`}
                        onRespond={onRespondToolApproval}
                        part={part}
                        questionnairePlacement={questionnairePlacement}
                        status={getPartStatus(part, turn.status)}
                        subagentStatus={childStatus}
                      />
                    );
                  })}
                </>
              )}
            </AgentActivityContent>
          </AgentActivity>
        )}

        {!isExpanded && surfacedSubagents.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {surfacedSubagents.map((item) => (
              <SurfacedSubagentCard
                key={item.subagentSessionId}
                status={resolveSubagentStatus(
                  item.subagentSessionId,
                  subagentStatuses,
                  item.part,
                  turn.status
                )}
                delegateBot={item.delegateBot}
                subagentSessionId={item.subagentSessionId}
                subagentType={item.subagentType}
                title={item.title}
              />
            ))}
          </div>
        )}

        {!isExpanded && pendingApprovals.length > 0 && (
          <div className="flex flex-col gap-2">
            {pendingApprovals.map(({ part, step }, index) => {
              const durationMs = getPartDurationMs(part, step);
              // A guard-denied call has no approval record, so its view draws
              // nothing in the collapsed slot; the escape banner is the row.
              const guardFailure = isAgentToolPart(part)
                ? extractPluginHookGuardFailure(
                    part.extensions as
                      | Readonly<Record<string, unknown>>
                      | undefined
                  )
                : null;
              return (
                <React.Fragment key={`${step.id}-pending-${index}`}>
                  {guardFailure ? (
                    <div className="my-1.5">
                      <PluginGuardEscapeBanner failure={guardFailure} />
                    </div>
                  ) : (
                    <StepView
                      duration={
                        durationMs === undefined
                          ? undefined
                          : formatDuration(durationMs)
                      }
                      onRespond={onRespondToolApproval}
                      part={part}
                      questionnairePlacement={questionnairePlacement}
                      status={getPartStatus(part, turn.status)}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </div>
        )}

        {answerPart && (
          <PluginViewTurnProvider
            value={{
              sessionId: pluginCanvas?.sessionId ?? sessionId,
              viewsByHandle: turnPluginViews.viewsByHandle,
              rawTextByHandle: turnPluginViews.rawTextByHandle,
              inlineHandles,
              onDockView: pluginCanvas?.onDockView,
              onPrefillComposer: pluginCanvas?.onPrefillComposer,
              onModelContextUpdated: pluginCanvas?.onModelContextUpdated,
            }}
          >
            <Message from="assistant">
              <MessageContent>
                <MessageResponse
                  controls={{
                    table: {
                      copy: false,
                      download: false,
                      fullscreen: false,
                    },
                  }}
                >
                  {answerPart.text}
                </MessageResponse>
              </MessageContent>
            </Message>
          </PluginViewTurnProvider>
        )}

        {isRunning && turnPluginViews.streaming.length > 0 && (
          <div className="flex flex-col gap-1.5">
            {turnPluginViews.streaming.map((item) => (
              <StreamingPluginToolCard
                key={item.toolCallId}
                partialInput={item.partialInput}
                toolName={item.toolName}
              />
            ))}
          </div>
        )}

        {bottomPluginViews.length > 0 && (
          <FramedPluginViewStack
            onDockView={pluginCanvas?.onDockView}
            onModelContextUpdated={pluginCanvas?.onModelContextUpdated}
            onPrefillComposer={pluginCanvas?.onPrefillComposer}
            rawTextByHandle={turnPluginViews.rawTextByHandle}
            sessionId={pluginCanvas?.sessionId ?? sessionId}
            views={bottomPluginViews}
          />
        )}

        {turn.status === "interrupted" && (
          <div
            className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-warning text-xs"
            data-part="assistant-interrupted-notice"
            role="status"
          >
            <AlertTriangleIcon className="size-4 shrink-0" />
            <span>
              {t(`runGuard.interrupted.${turn.interruptReason ?? "loop"}`)}
            </span>
          </div>
        )}

        {turnDeliverables.length > 0 && (
          <DeliverableStrip
            deliverables={turnDeliverables}
            onOpenDeliverable={onOpenDeliverable}
            sessionId={sessionId}
          />
        )}

        {/* A settled turn that spent tokens keeps its action row even with no
            answer text: a tool-only or stopped turn still has a spend to report. */}
        {(answerPart !== undefined || showUsage) && (
          <MessageActions
            className={cn(
              !isTouch &&
                !usageOpen && [
                  "opacity-0 pointer-events-none transition-opacity duration-150",
                  "group-hover:opacity-100 group-hover:pointer-events-auto",
                  "group-focus-within:opacity-100 group-focus-within:pointer-events-auto",
                ]
            )}
          >
            {answerPart !== undefined && (
              <Tooltip>
                <TooltipTrigger render={<div className="flex items-center" />}>
                  <CopyButton
                    className="text-muted-foreground"
                    label="Copy"
                    message={answerPart.text}
                    size="icon-sm"
                    variant="ghost"
                  />
                </TooltipTrigger>
                <TooltipContent>
                  <p>Copy to clipboard</p>
                </TooltipContent>
              </Tooltip>
            )}
            {answerPart !== undefined && onFork && (
              <MessageAction
                className="text-muted-foreground"
                label="Fork"
                onClick={() => onFork(turn.id)}
              >
                <SplitIcon />
              </MessageAction>
            )}
            {showUsage && (
              <TurnUsagePopover
                onOpenChange={setUsageOpen}
                onViewTrace={onOpenTrace}
                open={usageOpen}
                turn={turn}
              />
            )}
          </MessageActions>
        )}
      </div>
    </div>
  );
};
