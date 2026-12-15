import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ArtifactSummary } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  LayersIcon,
  Maximize2Icon,
  PanelRightIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ArtifactKindIcon } from "../preview/artifact-kind-icon";
import { ArtifactPreview } from "../preview/artifact-preview";
import {
  ArtifactExportControls,
  ArtifactRevisionControls,
} from "../preview/artifact-toolbar";
import {
  artifactFileUrl,
  buildArtifactExternalOpener,
  formatArtifactBytes,
  useOpenArtifactPage,
} from "../preview/artifact-url";
import { RelativeTime } from "../relative-time";
import { Hint } from "./hint";
import { SplitLayout, useTreePanel } from "./split-layout";

export type ArtifactOpenRequest = {
  readonly artifactId: string;
  readonly revisionId?: string;
  readonly revisionNumber?: number;
  readonly nonce: number;
};

export type ArtifactsViewProps = {
  readonly active: boolean;
  readonly request?: ArtifactOpenRequest;
  readonly sessionId: string;
};

function latestVersionStamp(items: readonly ArtifactSummary[]): string {
  const [newest] = items;
  if (!newest) {
    return "";
  }
  return `${newest.id}:${newest.latestRevision}:${newest.updatedAt}`;
}

/** Session workbench tab for inspecting, switching revisions, restoring, and managing Artifacts. */
export function ArtifactsView({
  active,
  request,
  sessionId,
}: ArtifactsViewProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [includeArchived, setIncludeArchived] = React.useState(false);
  const [showList, setShowList] = React.useState(true);
  const [selectedArtifactId, setSelectedArtifactId] = React.useState<
    string | null
  >(null);
  const [selectedRevisionId, setSelectedRevisionId] = React.useState<
    string | null
  >(null);
  const [requestedRevisionNumber, setRequestedRevisionNumber] = React.useState<
    number | null
  >(null);
  const [pinnedSelection, setPinnedSelection] = React.useState(false);
  const [requestedArtifactMissing, setRequestedArtifactMissing] =
    React.useState(false);
  const [mode, setMode] = React.useState<"preview" | "source">("preview");
  const [reloadKey, setReloadKey] = React.useState(0);
  const lastStampRef = React.useRef("");
  const treeRef = useTreePanel(showList);

  const listQuery = useQuery({
    queryKey: ["artifacts", sessionId, includeArchived],
    queryFn: () =>
      client.artifact.list({
        sessionId,
        includeArchived,
      }),
  });

  const artifacts = React.useMemo(
    () => listQuery.data?.artifacts ?? [],
    [listQuery.data?.artifacts]
  );
  const requestedArtifactId = request?.artifactId ?? null;

  React.useEffect(() => {
    if (request === undefined) {
      return;
    }
    setSelectedArtifactId(request.artifactId);
    setSelectedRevisionId(request.revisionId ?? null);
    setRequestedRevisionNumber(request.revisionNumber ?? null);
    setPinnedSelection(
      request.revisionId !== undefined || request.revisionNumber !== undefined
    );
    setRequestedArtifactMissing(false);
    setMode("preview");
  }, [request]);

  // Select the newest Artifact on first load, and auto-follow new presentations only when this tab is active.
  React.useEffect(() => {
    if (artifacts.length === 0) {
      // Keep the Artifact Strip's requested artifact while a first list load is pending.
      setSelectedRevisionId(null);
      setRequestedArtifactMissing(false);
      return;
    }

    const exists = artifacts.some((item) => item.id === selectedArtifactId);
    const stamp = latestVersionStamp(artifacts);
    const changed = stamp !== lastStampRef.current;

    if (!exists) {
      if (
        requestedArtifactId !== null &&
        selectedArtifactId === requestedArtifactId
      ) {
        // The card names an Artifact that this session no longer holds. Keep the
        // request visible instead of opening a different deliverable.
        setRequestedArtifactMissing(true);
        setSelectedRevisionId(null);
        setRequestedRevisionNumber(null);
        setPinnedSelection(false);
        lastStampRef.current = stamp;
        return;
      }
      setRequestedArtifactMissing(false);
      setSelectedArtifactId(artifacts[0]!.id);
      setSelectedRevisionId(null);
      setRequestedRevisionNumber(null);
      setPinnedSelection(false);
      lastStampRef.current = stamp;
      return;
    }

    setRequestedArtifactMissing(false);
    if (active && changed && !pinnedSelection) {
      setSelectedArtifactId(artifacts[0]!.id);
      setSelectedRevisionId(null);
      setRequestedRevisionNumber(null);
      setMode("preview");
    }
    lastStampRef.current = stamp;
  }, [
    active,
    artifacts,
    pinnedSelection,
    requestedArtifactId,
    selectedArtifactId,
  ]);

  const selectedArtifact =
    artifacts.find((item) => item.id === selectedArtifactId) ?? null;
  const effectiveArtifact =
    selectedArtifact ??
    (requestedArtifactMissing ? null : (artifacts[0] ?? null));
  const effectiveArtifactId = effectiveArtifact?.id ?? null;
  const effectiveLatestRevision = effectiveArtifact?.latestRevision ?? 0;

  const detailQuery = useQuery({
    queryKey: ["artifact-detail", effectiveArtifactId, effectiveLatestRevision],
    queryFn: () =>
      client.artifact.get({ artifactId: effectiveArtifactId ?? "" }),
    enabled: effectiveArtifactId !== null,
  });

  const detail = detailQuery.data;
  const revisions = detail?.revisions ?? [];
  const activeRevision =
    (selectedRevisionId !== null
      ? revisions.find((rev) => rev.id === selectedRevisionId)
      : undefined) ??
    (requestedRevisionNumber !== null
      ? revisions.find((rev) => rev.revisionNumber === requestedRevisionNumber)
      : undefined) ??
    revisions.at(-1) ??
    detail?.currentRevision;
  const requestedRevisionMissing =
    detail !== undefined &&
    requestedRevisionNumber !== null &&
    !revisions.some(
      (revision) => revision.revisionNumber === requestedRevisionNumber
    );

  const invalidateArtifacts = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["artifacts", sessionId] }),
      queryClient.invalidateQueries({
        queryKey: ["artifact-detail", effectiveArtifactId],
      }),
    ]);
  };

  const archiveMutation = useMutation({
    mutationFn: (input: { artifactId: string; archived: boolean }) =>
      client.artifact.archive(input),
    onSuccess: invalidateArtifacts,
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  const deleteRevisionMutation = useMutation({
    mutationFn: (input: { artifactId: string; revisionId: string }) =>
      client.artifact.deleteRevision(input),
    onSuccess: async () => {
      setSelectedRevisionId(null);
      setRequestedRevisionNumber(null);
      await invalidateArtifacts();
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  const deleteArtifactMutation = useMutation({
    mutationFn: (artifactId: string) => client.artifact.delete({ artifactId }),
    onSuccess: async () => {
      setSelectedArtifactId(null);
      setSelectedRevisionId(null);
      setRequestedRevisionNumber(null);
      await invalidateArtifacts();
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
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

  const localEntryPath =
    activeRevision !== undefined
      ? detail?.localEntryPaths[activeRevision.id]
      : undefined;
  const openArtifactPage = useOpenArtifactPage();
  const openPageLabel = hasDesktopBridge()
    ? t("artifacts.openFullScreen")
    : t("artifacts.openInNewTab");
  const openExternal =
    detail && activeRevision
      ? buildArtifactExternalOpener({
          artifactId: detail.id,
          sessionId,
          revision: activeRevision,
          kind: detail.kind,
        })
      : undefined;

  return (
    <div className="flex h-full flex-col" data-part="artifacts-view">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b pl-2 pr-3">
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
          {detail &&
          activeRevision &&
          !requestedArtifactMissing &&
          !requestedRevisionMissing ? (
            <ArtifactRevisionControls
              activeRevision={activeRevision}
              kind={detail.kind}
              mode={mode}
              onModeChange={setMode}
              onReload={() => setReloadKey((k) => k + 1)}
              onSelectRevision={(rev) => {
                setSelectedRevisionId(rev.id);
                setRequestedRevisionNumber(rev.revisionNumber);
                setPinnedSelection(rev.id !== revisions.at(-1)?.id);
              }}
              revisions={revisions}
            />
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {detail &&
          activeRevision &&
          !requestedArtifactMissing &&
          !requestedRevisionMissing ? (
            <>
              {activeRevision.sourcePath !== null ? (
                <Button
                  aria-label={t("artifacts.restore")}
                  disabled={restoreMutation.isPending}
                  onClick={() =>
                    restoreMutation.mutate({
                      artifactId: detail.id,
                      revisionId: activeRevision.id,
                    })
                  }
                  size="icon-xs"
                  title={t("artifacts.restore")}
                  type="button"
                  variant="ghost"
                >
                  <RotateCcwIcon className="size-3.5" />
                </Button>
              ) : null}
              <ArtifactExportControls
                artifactId={detail.id}
                kind={detail.kind}
                revision={activeRevision}
                sessionId={sessionId}
                title={detail.title}
              />
              <Button
                aria-label={openPageLabel}
                onClick={() =>
                  openArtifactPage({
                    sessionId,
                    artifactId: detail.id,
                    ...(pinnedSelection
                      ? { revisionNumber: activeRevision.revisionNumber }
                      : {}),
                    ...(mode === "source" ? { mode } : {}),
                  })
                }
                size="icon-xs"
                title={openPageLabel}
                type="button"
                variant="ghost"
              >
                <Maximize2Icon className="size-3.5" />
              </Button>
              <Button
                aria-label={
                  detail.archivedAt === null
                    ? t("artifacts.archive")
                    : t("artifacts.unarchive")
                }
                disabled={archiveMutation.isPending}
                onClick={() =>
                  archiveMutation.mutate({
                    artifactId: detail.id,
                    archived: detail.archivedAt === null,
                  })
                }
                size="icon-xs"
                title={
                  detail.archivedAt === null
                    ? t("artifacts.archive")
                    : t("artifacts.unarchive")
                }
                type="button"
                variant="ghost"
              >
                {detail.archivedAt === null ? (
                  <ArchiveIcon className="size-3.5" />
                ) : (
                  <ArchiveRestoreIcon className="size-3.5" />
                )}
              </Button>
              {revisions.length > 1 ? (
                <Button
                  aria-label={t("artifacts.deleteRevision")}
                  disabled={deleteRevisionMutation.isPending}
                  onClick={() =>
                    deleteRevisionMutation.mutate({
                      artifactId: detail.id,
                      revisionId: activeRevision.id,
                    })
                  }
                  size="icon-xs"
                  title={t("artifacts.deleteRevision")}
                  type="button"
                  variant="ghost"
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              ) : (
                <Button
                  aria-label={t("artifacts.deleteArtifact")}
                  disabled={deleteArtifactMutation.isPending}
                  onClick={() => deleteArtifactMutation.mutate(detail.id)}
                  size="icon-xs"
                  title={t("artifacts.deleteArtifact")}
                  type="button"
                  variant="ghost"
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              )}
            </>
          ) : null}

          <Button
            aria-label={
              showList ? t("artifacts.hideList") : t("artifacts.showList")
            }
            aria-pressed={showList}
            onClick={() => setShowList((visible) => !visible)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <PanelRightIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      <SplitLayout
        left={
          listQuery.isPending ? (
            <Hint>{t("artifacts.loading")}</Hint>
          ) : detail && activeRevision && !requestedRevisionMissing ? (
            <ArtifactPreview
              buildFileUrl={(relPath, opts) =>
                artifactFileUrl(sessionId, activeRevision.id, relPath, opts)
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
              title={detail.title}
              totalBytes={activeRevision.totalBytes}
            />
          ) : requestedArtifactMissing || requestedRevisionMissing ? (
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
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
              <LayersIcon className="size-7 text-muted-foreground" />
              <p className="font-medium text-foreground text-sm">
                {t("artifacts.empty")}
              </p>
              <p className="max-w-xs text-muted-foreground text-xs">
                {t("artifacts.emptyHint")}
              </p>
            </div>
          )
        }
        showTree={showList}
        tree={
          <div className="flex h-full flex-col">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-xs">
              <span className="font-medium text-muted-foreground">
                {t("artifacts.showArchived")}
              </span>
              <Switch
                aria-label={t("artifacts.showArchived")}
                checked={includeArchived}
                onCheckedChange={(checked) => setIncludeArchived(checked)}
              />
            </div>

            {artifacts.length === 0 ? (
              <p className="px-3 py-4 text-muted-foreground text-xs">
                {t("artifacts.empty")}
              </p>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
                {artifacts.map((item) => {
                  const selected = item.id === effectiveArtifactId;
                  return (
                    <button
                      className={cn(
                        "flex w-full cursor-pointer flex-col gap-1 rounded-md px-2.5 py-2 text-left transition-colors",
                        selected
                          ? "bg-accent text-accent-foreground"
                          : "hover:bg-accent/50"
                      )}
                      key={item.id}
                      onClick={() => {
                        setSelectedArtifactId(item.id);
                        setSelectedRevisionId(null);
                        setRequestedRevisionNumber(null);
                        setPinnedSelection(false);
                        setRequestedArtifactMissing(false);
                        setMode("preview");
                      }}
                      type="button"
                    >
                      <div className="flex items-center gap-1.5">
                        <ArtifactKindIcon
                          className="size-3.5 shrink-0 text-muted-foreground"
                          kind={item.kind}
                        />
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground text-xs">
                          {item.title}
                        </span>
                        <Badge
                          className="h-4 px-1.5 text-[10px]"
                          variant="secondary"
                        >
                          v{item.latestRevision}
                        </Badge>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span className="truncate">
                          {t(`artifacts.kinds.${item.kind}`)} ·{" "}
                          {formatArtifactBytes(item.currentRevision.totalBytes)}
                        </span>
                        <span className="flex items-center gap-1">
                          {item.archivedAt !== null ? (
                            <Badge
                              className="h-4 px-1 text-[10px]"
                              variant="outline"
                            >
                              {t("artifacts.archivedBadge")}
                            </Badge>
                          ) : null}
                          <RelativeTime at={new Date(item.updatedAt)} />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        }
        treeRef={treeRef}
      />
    </div>
  );
}
