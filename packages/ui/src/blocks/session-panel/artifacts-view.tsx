import { useQuery } from "@tanstack/react-query";
import type { ArtifactSummary } from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { LayersIcon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ArtifactKindIcon } from "../preview/artifact-kind-icon";
import { ARTIFACT_UI_FEATURES } from "../preview/artifact-ui-features";
import { formatArtifactBytes } from "../preview/artifact-url";
import { RelativeTime } from "../relative-time";
import { Hint } from "./hint";
import type { ArtifactTabState } from "./tabs";

export type ArtifactOpenRequest = {
  readonly artifactId: string;
  readonly revisionId?: string;
  readonly revisionNumber?: number;
  readonly nonce: number;
};

export type ArtifactsViewProps = {
  readonly active: boolean;
  readonly onOpenArtifact: (artifact: ArtifactTabState) => void;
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

/** Session workbench tab listing this session's Artifacts. */
export function ArtifactsView({
  active,
  onOpenArtifact,
  request,
  sessionId,
}: ArtifactsViewProps) {
  const { t } = useTranslation();
  const [includeArchived, setIncludeArchived] = React.useState(false);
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

  // Opening the list, or a new request from the chat, starts with no selection.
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
  }, [active, request]);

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

  const highlightedArtifactId = pendingRequest?.artifactId ?? null;

  const handleOpenArtifact = (item: ArtifactSummary) => {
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
    onOpenArtifact({
      artifactId: item.id,
      kind: item.kind,
      title: item.title,
      ...(pinnedRevisionId === undefined ? {} : { pinnedRevisionId }),
      ...(pinnedRevisionNumber === undefined ? {} : { pinnedRevisionNumber }),
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-part="artifacts-view">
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
        <div
          className="min-h-0 flex-1 overflow-y-auto p-1.5"
          data-part="artifact-list"
        >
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
                      <Badge className="h-4 px-1 text-[10px]" variant="outline">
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
  );
}
