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
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  ArtifactDetailTab,
  ArtifactDetailTabStrip,
  useArtifactDetailTabs,
} from "../preview/artifact-detail";
import type { ArtifactDetailTabDescriptor } from "../preview/artifact-detail";
import { ArtifactKindIcon } from "../preview/artifact-kind-icon";
import { ArtifactExportControls } from "../preview/artifact-toolbar";
import { ARTIFACT_UI_FEATURES } from "../preview/artifact-ui-features";
import {
  formatArtifactBytes,
  useOpenArtifactPage,
} from "../preview/artifact-url";
import { RelativeTime } from "../relative-time";
import { Hint } from "./hint";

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

type PendingArtifactRequest = {
  readonly artifactId: string;
  readonly nonce: number;
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly rawRevisionId?: string;
  readonly rawRevisionNumber?: number;
  readonly resolved: boolean;
};

/** Session workbench tab for browsing, inspecting, and managing Artifacts. */
export function ArtifactsView({
  active,
  request,
  sessionId,
}: ArtifactsViewProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [includeArchived, setIncludeArchived] = React.useState(false);
  const [detailWorkspace, dispatchDetail] = useArtifactDetailTabs();
  const [pendingRequest, setPendingRequest] =
    React.useState<PendingArtifactRequest | null>(null);
  const lastRequestNonceRef = React.useRef<number | null>(null);
  const wasActiveRef = React.useRef(false);

  const archiveUiEnabled = ARTIFACT_UI_FEATURES.archive;
  const archivedFilter = archiveUiEnabled ? includeArchived : true;
  const listQuery = useQuery({
    queryKey: ["artifacts", sessionId, archivedFilter],
    queryFn: () =>
      client.artifact.list({
        sessionId,
        // While archive controls are hidden, archived Artifacts stay listed.
        includeArchived: archivedFilter,
      }),
  });

  const artifacts = React.useMemo(
    () => listQuery.data?.artifacts ?? [],
    [listQuery.data?.artifacts]
  );

  // Opening the view, or a new request from the chat, starts on the list only.
  React.useEffect(() => {
    const becameActive = active && !wasActiveRef.current;
    wasActiveRef.current = active;
    if (!active) {
      return;
    }
    const hasNewRequest =
      request !== undefined && request.nonce !== lastRequestNonceRef.current;
    if (!becameActive && !hasNewRequest) {
      return;
    }
    dispatchDetail({ type: "reset" });
    if (hasNewRequest && request !== undefined) {
      lastRequestNonceRef.current = request.nonce;
      setPendingRequest({
        artifactId: request.artifactId,
        nonce: request.nonce,
        resolved: false,
        ...(request.revisionId === undefined
          ? {}
          : { rawRevisionId: request.revisionId }),
        ...(request.revisionNumber === undefined
          ? {}
          : { rawRevisionNumber: request.revisionNumber }),
      });
    } else {
      setPendingRequest(null);
    }
  }, [active, dispatchDetail, request]);

  // Resolve a chat request against the list, or report an Artifact that is gone.
  React.useEffect(() => {
    if (pendingRequest === null || listQuery.isPending || listQuery.isError) {
      return;
    }
    const artifact = artifacts.find(
      (item) => item.id === pendingRequest.artifactId
    );
    if (artifact === undefined) {
      setPendingRequest(null);
      toast.error(t("artifacts.missing"));
      return;
    }
    if (pendingRequest.resolved) {
      return;
    }
    const requestedNumber = pendingRequest.rawRevisionNumber;
    const pinnedRevisionNumber =
      requestedNumber !== undefined &&
      requestedNumber !== artifact.latestRevision
        ? requestedNumber
        : undefined;
    const pinnedRevisionId =
      requestedNumber === undefined &&
      pendingRequest.rawRevisionId !== undefined
        ? pendingRequest.rawRevisionId
        : undefined;
    setPendingRequest({
      ...pendingRequest,
      resolved: true,
      ...(pinnedRevisionId === undefined ? {} : { pinnedRevisionId }),
      ...(pinnedRevisionNumber === undefined ? {} : { pinnedRevisionNumber }),
    });
  }, [artifacts, listQuery.isError, listQuery.isPending, pendingRequest, t]);

  const activeTab =
    detailWorkspace.tabs.find(
      (tab) => tab.artifactId === detailWorkspace.activeTabId
    ) ?? null;
  const highlightedArtifactId =
    activeTab?.artifactId ?? pendingRequest?.artifactId ?? null;

  const invalidateArtifact = async (artifactId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["artifacts", sessionId] }),
      queryClient.invalidateQueries({
        queryKey: ["artifact-detail", artifactId],
      }),
      queryClient.invalidateQueries({ queryKey: ["bot-artifacts"] }),
    ]);
  };

  const archiveMutation = useMutation({
    mutationFn: (input: { artifactId: string; archived: boolean }) =>
      client.artifact.archive(input),
    onSuccess: async (_data, input) => {
      await invalidateArtifact(input.artifactId);
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  const deleteRevisionMutation = useMutation({
    mutationFn: (input: { artifactId: string; revisionId: string }) =>
      client.artifact.deleteRevision(input),
    onSuccess: async (_data, input) => {
      dispatchDetail({ artifactId: input.artifactId, type: "clearPin" });
      await invalidateArtifact(input.artifactId);
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  const deleteArtifactMutation = useMutation({
    mutationFn: (artifactId: string) => client.artifact.delete({ artifactId }),
    onSuccess: async (_data, artifactId) => {
      setPendingRequest((current) =>
        current?.artifactId === artifactId ? null : current
      );
      dispatchDetail({ artifactId, type: "close" });
      await invalidateArtifact(artifactId);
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

  const openArtifactPage = useOpenArtifactPage();
  const openPageLabel = hasDesktopBridge()
    ? t("artifacts.openFullScreen")
    : t("artifacts.openInNewTab");

  const handleSelectTab = (artifactId: string) => {
    dispatchDetail({ artifactId, type: "select" });
  };

  const handleCloseTab = (artifactId: string) => {
    dispatchDetail({ artifactId, type: "close" });
  };

  const handlePinnedRevisionUnavailable = (artifactId: string) => {
    dispatchDetail({ artifactId, type: "clearPin" });
    toast.error(t("artifacts.revisionUnavailable"));
  };

  const handleOpenArtifact = (item: ArtifactSummary) => {
    const existing = detailWorkspace.tabs.find(
      (tab) => tab.artifactId === item.id
    );
    if (existing) {
      dispatchDetail({ artifactId: item.id, type: "select" });
      setPendingRequest(null);
      return;
    }
    const fromRequest =
      pendingRequest?.artifactId === item.id ? pendingRequest : null;
    setPendingRequest(null);
    const fallbackPinnedNumber =
      fromRequest !== null &&
      !fromRequest.resolved &&
      fromRequest.rawRevisionNumber !== undefined &&
      fromRequest.rawRevisionNumber !== item.latestRevision
        ? fromRequest.rawRevisionNumber
        : undefined;
    const pinnedRevisionNumber =
      fromRequest?.pinnedRevisionNumber ?? fallbackPinnedNumber;
    const pinnedRevisionId =
      fromRequest?.pinnedRevisionId ??
      (fromRequest !== null &&
      !fromRequest.resolved &&
      fromRequest.rawRevisionNumber === undefined
        ? fromRequest.rawRevisionId
        : undefined);
    const tab: ArtifactDetailTabDescriptor = {
      artifactId: item.id,
      kind: item.kind,
      title: item.title,
      ...(pinnedRevisionId === undefined ? {} : { pinnedRevisionId }),
      ...(pinnedRevisionNumber === undefined ? {} : { pinnedRevisionNumber }),
    };
    dispatchDetail({ tab, type: "open" });
  };

  const hasDetails = detailWorkspace.tabs.length > 0;

  return (
    <div className="flex h-full min-h-0" data-part="artifacts-view">
      {hasDetails ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ArtifactDetailTabStrip
            activeTabId={detailWorkspace.activeTabId}
            onCloseTab={handleCloseTab}
            onSelectTab={handleSelectTab}
            tabs={detailWorkspace.tabs}
          />
          <div className="min-h-0 flex-1">
            {detailWorkspace.tabs.map((tab) => {
              const isActive = tab.artifactId === detailWorkspace.activeTabId;
              return (
                <div
                  className={cn(
                    "h-full min-h-0",
                    isActive ? "block" : "hidden"
                  )}
                  key={tab.artifactId}
                >
                  <ArtifactDetailTab
                    active={active && isActive}
                    artifactId={tab.artifactId}
                    onPinnedRevisionUnavailable={() =>
                      handlePinnedRevisionUnavailable(tab.artifactId)
                    }
                    pinnedRevisionId={tab.pinnedRevisionId}
                    pinnedRevisionNumber={tab.pinnedRevisionNumber}
                    renderActions={({ activeRevision, detail, mode }) => (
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
                          sessionId={detail.sessionId}
                          title={detail.title}
                        />
                        {ARTIFACT_UI_FEATURES.fullscreenPage ? (
                          <Button
                            aria-label={openPageLabel}
                            onClick={() =>
                              openArtifactPage({
                                sessionId: detail.sessionId,
                                artifactId: detail.id,
                                ...(tab.pinnedRevisionNumber === undefined
                                  ? {}
                                  : {
                                      revisionNumber:
                                        activeRevision.revisionNumber,
                                    }),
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
                        ) : null}
                        {ARTIFACT_UI_FEATURES.archive ? (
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
                        ) : null}
                        {detail.revisions.length > 1 ? (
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
                            onClick={() =>
                              deleteArtifactMutation.mutate(detail.id)
                            }
                            size="icon-xs"
                            title={t("artifacts.deleteArtifact")}
                            type="button"
                            variant="ghost"
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        )}
                      </>
                    )}
                  />
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      <aside
        className={cn(
          "flex min-h-0 flex-col",
          hasDetails ? "w-52 shrink-0 border-l border-border" : "min-w-0 flex-1"
        )}
        data-part="artifact-list"
      >
        <div className="flex h-full min-h-0 flex-col">
          {ARTIFACT_UI_FEATURES.archive ? (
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
          ) : null}

          {listQuery.isPending ? (
            <Hint>{t("artifacts.loading")}</Hint>
          ) : artifacts.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
              <LayersIcon className="size-7 text-muted-foreground" />
              <p className="font-medium text-foreground text-sm">
                {t("artifacts.empty")}
              </p>
              <p className="max-w-xs text-muted-foreground text-xs">
                {t("artifacts.emptyHint")}
              </p>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {artifacts.map((item) => {
                const selected = item.id === highlightedArtifactId;
                return (
                  <button
                    aria-current={selected ? "true" : undefined}
                    className={cn(
                      "flex w-full cursor-pointer flex-col gap-1 rounded-md px-2.5 py-2 text-left transition-colors",
                      selected
                        ? "bg-accent text-accent-foreground"
                        : "hover:bg-accent/50"
                    )}
                    key={item.id}
                    onClick={() => handleOpenArtifact(item)}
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
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="truncate">
                        {t(`artifacts.kinds.${item.kind}`)} ·{" "}
                        {formatArtifactBytes(item.currentRevision.totalBytes)}
                      </span>
                      <span className="flex items-center gap-1">
                        {ARTIFACT_UI_FEATURES.archive &&
                        item.archivedAt !== null ? (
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
      </aside>
    </div>
  );
}
