import { useMutation, useQuery } from "@tanstack/react-query";
import type { DeliverableRevision } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { toast } from "@workspace/ui/components/toast";
import { client } from "@workspace/ui/lib/transport/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  deliverableRevisionPinKey,
  resolveDeliverableRevision,
} from "./deliverable-revision";
import { useDeliverablePreviewLinks } from "./deliverable-url";

export type DeliverableDetailMode = "preview" | "source";

export type UseDeliverableDetailInput = {
  readonly deliverableId: string;
  readonly enabled?: boolean;
  readonly expectedSessionId?: string;
  readonly initialMode?: DeliverableDetailMode;
  readonly onModeChange?: (mode: DeliverableDetailMode) => void;
  readonly onPinnedRevisionUnavailable?: () => void;
  readonly pinnedRevisionId?: string;
  readonly pinnedRevisionNumber?: number;
  readonly refetchOnWindowFocus?: boolean;
};

/**
 * Shared state and cache for one Deliverable detail view. The Output Detail Tab
 * and the Output Page resolve revisions, preview links, and reloads here.
 */
export function useDeliverableDetail({
  deliverableId,
  enabled = true,
  expectedSessionId,
  initialMode = "preview",
  onModeChange,
  onPinnedRevisionUnavailable,
  pinnedRevisionId,
  pinnedRevisionNumber,
  refetchOnWindowFocus,
}: UseDeliverableDetailInput) {
  const [mode, setModeState] =
    React.useState<DeliverableDetailMode>(initialMode);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [selectedRevisionId, setSelectedRevisionId] = React.useState<
    string | null
  >(null);
  const reportedMissingRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    setModeState(initialMode);
  }, [initialMode]);

  const detailQuery = useQuery({
    queryKey: ["deliverable-detail", deliverableId],
    queryFn: () => client.deliverable.get({ deliverableId }),
    enabled,
    refetchOnWindowFocus,
  });

  const detail = detailQuery.data;
  const { activeRevision, latestRevision, pinnedRevision } =
    resolveDeliverableRevision({
      detail,
      expectedSessionId,
      pinnedRevisionId,
      pinnedRevisionNumber,
      selectedRevisionId,
    });
  const pinnedKey = deliverableRevisionPinKey({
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

  const { localEntryPath, openExternal } = useDeliverablePreviewLinks(
    detail,
    activeRevision
  );

  const setMode = React.useCallback(
    (nextMode: DeliverableDetailMode) => {
      setModeState(nextMode);
      onModeChange?.(nextMode);
    },
    [onModeChange]
  );

  const reload = React.useCallback(() => {
    setReloadKey((key) => key + 1);
  }, []);

  const selectRevision = React.useCallback(
    (revision: DeliverableRevision) => {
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

/** Restore the active Deliverable Revision to the workspace from any detail view. */
export function useRestoreDeliverable() {
  const { t } = useTranslation();

  return useMutation({
    mutationFn: (input: { deliverableId: string; revisionId: string }) =>
      client.deliverable.restore(input),
    onSuccess: (res) => {
      toast.success(
        t("outputs.restored", {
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
