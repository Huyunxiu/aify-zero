import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { Button } from "@workspace/ui/components/button";
import { toast } from "@workspace/ui/components/toast";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  Maximize2Icon,
  RotateCcwIcon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { invalidateDeliverables } from "@workspace/ui/lib/session/deliverables-changed";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useTranslation } from "react-i18next";

import { DeliverableDetailTab } from "../preview/deliverable-detail";
import { useRestoreDeliverable } from "../preview/deliverable-detail-hooks";
import { DeliverableExportControls } from "../preview/deliverable-toolbar";
import { DELIVERABLE_UI_FEATURES } from "../preview/deliverable-ui-features";
import {
  useDeliverablePageActionLabel,
  useOpenDeliverablePage,
} from "../preview/deliverable-url";
import type { DeliverableTabState } from "./tabs";

export type DeliverableTabViewProps = {
  readonly active: boolean;
  readonly deliverable: DeliverableTabState;
  readonly onCloseTab: () => void;
  readonly onModelContextUpdated?: () => void;
  readonly onPinCleared: () => void;
  readonly onPrefillComposer?: (text: string) => void;
  readonly sessionId: string;
};

/** Top-level Output detail tab, a sibling of the Outputs list tab. */
export function DeliverableTabView({
  active,
  deliverable,
  onCloseTab,
  onModelContextUpdated,
  onPinCleared,
  onPrefillComposer,
  sessionId,
}: DeliverableTabViewProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const openDeliverablePage = useOpenDeliverablePage();
  const openPageLabel = useDeliverablePageActionLabel();
  const restoreMutation = useRestoreDeliverable();

  const invalidate = (deliverableId: string) =>
    invalidateDeliverables(queryClient, { deliverableId, sessionId });

  const archiveMutation = useMutation({
    mutationFn: (input: { deliverableId: string; archived: boolean }) =>
      client.deliverable.archive(input),
    onSuccess: async (_data, input) => {
      await invalidate(input.deliverableId);
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  const deleteRevisionMutation = useMutation({
    mutationFn: (input: { deliverableId: string; revisionId: string }) =>
      client.deliverable.deleteRevision(input),
    onSuccess: async (_data, input) => {
      onPinCleared();
      await invalidate(input.deliverableId);
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (deliverableId: string) =>
      client.deliverable.delete({ deliverableId }),
    onSuccess: async (_data, deliverableId) => {
      onCloseTab();
      await invalidate(deliverableId);
    },
    onError: (error) => {
      toast.error(t("requestFailed"), { description: getErrorMessage(error) });
    },
  });

  return (
    <DeliverableDetailTab
      active={active}
      deliverableId={deliverable.deliverableId}
      onModelContextUpdated={onModelContextUpdated}
      onPinnedRevisionUnavailable={() => {
        onPinCleared();
        toast.error(t("outputs.revisionUnavailable"));
      }}
      onPrefillComposer={onPrefillComposer}
      pinnedRevisionId={deliverable.pinnedRevisionId}
      pinnedRevisionNumber={deliverable.pinnedRevisionNumber}
      renderActions={({ activeRevision, detail, mode }) => (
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
              size="icon-xs"
              title={t("outputs.restore")}
              type="button"
              variant="ghost"
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          ) : null}
          <DeliverableExportControls
            deliverableId={detail.id}
            revision={activeRevision}
            sessionId={detail.sessionId}
            title={detail.title}
          />
          {DELIVERABLE_UI_FEATURES.fullscreenPage ? (
            <Button
              aria-label={openPageLabel}
              onClick={() =>
                openDeliverablePage({
                  sessionId: detail.sessionId,
                  deliverableId: detail.id,
                  ...(deliverable.pinnedRevisionNumber === undefined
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
          {DELIVERABLE_UI_FEATURES.archive ? (
            <Button
              aria-label={
                detail.archivedAt === null
                  ? t("outputs.archive")
                  : t("outputs.unarchive")
              }
              disabled={archiveMutation.isPending}
              onClick={() =>
                archiveMutation.mutate({
                  deliverableId: detail.id,
                  archived: detail.archivedAt === null,
                })
              }
              size="icon-xs"
              title={
                detail.archivedAt === null
                  ? t("outputs.archive")
                  : t("outputs.unarchive")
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
              aria-label={t("outputs.deleteRevision")}
              disabled={deleteRevisionMutation.isPending}
              onClick={() =>
                deleteRevisionMutation.mutate({
                  deliverableId: detail.id,
                  revisionId: activeRevision.id,
                })
              }
              size="icon-xs"
              title={t("outputs.deleteRevision")}
              type="button"
              variant="ghost"
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          ) : (
            <Button
              aria-label={t("outputs.deleteOutput")}
              disabled={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate(detail.id)}
              size="icon-xs"
              title={t("outputs.deleteOutput")}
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
