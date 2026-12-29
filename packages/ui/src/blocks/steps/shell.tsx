import type { AgentToolPart, AgentToolSet } from "@workspace/agent-client";
import { extractPluginHookGuardFailure } from "@workspace/shared/plugin";
import type { ReactNode } from "react";

import { CodeBlockCopyButton } from "../../components/code-block";
import { useDialogSurface } from "../../components/dialog";
import { cn } from "../../lib/utils";
import { PluginGuardEscapeBanner } from "../capabilities/plugins/plugin-guard-escape-banner";
import {
  AgentActivityApproval,
  AgentStep,
  AgentStepContent,
  AgentStepDescription,
  AgentStepIcon,
  AgentStepRow,
  AgentStepStatusIcon,
  AgentStepTitle,
  AgentStepTrigger,
} from "../transcript/chain-of-turn";
import type { AgentStepStatus } from "../transcript/chain-of-turn";
import type { ToolRespond } from "./types";

/**
 * One step of the chain: the row that reads it, the body behind it, and the
 * approval strip under it.
 *
 * It is the one authority for that arrangement. A view supplies what is its
 * own — the icon, the label, the summary, the body — and takes the whole row
 * back only where the arrangement differs: a `task` that selected the pane
 * beside the transcript, and a questionnaire that puts its form outside the
 * step.
 */
export type StepShellProps = {
  status: AgentStepStatus;
  duration?: string;
  /** The leading icon. It gives way to the arrow on hover. */
  icon: ReactNode;
  /** What the row says, usually a `StepLabel`. */
  label: ReactNode;
  /** A short note on what the step achieved, beside the label. */
  summary?: ReactNode;
  /** What the dialog shows. */
  body: ReactNode;
  /**
   * The call whose approval strip sits under the row. Absent for a step nothing
   * can be held on, such as a note or a compaction marker.
   */
  approvalPart?: AgentToolPart<AgentToolSet>;
  onRespond?: ToolRespond;
};

export const StepShell = ({
  status,
  duration,
  icon,
  label,
  summary,
  body,
  approvalPart,
  onRespond,
}: StepShellProps) => {
  const guardFailure =
    approvalPart?.state === "output-denied"
      ? extractPluginHookGuardFailure(
          approvalPart.extensions as
            | Readonly<Record<string, unknown>>
            | undefined
        )
      : null;

  return (
    <>
      <AgentStep>
        <AgentStepTrigger>
          <AgentStepRow duration={duration} status={status}>
            <AgentStepIcon>{icon}</AgentStepIcon>
            <AgentStepTitle>{label}</AgentStepTitle>
            {summary && <AgentStepDescription>{summary}</AgentStepDescription>}
          </AgentStepRow>
        </AgentStepTrigger>
        <AgentStepContent>{body}</AgentStepContent>
      </AgentStep>
      {/* A record nobody can answer draws no buttons. The step's own row still
          says it is held, and its input sits below the row. The dialog is for
          reading the call: a person closes it to answer. */}
      {approvalPart === undefined || onRespond === undefined ? null : (
        <AgentActivityApproval
          part={approvalPart}
          onRespondToolApproval={onRespond}
        />
      )}
      {guardFailure ? (
        <div className="my-1.5">
          <PluginGuardEscapeBanner failure={guardFailure} />
        </div>
      ) : null}
    </>
  );
};

/**
 * What the row says, in the two forms every row uses: an action, and — when
 * there is one — the detail that names this particular call.
 */
export const StepLabel = ({
  action,
  detail,
}: {
  action: string;
  detail?: string;
}) => {
  if (detail) {
    return (
      <>
        <span className="text-foreground font-medium">{action}</span>
        <span className="ml-1 truncate">{detail}</span>
      </>
    );
  }

  return <span className="text-foreground font-medium">{action}</span>;
};

export type StepFrameProps = {
  /** The step's word: `Read`, `Edit`, `Bash`. Absent for a step with none. */
  title?: ReactNode;
  /**
   * The whole sentence under the title, for a step whose words are not a
   * target. When absent, the frame builds it from `detail` and `summary`.
   */
  description?: ReactNode;
  /** The target that names this call: a path, a command, a pattern. */
  detail?: ReactNode;
  /** What the call achieved, usually the row's own summary. */
  summary?: ReactNode;
  duration?: ReactNode;
  status?: AgentStepStatus;
  /**
   * What the copy control hands over: the whole body, for a step whose body is
   * one block of text. Absent on a step whose sections carry their own copy.
   */
  copyValue?: string;
  children: ReactNode;
};

/**
 * The frame a tool's body sits in: one raised card that reads like a notice.
 *
 * The head repeats what the row already said — the action, the target, the
 * outcome — so a reader who opens a step sees which one it is without looking
 * back. The sections inside keep their own cards. A step with no action word
 * puts its sentence in the head's place.
 */
export const StepFrame = ({
  title,
  description,
  detail,
  summary,
  duration,
  status,
  copyValue,
  children,
}: StepFrameProps) => {
  const dialogSurface = useDialogSurface();
  const message =
    description ??
    (detail === undefined && summary === undefined ? null : (
      <>
        {detail === undefined ? null : (
          <span className="font-mono">{detail}</span>
        )}
        {detail !== undefined && summary !== undefined ? (
          <span className="mx-1.5">·</span>
        ) : null}
        {summary}
      </>
    ));
  const hasMeta = duration !== undefined || status !== undefined;
  const hasTail = hasMeta || copyValue !== undefined;
  const hasHead = title !== undefined || message !== null || hasTail;

  return (
    <div
      className="flex min-w-0 flex-col rounded-xl border border-border bg-card p-5 shadow-lg"
      data-part={dialogSurface ? "dialog" : undefined}
    >
      {hasHead ? (
        <>
          <div className="flex min-w-0 items-center gap-2">
            {title === undefined ? (
              message === null ? null : (
                <p className="min-w-0 truncate text-muted-foreground text-sm">
                  {message}
                </p>
              )
            ) : (
              <h2 className="min-w-0 truncate font-semibold text-foreground text-lg">
                {title}
              </h2>
            )}
            {hasTail ? (
              <div className="ms-auto flex shrink-0 items-center gap-2">
                {duration === undefined ? null : (
                  <span className="font-mono text-muted-foreground/70 text-xs tabular-nums">
                    {duration}
                  </span>
                )}
                {status === undefined ? null : (
                  <AgentStepStatusIcon status={status} />
                )}
                {copyValue === undefined ? null : (
                  <CodeBlockCopyButton value={copyValue} />
                )}
              </div>
            ) : null}
          </div>
          {title !== undefined && message !== null ? (
            <p className="mt-1.5 min-w-0 text-muted-foreground text-sm">
              {message}
            </p>
          ) : null}
        </>
      ) : null}
      <div
        className={cn(
          "flex min-w-0 flex-col gap-1.5 [&_[data-slot=code-block]]:shadow-none",
          hasHead && "mt-4"
        )}
      >
        {children}
      </div>
    </div>
  );
};
