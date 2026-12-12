/**
 * The subagent view of the panel.
 *
 * It draws the record of the session that one `task` call made: no Composer, no
 * fork action, and no panel of its own. A subagent runs in its parent's
 * sandbox, so a second files, changes, or terminal panel would draw the same
 * workspace twice. It reads its own stream, so it keeps growing while the parent
 * session is still at work.
 *
 * A held Tool call is answered here as well as in the parent session's approval
 * bar: the two surfaces read one background activity value, so an answer given
 * in one place locks the other at once.
 */
import type { BotSummary, SubagentDelegateBot } from "@workspace/agent-client";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { toastManager } from "../../components/toast";
import { useAgentSession } from "../../hooks/use-agent-session";
import { orpcReadOnlySessionTransport } from "../../lib/session-orpc-transport";
import { useOptionalBackgroundActivity } from "../background-activity/context";
import type { ToolApprovalAnswer } from "../chain-of-turn";
import { Transcript } from "../transcript/transcript";
import type { TranscriptEmpty } from "../transcript/transcript";

/** What a subagent that has written nothing yet says. It is not an invitation. */
const EMPTY_SUBAGENT: TranscriptEmpty = {
  description: "This subagent has not written anything yet.",
  title: "Nothing yet",
};

export type SubagentViewProps = {
  /** The session id of the subagent. */
  readonly sessionId: string;
  /** The Bot that owns it; a subagent row follows its parent. */
  readonly bot?: BotSummary | null;
  /** The custom Bot that ran it; its face and name stand in for the owner's. */
  readonly delegateBot?: SubagentDelegateBot;
};

/**
 * The record of one subagent.
 *
 * @param props.sessionId - Which session to read; the caller remounts it when
 * the id changes.
 */
export function SubagentView({
  bot,
  delegateBot,
  sessionId,
}: SubagentViewProps) {
  const { t } = useTranslation();
  const activity = useOptionalBackgroundActivity();
  const {
    applyToolApprovalAnswer,
    error: sessionError,
    hasMoreTurns,
    hydrated,
    loadOlderTurns,
    loadTurnSteps,
    loadingOlderTurns,
    reloadTranscript,
    subagentStatuses,
    turnSteps,
    turnSummaries,
    turns,
  } = useAgentSession({
    id: sessionId,
    transport: orpcReadOnlySessionTransport,
  });

  const handleLoadOlderTurns = React.useCallback(() => {
    void loadOlderTurns().catch((error: unknown) => {
      toastManager.add({
        description: error instanceof Error ? error.message : String(error),
        title: t("requestFailed"),
        type: "error",
      });
    });
  }, [loadOlderTurns, t]);

  const controls = activity?.controls;

  // The parent session holds the list of open decisions. A decision given in the
  // parent's approval bar leaves that list, and a step that closes changes it
  // too: either way this record is read again, so both surfaces show one answer.
  const openApprovals = (
    activity?.activities?.subagents.find(
      (subagent) => subagent.sessionId === sessionId
    )?.pendingApprovals ?? []
  )
    .map((approval) => approval.approvalId)
    .join(",");
  const seenApprovals = React.useRef(openApprovals);

  React.useEffect(() => {
    if (seenApprovals.current === openApprovals) {
      return;
    }

    seenApprovals.current = openApprovals;
    void reloadTranscript();
  }, [openApprovals, reloadTranscript]);

  const handleRespondToolApproval = React.useCallback(
    (approvalId: string, approved: boolean, answer?: ToolApprovalAnswer) => {
      if (controls === undefined) {
        return;
      }

      // The answer goes through the parent session, which owns the child and
      // writes the decision to its Transcript. This view then folds the same
      // answer into its loaded turns, so a partly answered Step shows the rest
      // of its questions without waiting for a new Run stream.
      void controls
        .respondSubagentApproval({
          approvalId,
          approved,
          subagentSessionId: sessionId,
          ...(answer?.reason === undefined ? {} : { reason: answer.reason }),
          ...(answer?.allowRuleScope === undefined
            ? {}
            : { allowRuleScope: answer.allowRuleScope }),
        })
        .then((accepted) => {
          if (accepted) {
            applyToolApprovalAnswer({
              approvalId,
              approved,
              ...(answer?.reason === undefined
                ? {}
                : { reason: answer.reason }),
              ...(answer?.allowRuleScope === undefined
                ? {}
                : { allowRuleScope: answer.allowRuleScope }),
            });
          }
        });
    },
    [applyToolApprovalAnswer, controls, sessionId]
  );

  if (!hydrated) {
    return null;
  }

  return (
    <Transcript
      bot={delegateBot ?? bot}
      empty={EMPTY_SUBAGENT}
      error={sessionError}
      hasMoreTurns={hasMoreTurns}
      loadingOlderTurns={loadingOlderTurns}
      onLoadOlderTurns={handleLoadOlderTurns}
      onLoadTurnSteps={loadTurnSteps}
      onRespondToolApproval={
        controls === undefined ? undefined : handleRespondToolApproval
      }
      subagentStatuses={subagentStatuses}
      turnSteps={turnSteps}
      turnSummaries={turnSummaries}
      turns={turns}
    />
  );
}
