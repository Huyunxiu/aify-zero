import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { Button } from "@workspace/ui/components/button";
import { toast } from "@workspace/ui/components/toast";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  Maximize2Icon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { ArtifactDetailTab } from "../preview/artifact-detail";
import { ArtifactExportControls } from "../preview/artifact-toolbar";
import { ARTIFACT_UI_FEATURES } from "../preview/artifact-ui-features";
import { useOpenArtifactPage } from "../preview/artifact-url";
import type { ArtifactTabState } from "./tabs";

export type ArtifactTabViewProps = {
  readonly active: boolean;
  readonly artifact: ArtifactTabState;
  readonly onCloseTab: () => void;
  readonly onPinCleared: () => void;
  readonly sessionId: string;
};

/** Top-level artifact detail tab, a sibling of the Artifacts list tab. */
export function ArtifactTabView({
  active,
  artifact,
  onCloseTab,
  onPinCleared,
  sessionId,
}: ArtifactTabViewProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const openArtifactPage = useOpenArtifactPage();
  const openPageLabel = hasDesktopBridge()
    ? t("artifacts.openFullScreen")
    : t("artifacts.openInNewTab");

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
      onPinCleared();
      await invalidateArtifact(input.artifactId);
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  const deleteArtifactMutation = useMutation({
    mutationFn: (artifactId: string) => client.artifact.delete({ artifactId }),
    onSuccess: async (_data, artifactId) => {
      onCloseTab();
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

  return (
    <ArtifactDetailTab
      active={active}
      artifactId={artifact.artifactId}
      onPinnedRevisionUnavailable={() => {
        onPinCleared();
        toast.error(t("artifacts.revisionUnavailable"));
      }}
      pinnedRevisionId={artifact.pinnedRevisionId}
      pinnedRevisionNumber={artifact.pinnedRevisionNumber}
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
                  ...(artifact.pinnedRevisionNumber === undefined
                    ? {}
                    : { revisionNumber: activeRevision.revisionNumber }),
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
      )}
    />
  );
}
