import type { ArtifactDetail, ArtifactRevision } from "@workspace/agent-client";
import { LayersIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import type * as React from "react";
import { useTranslation } from "react-i18next";

import { Hint } from "../session-panel/hint";
import { useArtifactDetail } from "./artifact-detail-hooks";
import { ArtifactPreview } from "./artifact-preview";
import { ArtifactRevisionControls } from "./artifact-toolbar";
import { artifactFileUrl } from "./artifact-url";

export type ArtifactDetailActionsContext = {
  readonly activeRevision: ArtifactRevision;
  readonly detail: ArtifactDetail;
  readonly mode: "preview" | "source";
};

export type ArtifactDetailTabProps = {
  readonly active: boolean;
  readonly artifactId: string;
  readonly onPinnedRevisionUnavailable?: () => void;
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly renderActions: (
    context: ArtifactDetailActionsContext
  ) => React.ReactNode;
};

/**
 * One artifact detail view. Inactive tabs stay mounted so their URL, mode, and
 * scroll state survive tab switches; only the active tab follows new revisions.
 */
export function ArtifactDetailTab({
  active,
  artifactId,
  onPinnedRevisionUnavailable,
  pinnedRevisionId,
  pinnedRevisionNumber,
  renderActions,
}: ArtifactDetailTabProps) {
  const { t } = useTranslation();
  const {
    activeRevision,
    detail,
    detailQuery,
    htmlLocation,
    localEntryPath,
    mode,
    openExternal,
    reload,
    reloadKey,
    revisions,
    selectRevision,
    setMode,
  } = useArtifactDetail({
    artifactId,
    enabled: active,
    onPinnedRevisionUnavailable,
    pinnedRevisionId,
    pinnedRevisionNumber,
  });

  if (detailQuery.isPending && detail === undefined) {
    return <Hint>{t("artifacts.loading")}</Hint>;
  }

  if (!detail || !activeRevision) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"
        data-part="artifact-missing"
      >
        <LayersIcon className="size-7 text-muted-foreground" />
        <p className="font-medium text-foreground text-sm">
          {t("artifacts.missing")}
        </p>
        <p className="max-w-xs text-muted-foreground text-xs">
          {t("artifacts.missingHint")}
        </p>
      </div>
    );
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-part="artifact-detail"
      data-artifact-id={detail.id}
    >
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b pl-2 pr-3">
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5",
            // The HTML address bar shrinks to fit; clipping here would cut its focus line.
            detail.kind === "html" ? "overflow-visible" : "overflow-x-auto"
          )}
        >
          <ArtifactRevisionControls
            activeRevision={activeRevision}
            htmlUrl={htmlLocation.displayUrl}
            kind={detail.kind}
            mode={mode}
            onModeChange={setMode}
            onNavigateHtml={htmlLocation.navigate}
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
        <ArtifactPreview
          buildFileUrl={(relPath, opts) =>
            artifactFileUrl(detail.sessionId, activeRevision.id, relPath, opts)
          }
          description={activeRevision.description}
          entryPath={activeRevision.entryPath}
          fileCount={activeRevision.fileCount}
          files={activeRevision.files}
          htmlPreviewUrl={detail.kind === "html" ? htmlLocation.url : undefined}
          kind={detail.kind}
          localEntryPath={localEntryPath}
          mode={mode}
          onOpenExternal={openExternal}
          reloadKey={reloadKey}
          title={detail.title}
          totalBytes={activeRevision.totalBytes}
        />
      </div>
    </div>
  );
}
