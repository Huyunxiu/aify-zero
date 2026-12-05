/**
 * The three silent controls of the background activity surfaces.
 *
 * One hook answers for the pending state and the failure toast, so the dock,
 * the band, and the panel say the same thing when a stop does not reach the
 * server. A control is keyed by the unit it acts on, so one pending stop does
 * not disable every row.
 */
import type {
  BackgroundJobItem,
  BackgroundSubagentItem,
  BackgroundTimerItem,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { toastManager } from "../../components/toast";

export type BackgroundActivityControlPorts = {
  readonly stopSubagent: (
    subagentSessionId: string
  ) => Promise<{ stopped: boolean }>;
  readonly killJob: (jobId: string) => Promise<unknown>;
  readonly cancelTimer: (timerId: string) => Promise<unknown>;
};

export type BackgroundActivityControls = {
  /** The keys of the units with a request in flight. */
  readonly pending: ReadonlySet<string>;
  readonly stopSubagent: (item: BackgroundSubagentItem) => void;
  readonly killJob: (item: BackgroundJobItem) => void;
  readonly cancelTimer: (item: BackgroundTimerItem) => void;
};

export function useBackgroundActivityControls({
  stopSubagent,
  killJob,
  cancelTimer,
}: BackgroundActivityControlPorts): BackgroundActivityControls {
  const { t } = useTranslation();
  const [pending, setPending] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );

  const run = React.useCallback(
    async (key: string, action: () => Promise<unknown>): Promise<void> => {
      setPending((current) => new Set(current).add(key));

      try {
        await action();
      } catch (error) {
        toastManager.add({
          description: getErrorMessage(error),
          title: t("requestFailed"),
          type: "error",
        });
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
      killJob: (item: BackgroundJobItem) => {
        void run(`job:${item.id}`, () => killJob(item.id));
      },
      cancelTimer: (item: BackgroundTimerItem) => {
        void run(`timer:${item.id}`, () => cancelTimer(item.id));
      },
    }),
    [cancelTimer, killJob, pending, run, stopSubagent]
  );
}
