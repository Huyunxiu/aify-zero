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

import { PrototypeAutomationDialog } from "../prototype-automation-dialog";
import { nextDueFor } from "../prototype-data";
import type { PrototypeAutomation } from "../prototype-data";
import { PrototypeFrame } from "../prototype-frame";
import { usePrototypeCopy } from "../prototype-shared";
import { CommandVariant } from "./command-variant";
import { FacetsVariant } from "./facets-variant";
import { createSortFilterAutomations } from "./sort-filter-data";
import type { SortFilterAutomation, SortFilterModel } from "./sort-filter-data";
import { PrototypePicker, usePrototypeVariant } from "./sort-filter-picker";
import { ToolbarVariant } from "./toolbar-variant";

const VARIANT_LABELS = ["Toolbar", "Palette", "Facets"] as const;

type EditorState = {
  readonly automation: SortFilterAutomation | null;
};

function DeleteAutomationDialog({
  automation,
  onCancel,
  onConfirm,
}: {
  readonly automation: SortFilterAutomation;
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

export function SortFilterPrototype() {
  const { t } = useTranslation();
  const copy = usePrototypeCopy();
  const [now] = React.useState(() => Date.now());
  const [automations, setAutomations] = React.useState<SortFilterAutomation[]>(
    () => createSortFilterAutomations(now)
  );
  const [runningIds, setRunningIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [editor, setEditor] = React.useState<EditorState | null>(null);
  const [deleting, setDeleting] = React.useState<SortFilterAutomation | null>(
    null
  );
  const { active, setActive } = usePrototypeVariant(VARIANT_LABELS.length);

  const openCreate = (): void => {
    setEditor({ automation: null });
  };

  const openEdit = (automation: SortFilterAutomation): void => {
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

  const runNow = (automation: SortFilterAutomation): void => {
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
    const previous = automations.find(
      (automation) => automation.id === next.id
    );
    const saved: SortFilterAutomation = {
      ...next,
      endsAt: previous?.endsAt ?? null,
    };

    setAutomations((current) =>
      current.some((automation) => automation.id === next.id)
        ? current.map((automation) =>
            automation.id === next.id ? saved : automation
          )
        : [...current, saved]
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

  const model: SortFilterModel = {
    automations,
    now,
    runningIds,
    onCreate: openCreate,
    onDelete: setDeleting,
    onEdit: openEdit,
    onRunNow: runNow,
    onToggle: toggle,
  };
  const variant =
    active === 0 ? (
      <ToolbarVariant model={model} now={now} />
    ) : active === 1 ? (
      <CommandVariant model={model} now={now} />
    ) : (
      <FacetsVariant model={model} now={now} />
    );

  return (
    <>
      <PrototypeFrame>{variant}</PrototypeFrame>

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

      <PrototypePicker
        active={active}
        labels={VARIANT_LABELS}
        onSelect={setActive}
      />
    </>
  );
}
