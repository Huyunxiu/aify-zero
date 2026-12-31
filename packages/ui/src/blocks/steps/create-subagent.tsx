import type {
  SessionStatus as ChildSessionStatus,
  SubagentDelegateBot,
} from "@workspace/agent-client";
import { ArrowUpRightIcon } from "@workspace/ui/icons";
import type { ReactNode } from "react";

import { subagentSessionIdOf } from "../../lib/session/subagent-call";
import { cn } from "../../lib/utils";
import { BotAvatar } from "../bots/bot-avatar";
import { SessionStatus } from "../session/session-status";
import { useSubagentOpener } from "../session/subagent-open";
import {
  AgentStepButton,
  AgentStepDescription,
  AgentStepIcon,
  AgentStepRow,
  AgentStepTitle,
} from "../transcript/chain-of-turn";
import type { AgentStepStatus } from "../transcript/chain-of-turn";
import { ToolPanels } from "../transcript/tool-panels";
import { MarkdownBody } from "./markdown-body";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { StepIcon } from "./step-icon";
import { summarizeTool } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

const ACTION = "Subagent";

const activeLabel = (part: StepPartOf<"tool-create-subagent">): string => {
  const description = part.input?.description;
  return description ? `${ACTION} ${description}` : ACTION;
};

const SUBAGENT_STEP_STATUS: Record<ChildSessionStatus, AgentStepStatus> = {
  idle: "complete",
  running: "running",
  wait_review: "running",
  interrupted: "aborted",
  done: "complete",
  canceled: "aborted",
  "timed-out": "aborted",
  error: "failed",
};

// Which subagent ran. A subagent that ended badly comes back as
// `code: "error"`, and the shared wrapper has already left the row to say that
// on its own.
export const createSubagentSummary = (
  part: StepPartOf<"tool-create-subagent">
): ReactNode | undefined =>
  part.state === "input-available"
    ? part.input?.subagent_type
    : summarizeTool(part, () => part.input?.subagent_type);

export type SurfacedSubagentCardProps = {
  readonly subagentSessionId: string;
  readonly title: string;
  readonly subagentType?: string;
  /** The custom Bot that ran it; it stands in for the built-in type when present. */
  readonly delegateBot?: SubagentDelegateBot;
  readonly status: ChildSessionStatus;
};

/**
 * Compact clickable card surfaced beneath a collapsed Step Chain header so
 * started subagents remain discoverable without expanding the chain.
 */
export const SurfacedSubagentCard = ({
  delegateBot,
  subagentSessionId,
  title,
  subagentType,
  status,
}: SurfacedSubagentCardProps) => {
  const { select, selectedSubagentSessionId } = useSubagentOpener();
  const selected = selectedSubagentSessionId === subagentSessionId;

  return (
    <button
      aria-current={selected ? "true" : undefined}
      className={cn(
        "group/subagent-card flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm outline-none",
        "transition-[transform,background-color,border-color,color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
        "active:scale-[0.98] motion-reduce:transition-none motion-reduce:transform-none",
        selected
          ? "border-border bg-muted text-foreground"
          : "border-border/80 bg-card/60 text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted/60"
      )}
      data-slot="surfaced-subagent"
      onClick={() => {
        select(subagentSessionId);
      }}
      type="button"
    >
      <span className="sr-only">Subagent </span>
      <div className="flex min-w-0 items-center gap-2.5">
        <SessionStatus status={status} />
        {delegateBot ? (
          <BotAvatar
            avatarPath={delegateBot.avatarPath}
            botId={delegateBot.id}
            name={delegateBot.name}
            size="xs"
          />
        ) : null}
        <span className="min-w-0 truncate font-medium">{title}</span>
        {delegateBot ? (
          <span className="shrink-0 text-muted-foreground/70 text-xs">
            {delegateBot.name}
          </span>
        ) : subagentType ? (
          <span className="shrink-0 text-muted-foreground/70 text-xs">
            {subagentType}
          </span>
        ) : null}
      </div>
      <ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] [@media(hover:hover)_and_(pointer:fine)]:group-hover/subagent-card:translate-x-0.5 [@media(hover:hover)_and_(pointer:fine)]:group-hover/subagent-card:-translate-y-0.5 motion-reduce:transition-none motion-reduce:transform-none" />
    </button>
  );
};

/**
 * A subagent the model started.
 *
 * A call that started one is read in the pane beside this session, not in a
 * dialog over it: the transcript is the thing to see, and it is far too long to
 * sit in a dialog. A call that never got that far has only its own answer to
 * show, and the dialog is where that answer is readable.
 */
export const CreateSubagentStep = defineStepView<"tool-create-subagent">(
  ({ part, status, duration, onRespond, subagentStatus }) => {
    const { select, selectedSubagentSessionId } = useSubagentOpener();

    const result = part.output?.output ?? "";
    const subagentSessionId = subagentSessionIdOf(part);
    // A call that failed before it made a subagent answers with the reason and
    // nothing else; one that failed outright has no answer at all, and an empty
    // panel under INPUT is worse than none.
    const showResult = result.length > 0;
    const summary = createSubagentSummary(part);
    const resolvedStatus =
      subagentSessionId && subagentStatus !== undefined
        ? SUBAGENT_STEP_STATUS[subagentStatus]
        : status;
    const label = (
      <StepLabel action={ACTION} detail={part.input?.description} />
    );

    if (subagentSessionId) {
      return (
        <AgentStepButton
          onClick={() => {
            select(subagentSessionId);
          }}
          selected={selectedSubagentSessionId === subagentSessionId}
        >
          <AgentStepRow duration={duration} status={resolvedStatus}>
            <AgentStepIcon>
              <StepIcon name="subagent" />
            </AgentStepIcon>
            <AgentStepTitle>{label}</AgentStepTitle>
            {summary && <AgentStepDescription>{summary}</AgentStepDescription>}
          </AgentStepRow>
        </AgentStepButton>
      );
    }

    return (
      <StepShell
        approvalPart={part}
        body={
          <StepFrame
            detail={part.input?.description}
            duration={duration}
            status={resolvedStatus}
            summary={summary}
            title={ACTION}
          >
            <ToolPanels
              hideOutput={!showResult}
              part={part}
              renderOutput={(text) => <MarkdownBody text={text} />}
            />
          </StepFrame>
        }
        duration={duration}
        icon={<StepIcon name="subagent" />}
        label={label}
        onRespond={onRespond}
        status={status}
        summary={summary}
      />
    );
  },
  { activeLabel }
);
