import { toast } from "@workspace/ui/components/toast";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { nextDueFor } from "../prototype-data";
import { useDetailCopy } from "./copy";
import {
  answerApproval,
  createManualRun,
  createPrototypeAutomations,
  finishManualRun,
} from "./data";
import type { AutomationDetail, AutomationDraft, Run } from "./data";

export type AutomationModel = {
  readonly automations: AutomationDetail[];
  readonly now: number;
  /** Names the editor offers for a Bot that has no default Model of its own. */
  readonly respondToApproval: (
    automationId: string,
    runId: string,
    approved: boolean,
    reason?: string
  ) => void;
  readonly runNow: (automationId: string) => string;
  readonly saveAutomation: (
    draft: AutomationDraft,
    automationId?: string
  ) => string;
  readonly sendMessage: (
    automationId: string,
    runId: string,
    text: string
  ) => void;
  readonly toggleAutomation: (automationId: string, enabled: boolean) => void;
};

const deriveName = (prompt: string, fallback: string): string => {
  const line = prompt.trim().split("\n")[0]?.trim() ?? "";

  if (line.length === 0) {
    return fallback;
  }

  return line.length > 48 ? `${line.slice(0, 47)}…` : line;
};

const updateRun = (
  automation: AutomationDetail,
  runId: string,
  update: (run: Run) => Run
): AutomationDetail => ({
  ...automation,
  runs: automation.runs.map((run) => (run.id === runId ? update(run) : run)),
});

/** One local model for a prototype variant: it owns the runs and the toasts. */
export const useAutomationModel = (): AutomationModel => {
  const { t } = useTranslation();
  const copy = useDetailCopy();
  const [now] = React.useState(Date.now);
  const [automations, setAutomations] = React.useState<AutomationDetail[]>(() =>
    createPrototypeAutomations(now)
  );
  const timers = React.useRef<Set<number>>(new Set());

  React.useEffect(() => {
    const pending = timers.current;

    return () => {
      for (const timer of pending) {
        window.clearTimeout(timer);
      }
      pending.clear();
    };
  }, []);

  const runNow = React.useCallback(
    (automationId: string): string => {
      const automation = automations.find((item) => item.id === automationId);

      if (automation === undefined) {
        return "";
      }

      const runId = `manual-${Date.now()}`;
      const run = createManualRun(
        automation,
        runId,
        now,
        copy.manualRun,
        copy.running
      );

      setAutomations((previous) =>
        previous.map((item) =>
          item.id === automationId
            ? { ...item, runs: [run, ...item.runs] }
            : item
        )
      );
      toast({ description: t("automations.runStarted"), type: "success" });

      const timer = window.setTimeout(() => {
        timers.current.delete(timer);
        setAutomations((previous) =>
          previous.map((item) =>
            item.id === automationId
              ? updateRun(item, runId, (current) =>
                  finishManualRun(
                    current,
                    copy.manualRunPassed,
                    copy.manualRunSummary
                  )
                )
              : item
          )
        );
      }, 1600);

      timers.current.add(timer);

      return runId;
    },
    [automations, copy, now, t]
  );

  const respondToApproval = React.useCallback(
    (
      automationId: string,
      runId: string,
      approved: boolean,
      reason?: string
    ): void => {
      setAutomations((previous) =>
        previous.map((item) =>
          item.id === automationId
            ? updateRun(item, runId, (run) =>
                answerApproval(run, approved, reason)
              )
            : item
        )
      );
      toast({
        description: approved ? copy.approvedToast : copy.deniedToast,
        type: approved ? "success" : "info",
      });
    },
    [copy, setAutomations]
  );

  const sendMessage = React.useCallback(
    (automationId: string, runId: string, text: string): void => {
      const trimmed = text.trim();

      if (trimmed.length === 0) {
        return;
      }

      setAutomations((previous) =>
        previous.map((item) =>
          item.id === automationId
            ? updateRun(item, runId, (run) => ({
                ...run,
                blocks: [
                  ...run.blocks,
                  { kind: "user", text: trimmed },
                  {
                    kind: "reply",
                    text:
                      run.status === "waiting"
                        ? copy.replyWaiting
                        : copy.replyDone,
                  },
                ],
              }))
            : item
        )
      );
    },
    [copy, setAutomations]
  );

  const toggleAutomation = React.useCallback(
    (automationId: string, enabled: boolean): void => {
      setAutomations((previous) =>
        previous.map((item) =>
          item.id === automationId
            ? {
                ...item,
                dueAt: enabled ? nextDueFor(item.recurrence, now) : item.dueAt,
                enabled,
              }
            : item
        )
      );
      toast({
        description: enabled ? copy.resumedToast : copy.pausedToast,
        type: "success",
      });
    },
    [copy, now]
  );

  const saveAutomation = React.useCallback(
    (draft: AutomationDraft, automationId?: string): string => {
      const created = automationId === undefined;

      if (!created) {
        setAutomations((previous) =>
          previous.map((item) =>
            item.id === automationId
              ? {
                  ...item,
                  approvalPolicy: draft.approvalPolicy,
                  bot: draft.bot,
                  dueAt: item.enabled
                    ? nextDueFor(draft.recurrence, now)
                    : item.dueAt,
                  model: draft.model,
                  name:
                    draft.name.trim().length > 0
                      ? draft.name.trim()
                      : deriveName(draft.prompt, copy.untitled),
                  outputMode: draft.outputMode,
                  project: draft.project,
                  prompt: draft.prompt,
                  recurrence: draft.recurrence,
                }
              : item
          )
        );
        toast({ description: copy.savedToast, type: "success" });

        return automationId;
      }

      const id = `automation-${Date.now()}`;

      setAutomations((previous) => [
        ...previous,
        {
          ...draft,
          dueAt: nextDueFor(draft.recurrence, now),
          enabled: true,
          id,
          name:
            draft.name.trim().length > 0
              ? draft.name.trim()
              : deriveName(draft.prompt, copy.untitled),
          runs: [],
        },
      ]);
      toast({ description: copy.createdToast, type: "success" });

      return id;
    },
    [copy, now]
  );

  return {
    automations,
    now,
    respondToApproval,
    runNow,
    saveAutomation,
    sendMessage,
    toggleAutomation,
  };
};
