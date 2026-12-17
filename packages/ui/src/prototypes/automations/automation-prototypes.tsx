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
import { toast } from "@workspace/ui/components/toast";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { LedgerPage } from "./ledger-page";
import type { LedgerLayout } from "./ledger-page";
import { PrototypeAutomationDialog } from "./prototype-automation-dialog";
import {
  applyRuns,
  createPrototypeAutomations,
  nextDueFor,
} from "./prototype-data";
import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { PrototypeFrame } from "./prototype-frame";
import { completeManualRun, createRunningManualRun } from "./prototype-runs";
import { usePrototypeCopy } from "./prototype-shared";
import { RunHistoryFeedPage } from "./run-history-feed";
import { RunHistoryInlinePage } from "./run-history-inline";
import { RunHistoryListPage } from "./run-history-list";
import { RunHistoryWorkspacePage } from "./run-history-workspace";

export type PrototypeVariant = "ledger" | "workspace" | "inline" | "activity";

type EditorState = {
  readonly automation: PrototypeAutomation | null;
};

function DeleteAutomationDialog({
  automation,
  onCancel,
  onConfirm,
}: {
  readonly automation: PrototypeAutomation;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useTranslation();

  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
      open
    >
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("automations.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("automations.deleteBody", {
              count: automation.runCount,
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("automations.deleteCancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} variant="destructive">
            {t("automations.deleteConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function AutomationsPrototype({
  layout = "cards",
  variant = "ledger",
}: {
  readonly layout?: LedgerLayout;
  readonly variant?: PrototypeVariant;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const [now] = React.useState(Date.now);
  const [automations, setAutomations] = React.useState<PrototypeAutomation[]>(
    () => createPrototypeAutomations(now)
  );
  const [runningIds, setRunningIds] = React.useState<Set<string>>(
    () =>
      new Set(
        automations
          .filter((automation) =>
            automation.runs.some((run) => run.status === "running")
          )
          .map((automation) => automation.id)
      )
  );
  const [editor, setEditor] = React.useState<EditorState | null>(null);
  const [deleting, setDeleting] = React.useState<PrototypeAutomation | null>(
    null
  );
  const [surface, setSurface] = React.useState<"automations" | "runs">(
    "automations"
  );
  const [feedAutomationId, setFeedAutomationId] = React.useState<string | null>(
    null
  );

  const openCreate = (): void => {
    setEditor({ automation: null });
  };

  const openEdit = (automation: PrototypeAutomation): void => {
    setEditor({ automation });
  };

  const toggle = (automationId: string, enabled: boolean): void => {
    setAutomations((previous) =>
      previous.map((automation) =>
        automation.id === automationId
          ? {
              ...automation,
              enabled,
              dueAt: enabled
                ? nextDueFor(automation.recurrence, now)
                : automation.dueAt,
            }
          : automation
      )
    );
  };

  const runNow = (automationId: string): void => {
    if (runningIds.has(automationId)) {
      return;
    }

    const automation = automations.find(
      (candidate) => candidate.id === automationId
    );

    if (automation === undefined) {
      return;
    }

    const startedAt = Date.now();
    const run = createRunningManualRun(automation, startedAt);

    setAutomations((previous) =>
      previous.map((candidate) =>
        candidate.id === automationId
          ? applyRuns(candidate, [run, ...candidate.runs])
          : candidate
      )
    );
    setRunningIds((previous) => new Set(previous).add(automationId));
    toast({
      description: t("automations.runStarted"),
      type: "success",
    });

    window.setTimeout(() => {
      setAutomations((previous) =>
        previous.map((candidate) => {
          if (candidate.id !== automationId) {
            return candidate;
          }

          return applyRuns(
            candidate,
            candidate.runs.map((existing) =>
              existing.id === run.id
                ? completeManualRun(candidate, existing)
                : existing
            )
          );
        })
      );
      setRunningIds((previous) => {
        const next = new Set(previous);

        next.delete(automationId);

        return next;
      });
    }, 900);
  };

  const approveRun = (runId: string): void => {
    setAutomations((previous) =>
      previous.map((automation) => {
        if (!automation.runs.some((run) => run.id === runId)) {
          return automation;
        }

        return applyRuns(
          automation,
          automation.runs.map((run) =>
            run.id === runId
              ? {
                  ...run,
                  approval: undefined,
                  durationMs: 45_000,
                  status: "done" as const,
                  steps: run.steps.map((step) =>
                    step.state === "wait_review"
                      ? {
                          label: "Approved by you",
                          state: "done" as const,
                        }
                      : step
                  ),
                  summary: copy.approvedSummary,
                }
              : run
          )
        );
      })
    );
  };

  const save = (next: PrototypeAutomation): void => {
    const isNew = editor?.automation === null;

    setAutomations((previous) =>
      previous.some((automation) => automation.id === next.id)
        ? previous.map((automation) =>
            automation.id === next.id ? next : automation
          )
        : [...previous, next]
    );
    toast({
      description: isNew ? copy.created : copy.saved,
      type: "success",
    });
  };

  const confirmDelete = (): void => {
    if (deleting === null) {
      return;
    }

    const target = deleting;

    setDeleting(null);
    setAutomations((previous) =>
      previous.filter((automation) => automation.id !== target.id)
    );
    toast({
      description: copy.deleted,
      type: "success",
    });
  };

  const waitCount = automations.reduce(
    (total, automation) => total + automation.waitReview,
    0
  );

  const model: PrototypeModel = {
    automations,
    now,
    onApproveRun: approveRun,
    onCreate: openCreate,
    onDelete: setDeleting,
    onEdit: openEdit,
    onRunNow: (automation) => {
      runNow(automation.id);
    },
    onToggle: toggle,
    runningIds,
  };

  const ledgerPage = (
    <PrototypeFrame runBadge={waitCount}>
      <LedgerPage layout={layout} model={model} />
    </PrototypeFrame>
  );

  const workspacePage = (
    <PrototypeFrame runBadge={waitCount}>
      <RunHistoryWorkspacePage
        automations={automations}
        model={model}
        onCreate={openCreate}
      />
    </PrototypeFrame>
  );

  const inlinePage = (
    <PrototypeFrame runBadge={waitCount}>
      <RunHistoryInlinePage
        automations={automations}
        model={model}
        onCreate={openCreate}
      />
    </PrototypeFrame>
  );

  const activityPage = (
    <PrototypeFrame
      activeNav={surface}
      onNavigate={(target) => {
        setFeedAutomationId(null);
        setSurface(target);
      }}
      runBadge={waitCount}
      showRuns
    >
      {surface === "automations" ? (
        <RunHistoryListPage
          automations={automations}
          mode="feed"
          model={model}
          onCreate={openCreate}
          onOpenHistory={(automation) => {
            setFeedAutomationId(automation.id);
            setSurface("runs");
          }}
          onOpenRuns={() => {
            setFeedAutomationId(null);
            setSurface("runs");
          }}
        />
      ) : (
        <RunHistoryFeedPage
          automations={automations}
          filterAutomationId={feedAutomationId}
          model={model}
          onFilterAutomationChange={setFeedAutomationId}
          onNavigateAutomations={() => {
            setFeedAutomationId(null);
            setSurface("automations");
          }}
        />
      )}
    </PrototypeFrame>
  );

  return (
    <>
      {variant === "workspace"
        ? workspacePage
        : variant === "inline"
          ? inlinePage
          : variant === "activity"
            ? activityPage
            : ledgerPage}

      {editor === null ? null : (
        <PrototypeAutomationDialog
          automation={editor.automation}
          onClose={() => {
            setEditor(null);
          }}
          onSave={save}
        />
      )}

      {deleting === null ? null : (
        <DeleteAutomationDialog
          automation={deleting}
          onCancel={() => {
            setDeleting(null);
          }}
          onConfirm={confirmDelete}
        />
      )}
    </>
  );
}
