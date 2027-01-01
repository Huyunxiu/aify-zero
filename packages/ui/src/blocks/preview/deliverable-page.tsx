import type { RouterHistory } from "@tanstack/react-router";
import { Link, useRouter } from "@tanstack/react-router";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { ArrowLeftIcon, LayersIcon, RotateCcwIcon } from "@workspace/ui/icons";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { Hint } from "../session-panel/hint";
import {
  useDeliverableDetail,
  useRestoreDeliverable,
} from "./deliverable-detail-hooks";
import { DeliverableKindIcon } from "./deliverable-kind-icon";
import {
  DeliverableExportControls,
  DeliverableRevisionControls,
} from "./deliverable-toolbar";
import { DELIVERABLE_UI_FEATURES } from "./deliverable-ui-features";
import {
  deliverableFileUrl,
  primaryDeliverableFile,
  resolveDeliverableLocalPath,
} from "./deliverable-url";
import { FileViewer } from "./file-viewer";

export type DeliverablePageProps = {
  readonly sessionId: string;
  readonly deliverableId: string;
  readonly requestedRevision?: number;
  readonly initialMode?: "preview" | "source";
  /** Reports a revision pin or unpin so the route can keep the URL in sync. */
  readonly onPinnedRevisionChange?: (revisionNumber: number | null) => void;
  /** Reports a preview/source mode change so the route can keep the URL in sync. */
  readonly onModeChange?: (mode: "preview" | "source") => void;
};

/** Full-viewport standalone Output Page outside the sidebar shell. */
export function DeliverablePage({
  sessionId,
  deliverableId,
  requestedRevision,
  initialMode = "preview",
  onPinnedRevisionChange,
  onModeChange,
}: DeliverablePageProps) {
  const { t } = useTranslation();
  const [pinnedRevisionNumber, setPinnedRevisionNumber] = React.useState<
    number | null
  >(requestedRevision ?? null);

  React.useEffect(() => {
    setPinnedRevisionNumber(requestedRevision ?? null);
  }, [requestedRevision]);

  const {
    activeRevision,
    detail,
    detailQuery,
    latestRevision,
    localEntryPath,
    mode,
    openExternal,
    reload,
    reloadKey,
    requestedRevisionMissing,
    revisions,
    setMode,
  } = useDeliverableDetail({
    deliverableId,
    expectedSessionId: sessionId,
    initialMode,
    onModeChange,
    pinnedRevisionNumber: pinnedRevisionNumber ?? undefined,
    refetchOnWindowFocus: true,
  });
  const restoreMutation = useRestoreDeliverable();
  const router = useRouter({ warn: false }) as
    | { readonly history?: RouterHistory }
    | undefined;
  const routerHistory = router?.history;
  const isDesktop = hasDesktopBridge();
  const canGoBack = isDesktop && Boolean(routerHistory?.canGoBack());
  const primaryFile = activeRevision
    ? primaryDeliverableFile(activeRevision.files, activeRevision.entryPath)
    : undefined;

  return (
    <div
      className="flex h-svh flex-col bg-background"
      data-part="deliverable-page"
    >
      <header
        className={cn(
          "flex h-11 shrink-0 items-center justify-between gap-2 border-b pr-3 [-webkit-app-region:drag]",
          isDesktop ? "pl-20" : "pl-3"
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto [-webkit-app-region:no-drag]">
          {canGoBack && routerHistory ? (
            <Button
              onClick={() => routerHistory.back()}
              size="xs"
              type="button"
              variant="ghost"
            >
              <ArrowLeftIcon className="size-3.5" />
              <span>{t("outputs.back")}</span>
            </Button>
          ) : (
            <Link
              className={buttonVariants({ size: "xs", variant: "ghost" })}
              params={{ sessionId }}
              to="/sessions/$sessionId"
            >
              <ArrowLeftIcon className="size-3.5" />
              <span>{t("outputs.backToSession")}</span>
            </Link>
          )}

          {detail && activeRevision && !requestedRevisionMissing ? (
            <>
              <div className="flex min-w-0 items-center gap-1.5 border-l pl-2">
                <DeliverableKindIcon
                  className="size-3.5 shrink-0 text-muted-foreground"
                  kind={detail.kind}
                />
                <span className="max-w-64 truncate font-medium text-foreground text-xs">
                  {detail.title}
                </span>
              </div>
              <div className="flex items-center gap-1.5 border-l pl-2">
                <DeliverableRevisionControls
                  activeRevision={activeRevision}
                  mode={mode}
                  onModeChange={setMode}
                  onReload={reload}
                  onSelectRevision={(rev) => {
                    const nextPinned =
                      rev.id === latestRevision?.id ? null : rev.revisionNumber;
                    setPinnedRevisionNumber(nextPinned);
                    onPinnedRevisionChange?.(nextPinned);
                  }}
                  revisions={revisions}
                />
              </div>
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {detail && activeRevision && !requestedRevisionMissing ? (
            <>
              {DELIVERABLE_UI_FEATURES.restoreToWorkspace &&
              activeRevision.sourcePath !== null ? (
                <Button
                  aria-label={t("outputs.restore")}
                  disabled={restoreMutation.isPending}
                  onClick={() =>
                    restoreMutation.mutate({
                      deliverableId: detail.id,
                      revisionId: activeRevision.id,
                    })
                  }
                  size="xs"
                  title={t("outputs.restore")}
                  type="button"
                  variant="ghost"
                >
                  <RotateCcwIcon className="size-3.5" />
                  <span>{t("outputs.restore")}</span>
                </Button>
              ) : null}
              <DeliverableExportControls
                deliverableId={detail.id}
                revision={activeRevision}
                sessionId={detail.sessionId}
                showLabels
                title={detail.title}
              />
            </>
          ) : null}
        </div>
      </header>

      <main className="min-h-0 flex-1">
        {detailQuery.isPending ? (
          <Hint>{t("outputs.loading")}</Hint>
        ) : detail && activeRevision && !requestedRevisionMissing ? (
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
            resolveExternalPath={
              primaryFile
                ? () =>
                    resolveDeliverableLocalPath({
                      deliverableId: detail.id,
                      revisionId: activeRevision.id,
                    })
                : undefined
            }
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
        ) : (
          <div
            className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
            data-part="deliverable-missing"
          >
            <LayersIcon className="size-8 text-muted-foreground" />
            <p className="font-medium text-foreground text-sm">
              {t("outputs.missing")}
            </p>
            <p className="max-w-xs text-muted-foreground text-xs">
              {t("outputs.missingHint")}
            </p>
            <Link
              className={buttonVariants({ size: "sm", variant: "outline" })}
              params={{ sessionId }}
              to="/sessions/$sessionId"
            >
              <ArrowLeftIcon className="size-3.5" />
              {t("outputs.backToSession")}
            </Link>
          </div>
        )}
      </main>
    </div>
  );
}
