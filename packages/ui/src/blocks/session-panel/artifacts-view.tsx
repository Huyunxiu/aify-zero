import { useQuery } from "@tanstack/react-query";
import type { ArtifactSummary } from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import { LayersIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ArtifactKindIcon } from "../preview/artifact-kind-icon";
import { ARTIFACT_UI_FEATURES } from "../preview/artifact-ui-features";
import { formatArtifactBytes } from "../preview/artifact-url";
import { RelativeTime } from "../relative-time";
import { Hint } from "./hint";
import type { ArtifactRequest, ArtifactTabState } from "./tabs";

export type ArtifactsViewProps = {
  /** Clear the request once it is consumed or cannot be satisfied. */
  readonly onDismissRequest: () => void;
  readonly onOpenArtifact: (artifact: ArtifactTabState) => void;
  /** The Artifact a chat link asked the reader to find. */
  readonly request?: ArtifactRequest;
  readonly sessionId: string;
};

/** Session workbench tab listing this session's Artifacts. */
export function ArtifactsView({
  onDismissRequest,
  onOpenArtifact,
  request,
  sessionId,
}: ArtifactsViewProps) {
  const { t } = useTranslation();
  const [includeArchived, setIncludeArchived] = React.useState(false);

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

  const requested =
    request === undefined
      ? undefined
      : artifacts.find((item) => item.id === request.artifactId);
  const missing =
    request !== undefined &&
    !listQuery.isPending &&
    !listQuery.isError &&
    requested === undefined;
  const reportedRequest = React.useRef<ArtifactRequest | null>(null);

  // A chat link can name an Artifact that is gone. Report it once and let the
  // request go; the list still shows what is left.
  React.useEffect(() => {
    if (request === undefined) {
      reportedRequest.current = null;
      return;
    }

    if (!missing || reportedRequest.current === request) {
      return;
    }

    reportedRequest.current = request;
    toast.error(t("artifacts.missing"));
    onDismissRequest();
  }, [missing, onDismissRequest, request, t]);

  const highlightedArtifactId = requested?.id ?? null;

  const handleOpenArtifact = (item: ArtifactSummary) => {
    const fromRequest = request?.artifactId === item.id ? request : undefined;
    const requestedNumber = fromRequest?.revisionNumber;
    const pinnedRevisionNumber =
      requestedNumber !== undefined && requestedNumber !== item.latestRevision
        ? requestedNumber
        : undefined;
    const pinnedRevisionId =
      fromRequest !== undefined && requestedNumber === undefined
        ? fromRequest.revisionId
        : undefined;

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
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate">
                    {t(`artifacts.kinds.${item.kind}`)} ·{" "}
                    {formatArtifactBytes(item.currentRevision.totalBytes)}
                  </span>
                  <span className="flex items-center gap-1">
                    {ARTIFACT_UI_FEATURES.archive &&
                    item.archivedAt !== null ? (
                      <Badge className="h-4 px-1 text-xs" variant="outline">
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
