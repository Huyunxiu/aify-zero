import type {
  DeliverableDetail,
  DeliverableRevision,
} from "@workspace/agent-client";
import { LayersIcon } from "@workspace/ui/icons";
import type * as React from "react";
import { useTranslation } from "react-i18next";

import { Hint } from "../session-panel/hint";
import { useDeliverableDetail } from "./deliverable-detail-hooks";
import { DeliverableRevisionControls } from "./deliverable-toolbar";
import { deliverableFileUrl, primaryDeliverableFile } from "./deliverable-url";
import { FileViewer } from "./file-viewer";

export type DeliverableDetailActionsContext = {
  readonly activeRevision: DeliverableRevision;
  readonly detail: DeliverableDetail;
  readonly mode: "preview" | "source";
};

export type DeliverableDetailTabProps = {
  readonly active: boolean;
  readonly deliverableId: string;
  readonly onPinnedRevisionUnavailable?: () => void;
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly renderActions: (
    context: DeliverableDetailActionsContext
  ) => React.ReactNode;
};

/**
 * One Deliverable detail view. Inactive tabs stay mounted so their mode and
 * scroll state survive tab switches; only the active tab follows new revisions.
 */
export function DeliverableDetailTab({
  active,
  deliverableId,
  onPinnedRevisionUnavailable,
  pinnedRevisionId,
  pinnedRevisionNumber,
  renderActions,
}: DeliverableDetailTabProps) {
  const { t } = useTranslation();
  const {
    activeRevision,
    detail,
    detailQuery,
    localEntryPath,
    mode,
    openExternal,
    reload,
    reloadKey,
    revisions,
    selectRevision,
    setMode,
  } = useDeliverableDetail({
    deliverableId,
    enabled: active,
    onPinnedRevisionUnavailable,
    pinnedRevisionId,
    pinnedRevisionNumber,
  });

  if (detailQuery.isPending && detail === undefined) {
    return <Hint>{t("outputs.loading")}</Hint>;
  }

  if (!detail || !activeRevision) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
        data-part="deliverable-missing"
      >
        <LayersIcon className="size-7 text-muted-foreground" />
        <p className="font-medium text-foreground text-sm">
          {t("outputs.missing")}
        </p>
        <p className="max-w-xs text-muted-foreground text-xs">
          {t("outputs.missingHint")}
        </p>
      </div>
    );
  }

  const primaryFile = primaryDeliverableFile(
    activeRevision.files,
    activeRevision.entryPath
  );

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-deliverable-id={detail.id}
      data-part="deliverable-detail"
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b pl-2 pr-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
          <DeliverableRevisionControls
            activeRevision={activeRevision}
            mode={mode}
            onModeChange={setMode}
            onReload={reload}
            onSelectRevision={selectRevision}
            revisions={revisions}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {renderActions({ activeRevision, detail, mode })}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <FileViewer
          buildFileUrl={(relPath, opts) =>
            deliverableFileUrl(
              detail.sessionId,
              activeRevision.id,
              relPath,
              opts
            )
          }
          description={activeRevision.description}
          entryPath={activeRevision.entryPath}
          fileCount={activeRevision.fileCount}
          files={activeRevision.files}
          kind={detail.kind}
          localEntryPath={localEntryPath}
          mode={mode}
          onOpenExternal={openExternal}
          reloadKey={reloadKey}
          staticHtmlSource={
            primaryFile
              ? {
                  source: "deliverable",
                  sessionId: detail.sessionId,
                  revisionId: activeRevision.id,
                  entryPath: primaryFile.relativePath,
                }
              : undefined
          }
          title={detail.title}
          totalBytes={activeRevision.totalBytes}
        />
      </div>
    </div>
  );
}
