import { useQuery } from "@tanstack/react-query";
import type { DeliverableSummary } from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import { LayersIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { DeliverableKindIcon } from "../preview/deliverable-kind-icon";
import {
  DELIVERABLE_UI_FEATURES,
  deliverableArchivedFilter,
} from "../preview/deliverable-ui-features";
import { formatDeliverableBytes } from "../preview/deliverable-url";
import { RelativeTime } from "../relative-time";
import { Hint } from "./hint";
import type { DeliverableRequest, DeliverableTabState } from "./tabs";

export type OutputsViewProps = {
  /** Clear the request once it is consumed or cannot be satisfied. */
  readonly onDismissRequest: () => void;
  readonly onOpenDeliverable: (deliverable: DeliverableTabState) => void;
  /** The Output a chat link asked the reader to find. */
  readonly request?: DeliverableRequest;
  readonly sessionId: string;
};

/** Session workbench tab listing this session's kernel Outputs (`Deliverables`). */
export function OutputsView({
  onDismissRequest,
  onOpenDeliverable,
  request,
  sessionId,
}: OutputsViewProps) {
  const { t } = useTranslation();
  const [includeArchived, setIncludeArchived] = React.useState(false);

  const archivedFilter = deliverableArchivedFilter(includeArchived);
  const listQuery = useQuery({
    queryKey: ["deliverables", sessionId, archivedFilter],
    queryFn: () =>
      client.deliverable.list({
        sessionId,
        includeArchived: archivedFilter,
      }),
  });

  const deliverables = React.useMemo(
    () => listQuery.data?.deliverables ?? [],
    [listQuery.data?.deliverables]
  );

  const requested =
    request === undefined
      ? undefined
      : deliverables.find((item) => item.id === request.deliverableId);
  const missing =
    request !== undefined &&
    !listQuery.isPending &&
    !listQuery.isError &&
    requested === undefined;
  const reportedRequest = React.useRef<DeliverableRequest | null>(null);

  React.useEffect(() => {
    if (request === undefined) {
      reportedRequest.current = null;
      return;
    }

    if (!missing || reportedRequest.current === request) {
      return;
    }

    reportedRequest.current = request;
    toast.error(t("outputs.missing"));
    onDismissRequest();
  }, [missing, onDismissRequest, request, t]);

  const highlightedId = requested?.id ?? null;

  const handleOpen = (item: DeliverableSummary) => {
    const fromRequest =
      request?.deliverableId === item.id ? request : undefined;
    const requestedNumber = fromRequest?.revisionNumber;
    const pinnedRevisionNumber =
      requestedNumber !== undefined && requestedNumber !== item.latestRevision
        ? requestedNumber
        : undefined;
    const pinnedRevisionId =
      fromRequest !== undefined && requestedNumber === undefined
        ? fromRequest.revisionId
        : undefined;

    onOpenDeliverable({
      deliverableId: item.id,
      kind: item.kind,
      title: item.title,
      ...(pinnedRevisionId === undefined ? {} : { pinnedRevisionId }),
      ...(pinnedRevisionNumber === undefined ? {} : { pinnedRevisionNumber }),
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-part="outputs-view">
      {DELIVERABLE_UI_FEATURES.archive ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2 text-xs">
          <span className="font-medium text-muted-foreground">
            {t("outputs.showArchived")}
          </span>
          <Switch
            aria-label={t("outputs.showArchived")}
            checked={includeArchived}
            onCheckedChange={(checked) => setIncludeArchived(checked)}
          />
        </div>
      ) : null}

      {listQuery.isPending ? (
        <Hint>{t("outputs.loading")}</Hint>
      ) : deliverables.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
          <LayersIcon className="size-7 text-muted-foreground" />
          <p className="font-medium text-foreground text-sm">
            {t("outputs.empty")}
          </p>
          <p className="max-w-xs text-muted-foreground text-xs">
            {t("outputs.emptyHint")}
          </p>
        </div>
      ) : (
        <div
          className="min-h-0 flex-1 overflow-y-auto p-1.5"
          data-part="deliverable-list"
        >
          {deliverables.map((item) => {
            const selected = item.id === highlightedId;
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
                onClick={() => handleOpen(item)}
                type="button"
              >
                <div className="flex items-center gap-1.5">
                  <DeliverableKindIcon
                    className="size-3.5 shrink-0 text-muted-foreground"
                    kind={item.kind}
                  />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground text-xs">
                    {item.title}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate">
                    {t(`outputs.kinds.${item.kind}`)} ·{" "}
                    {formatDeliverableBytes(item.currentRevision.totalBytes)}
                  </span>
                  <span className="flex items-center gap-1">
                    {DELIVERABLE_UI_FEATURES.archive &&
                    item.archivedAt !== null ? (
                      <Badge className="h-4 px-1 text-xs" variant="outline">
                        {t("outputs.archivedBadge")}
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
  );
}
