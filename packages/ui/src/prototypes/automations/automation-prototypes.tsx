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
import { createPrototypeAutomations, nextDueFor } from "./prototype-data";
import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { PrototypeFrame } from "./prototype-frame";
import { usePrototypeCopy } from "./prototype-shared";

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
              count: automation.sessionCount,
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
}: {
  readonly layout?: LedgerLayout;
}) {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const [now] = React.useState(Date.now);
  const [automations, setAutomations] = React.useState<PrototypeAutomation[]>(
    () => createPrototypeAutomations(now)
  );
  const [runningIds, setRunningIds] = React.useState<Set<string>>(
    () => new Set()
  );
  const [deleting, setDeleting] = React.useState<PrototypeAutomation | null>(
    null
  );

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

  const runNow = (automation: PrototypeAutomation): void => {
    if (runningIds.has(automation.id)) {
      return;
    }

    setRunningIds((previous) => new Set(previous).add(automation.id));
    window.setTimeout(() => {
      setRunningIds((previous) => {
        const next = new Set(previous);

        next.delete(automation.id);

        return next;
      });
      toast({
        description: t("automations.runStarted"),
        type: "success",
      });
    }, 650);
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

  const model: PrototypeModel = {
    automations,
    now,
    // The reference story keeps the entry buttons; the editor is a page.
    onCreate: () => undefined,
    onDelete: setDeleting,
    onEdit: () => undefined,
    onRunNow: runNow,
    onToggle: toggle,
    runningIds,
  };
  return (
    <>
      <PrototypeFrame>
        <LedgerPage layout={layout} model={model} />
      </PrototypeFrame>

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
