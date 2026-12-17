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

import { AgendaPage } from "./agenda-page";
import { DossierPage } from "./dossier-page";
import { LedgerPage } from "./ledger-page";
import { createPrototypeAutomations, nextDueFor } from "./prototype-data";
import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { AutomationFormDialog } from "./prototype-form-dialog";
import { PrototypeFrame } from "./prototype-frame";
import { PrototypePicker } from "./prototype-picker";
import { usePrototypeCopy } from "./prototype-shared";

const VARIANTS = [
  { Page: AgendaPage, name: "Agenda" },
  { Page: LedgerPage, name: "Ledger" },
  { Page: DossierPage, name: "Dossier" },
] as const;

type EditorState = {
  readonly automation: PrototypeAutomation | null;
};

const readVariant = (): number => {
  const value = Number.parseInt(
    new URLSearchParams(window.location.search).get("v") ?? "",
    10
  );

  return Number.isInteger(value) && value >= 1 && value <= VARIANTS.length
    ? value - 1
    : 0;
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

export function AutomationsPrototype() {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const [now] = React.useState(Date.now);
  const [automations, setAutomations] = React.useState<PrototypeAutomation[]>(
    () => createPrototypeAutomations(now)
  );
  const [runningIds, setRunningIds] = React.useState<Set<string>>(
    () => new Set()
  );
  const [active, setActive] = React.useState(readVariant);
  const [nonce, setNonce] = React.useState(0);
  const [editor, setEditor] = React.useState<EditorState | null>(null);
  const [deleting, setDeleting] = React.useState<PrototypeAutomation | null>(
    null
  );

  React.useEffect(() => {
    const url = new URL(window.location.href);
    const value = String(active + 1);

    if (url.searchParams.get("v") !== value) {
      url.searchParams.set("v", value);
      window.history.replaceState(null, "", url);
    }
  }, [active]);

  const selectVariant = React.useCallback((index: number): void => {
    setActive(index);
    setNonce((value) => value + 1);
  }, []);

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

  const save = (next: PrototypeAutomation): void => {
    const isNew = editor?.automation === null;

    setAutomations((previous) =>
      previous.some((automation) => automation.id === next.id)
        ? previous.map((automation) =>
            automation.id === next.id ? next : automation
          )
        : [...previous, next]
    );
    setEditor(null);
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

  const model: PrototypeModel = {
    automations,
    now,
    onCreate: openCreate,
    onDelete: setDeleting,
    onEdit: openEdit,
    onRunNow: runNow,
    onToggle: toggle,
    runningIds,
  };
  const variant = VARIANTS[active] ?? VARIANTS[0];
  const { Page } = variant;

  return (
    <>
      <PrototypeFrame>
        <Page key={`${active}-${nonce}`} model={model} />
      </PrototypeFrame>

      <PrototypePicker
        active={active}
        names={VARIANTS.map((item) => item.name)}
        onSelect={selectVariant}
      />

      {editor === null ? null : (
        <AutomationFormDialog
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
