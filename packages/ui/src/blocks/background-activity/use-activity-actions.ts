/**
 * The controls of the background activity surfaces.
 *
 * One hook answers for the pending state and the failure toast, so the dock,
 * the approval bar, and the panel say the same thing when a request does not
 * reach the server. A control is keyed by the unit it acts on — one approval,
 * not one subagent — so one pending decision does not disable every row.
 */
import type {
  BackgroundJobItem,
  BackgroundSubagentItem,
  BackgroundTimerItem,
  SubagentApprovalOutcome,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { toastManager } from "../../components/toast";
import type { SubagentApprovalRequest } from "../../lib/session-client";

export type BackgroundActivityControlPorts = {
  readonly stopSubagent: (
    subagentSessionId: string
  ) => Promise<{ stopped: boolean }>;
  readonly respondSubagentApproval: (
    input: SubagentApprovalRequest
  ) => Promise<SubagentApprovalOutcome>;
  readonly killJob: (jobId: string) => Promise<unknown>;
  readonly cancelTimer: (timerId: string) => Promise<unknown>;
};

export type BackgroundActivityControls = {
  /** The keys of the units and decisions with a request in flight. */
  readonly pending: ReadonlySet<string>;
  readonly stopSubagent: (item: BackgroundSubagentItem) => void;
  /**
   * Answers one held Tool call of a Subagent.
   *
   * Resolves `true` when the server recorded the answer, so a surface that
   * draws the same decision can move with it at once.
   */
  readonly respondSubagentApproval: (
    input: SubagentApprovalRequest
  ) => Promise<boolean>;
  readonly killJob: (item: BackgroundJobItem) => void;
  readonly cancelTimer: (item: BackgroundTimerItem) => void;
};

export function useBackgroundActivityControls({
  stopSubagent,
  respondSubagentApproval,
  killJob,
  cancelTimer,
}: BackgroundActivityControlPorts): BackgroundActivityControls {
  const { t } = useTranslation();
  const [pending, setPending] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );

  const run = React.useCallback(
    async (key: string, action: () => Promise<unknown>): Promise<boolean> => {
      setPending((current) => new Set(current).add(key));

      try {
        await action();
        return true;
      } catch (error) {
        toastManager.add({
          description: getErrorMessage(error),
          title: t("requestFailed"),
          type: "error",
        });
        return false;
      } finally {
        setPending((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [t]
  );

  return React.useMemo(
    () => ({
      pending,
      stopSubagent: (item: BackgroundSubagentItem) => {
        void run(`subagent:${item.sessionId}`, () =>
          stopSubagent(item.sessionId)
        );
      },
      respondSubagentApproval: async ({
        subagentSessionId,
        approvalId,
        approved,
        reason,
        allowRuleScope,
      }): Promise<boolean> =>
        await run(`approval:${approvalId}`, () =>
          respondSubagentApproval({
            approvalId,
            approved,
            subagentSessionId,
            ...(reason === undefined ? {} : { reason }),
            ...(allowRuleScope === undefined ? {} : { allowRuleScope }),
          })
        ),
      killJob: (item: BackgroundJobItem) => {
        void run(`job:${item.id}`, () => killJob(item.id));
      },
      cancelTimer: (item: BackgroundTimerItem) => {
        void run(`timer:${item.id}`, () => cancelTimer(item.id));
      },
    }),
    [cancelTimer, killJob, pending, respondSubagentApproval, run, stopSubagent]
  );
}
