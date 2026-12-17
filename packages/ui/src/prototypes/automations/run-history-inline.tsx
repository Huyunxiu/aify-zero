import {
  Sheet,
  SheetContent,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { useState } from "react";

import type { PrototypeAutomation, PrototypeModel } from "./prototype-data";
import { usePrototypeCopy } from "./prototype-shared";
import { RunHistoryListPage } from "./run-history-list";
import { RunDetail } from "./run-history-shared";

type OpenRun = {
  readonly automationId: string;
  readonly runId: string;
};

export function RunHistoryInlinePage({
  automations,
  model,
  onCreate,
}: {
  readonly automations: PrototypeAutomation[];
  readonly model: PrototypeModel;
  readonly onCreate: () => void;
}) {
  const copy = usePrototypeCopy();
  const [open, setOpen] = useState<OpenRun | null>(null);
  const openAutomation =
    open === null
      ? undefined
      : automations.find((automation) => automation.id === open.automationId);
  const openRun =
    open === null || openAutomation === undefined
      ? undefined
      : openAutomation.runs.find((run) => run.id === open.runId);

  return (
    <>
      <RunHistoryListPage
        automations={automations}
        mode="inline"
        model={model}
        onCreate={onCreate}
        onOpenRun={(automation, run) => {
          setOpen({ automationId: automation.id, runId: run.id });
        }}
      />

      <Sheet
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setOpen(null);
          }
        }}
        open={open !== null}
      >
        <SheetContent
          className="gap-0 p-0"
          showCloseButton={false}
          side="right"
          style={{ maxWidth: "none", width: "min(640px, 100vw)" }}
        >
          <SheetTitle className="sr-only">{copy.runHistory}</SheetTitle>
          {openAutomation !== undefined && openRun !== undefined ? (
            <RunDetail
              automation={openAutomation}
              onApprove={model.onApproveRun}
              onClose={() => {
                setOpen(null);
              }}
              onEdit={() => {
                setOpen(null);
                model.onEdit(openAutomation);
              }}
              run={openRun}
              showAutomation
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}
