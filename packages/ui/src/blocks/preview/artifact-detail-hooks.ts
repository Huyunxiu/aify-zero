import { useMutation, useQuery } from "@tanstack/react-query";
import type { ArtifactRevision } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { toast } from "@workspace/ui/components/toast";
import { client } from "@workspace/ui/lib/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  artifactRevisionPinKey,
  resolveArtifactRevision,
} from "./artifact-revision";
import { useArtifactPreviewLinks } from "./artifact-url";

export type ArtifactDetailMode = "preview" | "source";

export type UseArtifactDetailInput = {
  readonly artifactId: string;
  readonly enabled?: boolean;
  readonly expectedSessionId?: string;
  readonly initialMode?: ArtifactDetailMode;
  readonly onModeChange?: (mode: ArtifactDetailMode) => void;
  readonly onPinnedRevisionUnavailable?: () => void;
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly refetchOnWindowFocus?: boolean;
};

/**
 * Shared state and cache for one Artifact detail view. The Artifact Detail Tab
 * and the Artifact Page resolve revisions, preview links, and reloads here.
 */
export function useArtifactDetail({
  artifactId,
  enabled = true,
  expectedSessionId,
  initialMode = "preview",
  onModeChange,
  onPinnedRevisionUnavailable,
  pinnedRevisionId,
  pinnedRevisionNumber,
  refetchOnWindowFocus,
}: UseArtifactDetailInput) {
  const [mode, setModeState] = React.useState<ArtifactDetailMode>(initialMode);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [selectedRevisionId, setSelectedRevisionId] = React.useState<
    string | null
  >(null);
  const reportedMissingRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    setModeState(initialMode);
  }, [initialMode]);

  const detailQuery = useQuery({
    queryKey: ["artifact-detail", artifactId],
    queryFn: () => client.artifact.get({ artifactId }),
    enabled,
    refetchOnWindowFocus,
  });

  const detail = detailQuery.data;
  const { activeRevision, latestRevision, pinnedRevision } =
    resolveArtifactRevision({
      detail,
      expectedSessionId,
      pinnedRevisionId,
      pinnedRevisionNumber,
      selectedRevisionId,
    });
  const pinnedKey = artifactRevisionPinKey({
    pinnedRevisionId,
    pinnedRevisionNumber,
  });

  React.useEffect(() => {
    reportedMissingRef.current = null;
  }, [pinnedKey]);

  React.useEffect(() => {
    if (
      detail === undefined ||
      pinnedKey === null ||
      pinnedRevision !== undefined
    ) {
      return;
    }
    if (reportedMissingRef.current === pinnedKey) {
      return;
    }
    reportedMissingRef.current = pinnedKey;
    onPinnedRevisionUnavailable?.();
  }, [detail, onPinnedRevisionUnavailable, pinnedKey, pinnedRevision]);

  const { htmlLocation, localEntryPath, openExternal } =
    useArtifactPreviewLinks(detail, activeRevision);

  const setMode = React.useCallback(
    (nextMode: ArtifactDetailMode) => {
      setModeState(nextMode);
      onModeChange?.(nextMode);
    },
    [onModeChange]
  );

  const reload = React.useCallback(() => {
    setReloadKey((key) => key + 1);
  }, []);

  const selectRevision = React.useCallback(
    (revision: ArtifactRevision) => {
      setSelectedRevisionId(
        revision.id === latestRevision?.id ? null : revision.id
      );
    },
    [latestRevision]
  );

  return {
    activeRevision,
    detail,
    detailQuery,
    htmlLocation,
    latestRevision,
    localEntryPath,
    mode,
    openExternal,
    reload,
    reloadKey,
    requestedRevisionMissing:
      detail !== undefined &&
      pinnedRevisionNumber !== undefined &&
      pinnedRevision === undefined,
    revisions: detail?.revisions ?? [],
    selectRevision,
    setMode,
  };
}

/** Restore the active Artifact Revision to the workspace from any detail view. */
export function useRestoreArtifact() {
  const { t } = useTranslation();

  return useMutation({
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
}
