import { useMutation, useQuery } from "@tanstack/react-query";
import type { RouterHistory } from "@tanstack/react-router";
import { Link, useRouter } from "@tanstack/react-router";
import { getErrorMessage } from "@workspace/shared/errors";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { toast } from "@workspace/ui/components/toast";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { ArrowLeftIcon, LayersIcon, RotateCcwIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ArtifactKindIcon } from "./preview/artifact-kind-icon";
import { ArtifactPreview } from "./preview/artifact-preview";
import {
  ArtifactExportControls,
  ArtifactRevisionControls,
} from "./preview/artifact-toolbar";
import { ARTIFACT_UI_FEATURES } from "./preview/artifact-ui-features";
import {
  artifactFileUrl,
  artifactHtmlAddressUrl,
  buildArtifactExternalOpener,
  primaryArtifactFile,
  useHtmlPreviewLocation,
} from "./preview/artifact-url";
import { Hint } from "./session-panel/hint";

export type ArtifactPageProps = {
  readonly sessionId: string;
  readonly artifactId: string;
  readonly requestedRevision?: number;
  readonly initialMode?: "preview" | "source";
  /** Reports a revision pin or unpin so the route can keep the URL in sync. */
  readonly onPinnedRevisionChange?: (revisionNumber: number | null) => void;
  /** Reports a preview/source mode change so the route can keep the URL in sync. */
  readonly onModeChange?: (mode: "preview" | "source") => void;
};

/** Full-viewport standalone Artifact Page outside the sidebar shell. */
export function ArtifactPage({
  sessionId,
  artifactId,
  requestedRevision,
  initialMode = "preview",
  onPinnedRevisionChange,
  onModeChange,
}: ArtifactPageProps) {
  const { t } = useTranslation();
  const [pinnedRevisionNumber, setPinnedRevisionNumber] = React.useState<
    number | null
  >(requestedRevision ?? null);
  const [mode, setMode] = React.useState<"preview" | "source">(initialMode);
  const [reloadKey, setReloadKey] = React.useState(0);

  React.useEffect(() => {
    setPinnedRevisionNumber(requestedRevision ?? null);
  }, [requestedRevision]);

  React.useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const detailQuery = useQuery({
    queryKey: ["artifact-detail", artifactId],
    queryFn: () => client.artifact.get({ artifactId }),
    refetchOnWindowFocus: true,
  });

  const restoreMutation = useMutation({
    mutationFn: (input: { artifactId: string; revisionId: string }) =>
      client.artifact.restore(input),
    onSuccess: (res) => {
      toast.success(
        t("artifacts.restored", {
          count: res.fileCount,
          path: res.restoredPath,
        })
      );
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  const detail = detailQuery.data;
  const revisions = detail?.revisions ?? [];
  const latestRevision = revisions.at(-1);
  const sessionMismatch =
    detail !== undefined && detail.sessionId !== sessionId;
  const activeRevision = sessionMismatch
    ? undefined
    : ((pinnedRevisionNumber !== null
        ? revisions.find((rev) => rev.revisionNumber === pinnedRevisionNumber)
        : undefined) ??
      (pinnedRevisionNumber === null
        ? (latestRevision ?? detail?.currentRevision)
        : undefined));

  const requestedRevisionMissing =
    detail !== undefined &&
    pinnedRevisionNumber !== null &&
    activeRevision === undefined;

  const localEntryPath =
    activeRevision !== undefined
      ? detail?.localEntryPaths[activeRevision.id]
      : undefined;
  const primaryFile =
    detail?.kind === "html" && activeRevision !== undefined
      ? primaryArtifactFile(activeRevision.files, activeRevision.entryPath)
      : undefined;
  const defaultHtmlUrl =
    detail?.kind === "html" && activeRevision !== undefined && primaryFile
      ? artifactFileUrl(
          detail.sessionId,
          activeRevision.id,
          primaryFile.relativePath
        )
      : undefined;
  const defaultHtmlAddress =
    detail?.kind === "html" && activeRevision !== undefined && primaryFile
      ? artifactHtmlAddressUrl(
          detail.sessionId,
          activeRevision.id,
          primaryFile.relativePath
        )
      : undefined;
  const htmlLocation = useHtmlPreviewLocation(
    defaultHtmlUrl,
    defaultHtmlAddress
  );
  const router = useRouter({ warn: false }) as
    | { readonly history?: RouterHistory }
    | undefined;
  const routerHistory = router?.history;
  const isDesktop = hasDesktopBridge();
  const canGoBack = isDesktop && Boolean(routerHistory?.canGoBack());
  const openExternal =
    detail && activeRevision
      ? buildArtifactExternalOpener({
          artifactId: detail.id,
          sessionId: detail.sessionId,
          revision: activeRevision,
          kind: detail.kind,
        })
      : undefined;

  return (
    <div
      className="flex h-svh flex-col bg-background"
      data-part="artifact-page"
    >
      <header
        className={cn(
          "flex h-11 shrink-0 items-center justify-between gap-2 border-b pr-3 [-webkit-app-region:drag]",
          isDesktop ? "pl-20" : "pl-3"
        )}
      >
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]",
            detail?.kind === "html" ? "overflow-visible" : "overflow-x-auto"
          )}
        >
          {canGoBack && routerHistory ? (
            <Button
              onClick={() => routerHistory.back()}
              size="xs"
              type="button"
              variant="ghost"
            >
              <ArrowLeftIcon className="size-3.5" />
              <span>{t("artifacts.back")}</span>
            </Button>
          ) : (
            <Link
              className={buttonVariants({ size: "xs", variant: "ghost" })}
              params={{ sessionId }}
              to="/sessions/$sessionId"
            >
              <ArrowLeftIcon className="size-3.5" />
              <span>{t("artifacts.backToSession")}</span>
            </Link>
          )}

          {detail && activeRevision && !requestedRevisionMissing ? (
            <>
              <div className="flex min-w-0 items-center gap-1.5 border-l pl-2">
                <ArtifactKindIcon
                  className="size-3.5 shrink-0 text-muted-foreground"
                  kind={detail.kind}
                />
                <span className="max-w-64 truncate font-medium text-foreground text-xs">
                  {detail.title}
                </span>
              </div>
              <div
                className={cn(
                  "flex items-center gap-1.5 border-l pl-2",
                  detail.kind === "html" && "min-w-0 flex-1"
                )}
              >
                <ArtifactRevisionControls
                  activeRevision={activeRevision}
                  htmlUrl={htmlLocation.displayUrl}
                  kind={detail.kind}
                  mode={mode}
                  onModeChange={(nextMode) => {
                    setMode(nextMode);
                    onModeChange?.(nextMode);
                  }}
                  onNavigateHtml={htmlLocation.navigate}
                  onReload={() => setReloadKey((k) => k + 1)}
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
              {ARTIFACT_UI_FEATURES.restoreToWorkspace &&
              activeRevision.sourcePath !== null ? (
                <Button
                  aria-label={t("artifacts.restore")}
                  disabled={restoreMutation.isPending}
                  onClick={() =>
                    restoreMutation.mutate({
                      artifactId: detail.id,
                      revisionId: activeRevision.id,
                    })
                  }
                  size="xs"
                  title={t("artifacts.restore")}
                  type="button"
                  variant="ghost"
                >
                  <RotateCcwIcon className="size-3.5" />
                  <span>{t("artifacts.restore")}</span>
                </Button>
              ) : null}
              <ArtifactExportControls
                artifactId={detail.id}
                kind={detail.kind}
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
          <Hint>{t("artifacts.loading")}</Hint>
        ) : detail && activeRevision && !requestedRevisionMissing ? (
          <ArtifactPreview
            buildFileUrl={(relPath, opts) =>
              artifactFileUrl(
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
            htmlPreviewUrl={
              detail.kind === "html" ? htmlLocation.url : undefined
            }
            kind={detail.kind}
            localEntryPath={localEntryPath}
            mode={mode}
            onOpenExternal={openExternal}
            reloadKey={reloadKey}
            title={detail.title}
            totalBytes={activeRevision.totalBytes}
          />
        ) : (
          <div
            className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
            data-part="artifact-missing"
          >
            <LayersIcon className="size-8 text-muted-foreground" />
            <p className="font-medium text-foreground text-sm">
              {t("artifacts.missing")}
            </p>
            <p className="max-w-xs text-muted-foreground text-xs">
              {t("artifacts.missingHint")}
            </p>
            <Link
              className={buttonVariants({ size: "sm", variant: "outline" })}
              params={{ sessionId }}
              to="/sessions/$sessionId"
            >
              <ArrowLeftIcon className="size-3.5" />
              {t("artifacts.backToSession")}
            </Link>
          </div>
        )}
      </main>
    </div>
  );
}
