import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ARTIFACT_KINDS } from "@workspace/agent-client";
import type { ArtifactKind, BotArtifactItem } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import {
  ArrowUpRightIcon,
  LayersIcon,
  Maximize2Icon,
  PlayIcon,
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
import { useOpenArtifactPage } from "../preview/artifact-url";
import { RelativeTime } from "../relative-time";
import { Hint } from "../session-panel/hint";
import { useBotSettings } from "./bot-settings-context";

/** Read-only Bot Artifacts portfolio aggregating deliverables across all active sessions. */
export function BotArtifactsSection() {
  const { bot } = useBotSettings();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [selectedKind, setSelectedKind] = React.useState<
    ArtifactKind | undefined
  >();
  const [includeArchived, setIncludeArchived] = React.useState(false);
  const [detailWorkspace, dispatchDetail] = useArtifactDetailTabs();

  React.useEffect(() => {
    dispatchDetail({ type: "reset" });
  }, [bot.id, dispatchDetail]);

  const archiveUiEnabled = ARTIFACT_UI_FEATURES.archive;
  const archivedFilter = archiveUiEnabled ? includeArchived : true;
  const portfolioQuery = useQuery({
    queryKey: ["bot-artifacts", bot.id, selectedKind, archivedFilter],
    queryFn: () =>
      client.artifact.listByBot({
        botId: bot.id,
        ...(selectedKind === undefined ? {} : { kind: selectedKind }),
        // While archive controls are hidden, archived Artifacts stay listed.
        includeArchived: archivedFilter,
      }),
  });

  const items = portfolioQuery.data?.artifacts ?? [];
  const activeTab =
    detailWorkspace.tabs.find(
      (tab) => tab.artifactId === detailWorkspace.activeTabId
    ) ?? null;
  const highlightedArtifactId = activeTab?.artifactId ?? null;

  const continueMutation = useMutation({
    mutationFn: (input: {
      sourceArtifactId: string;
      sourceRevisionId: string;
    }) =>
      client.artifact.adoptIntoSession({
        sourceArtifactId: input.sourceArtifactId,
        sourceRevisionId: input.sourceRevisionId,
        botId: bot.id,
      }),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ["list_sessions"] });
      await navigate({
        params: { sessionId: res.sessionId },
        to: "/sessions/$sessionId",
      });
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

  const handleOpenArtifact = (item: BotArtifactItem) => {
    const existing = detailWorkspace.tabs.find(
      (tab) => tab.artifactId === item.id
    );
    if (existing) {
      dispatchDetail({ artifactId: item.id, type: "select" });
      return;
    }
    const tab: ArtifactDetailTabDescriptor = {
      artifactId: item.id,
      kind: item.kind,
      title: item.title,
    };
    dispatchDetail({ tab, type: "open" });
  };

  const hasDetails = detailWorkspace.tabs.length > 0;

  return (
    <div
      className="mx-auto flex h-full w-full max-w-5xl flex-col gap-4"
      data-part="bot-artifacts-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            onClick={() => setSelectedKind(undefined)}
            size="xs"
            type="button"
            variant={selectedKind === undefined ? "secondary" : "ghost"}
          >
            {t("artifacts.allKinds")}
          </Button>
          {ARTIFACT_KINDS.map((kind) => (
            <Button
              key={kind}
              onClick={() => setSelectedKind(kind)}
              size="xs"
              type="button"
              variant={selectedKind === kind ? "secondary" : "ghost"}
            >
              {t(`artifacts.kinds.${kind}`)}
            </Button>
          ))}
        </div>
        {ARTIFACT_UI_FEATURES.archive ? (
          <label className="flex items-center gap-2 text-muted-foreground text-xs">
            <span>{t("artifacts.showArchived")}</span>
            <Switch
              aria-label={t("artifacts.showArchived")}
              checked={includeArchived}
              onCheckedChange={(checked) => setIncludeArchived(checked)}
            />
          </label>
        ) : null}
      </div>

      {portfolioQuery.isPending ? (
        <Hint>{t("artifacts.loading")}</Hint>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden md:min-h-[480px] md:flex-row">
          <aside
            className={cn(
              "flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card",
              hasDetails ? "md:w-[280px] md:shrink-0" : "flex-1"
            )}
            data-part="bot-artifact-list"
          >
            {items.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
                <LayersIcon className="size-8 text-muted-foreground" />
                <p className="font-medium text-foreground text-sm">
                  {t("artifacts.botEmpty")}
                </p>
                <p className="max-w-sm text-muted-foreground text-xs">
                  {t("artifacts.botEmptyHint")}
                </p>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
                {items.map((item) => {
                  const isSelected = item.id === highlightedArtifactId;
                  return (
                    <button
                      aria-current={isSelected ? "true" : undefined}
                      className={cn(
                        "flex w-full cursor-pointer flex-col gap-1 rounded-lg px-3 py-2 text-left transition-colors",
                        isSelected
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
                          {item.sessionTitle || t("sessions.untitled")}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          {item.sessionKind === "automation" ? (
                            <Badge
                              className="h-4 px-1 text-[10px]"
                              variant="outline"
                            >
                              {t("artifacts.automationBadge")}
                            </Badge>
                          ) : null}
                          <RelativeTime at={new Date(item.updatedAt)} />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          {hasDetails ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
              <ArtifactDetailTabStrip
                activeTabId={detailWorkspace.activeTabId}
                onCloseTab={handleCloseTab}
                onSelectTab={handleSelectTab}
                tabs={detailWorkspace.tabs}
              />
              <div className="min-h-0 flex-1">
                {detailWorkspace.tabs.map((tab) => {
                  const isActive =
                    tab.artifactId === detailWorkspace.activeTabId;
                  return (
                    <div
                      className={cn(
                        "h-full min-h-0",
                        isActive ? "block" : "hidden"
                      )}
                      key={tab.artifactId}
                    >
                      <ArtifactDetailTab
                        active={isActive}
                        artifactId={tab.artifactId}
                        onPinnedRevisionUnavailable={() =>
                          handlePinnedRevisionUnavailable(tab.artifactId)
                        }
                        pinnedRevisionId={tab.pinnedRevisionId}
                        pinnedRevisionNumber={tab.pinnedRevisionNumber}
                        renderActions={({ activeRevision, detail, mode }) => (
                          <>
                            <ArtifactExportControls
                              artifactId={detail.id}
                              kind={detail.kind}
                              revision={activeRevision}
                              sessionId={detail.sessionId}
                              showLabels
                              title={detail.title}
                            />
                            {ARTIFACT_UI_FEATURES.fullscreenPage ? (
                              <Button
                                aria-label={openPageLabel}
                                onClick={() =>
                                  openArtifactPage({
                                    sessionId: detail.sessionId,
                                    artifactId: detail.id,
                                    revisionNumber:
                                      activeRevision.revisionNumber,
                                    ...(mode === "source" ? { mode } : {}),
                                  })
                                }
                                size="xs"
                                title={openPageLabel}
                                type="button"
                                variant="ghost"
                              >
                                <Maximize2Icon className="size-3.5" />
                                {openPageLabel}
                              </Button>
                            ) : null}
                            <Button
                              onClick={() => {
                                void navigate({
                                  params: { sessionId: detail.sessionId },
                                  to: "/sessions/$sessionId",
                                });
                              }}
                              size="xs"
                              type="button"
                              variant="outline"
                            >
                              <ArrowUpRightIcon className="size-3.5" />
                              {t("artifacts.openSession")}
                            </Button>
                            <Button
                              disabled={continueMutation.isPending}
                              onClick={() =>
                                continueMutation.mutate({
                                  sourceArtifactId: detail.id,
                                  sourceRevisionId: activeRevision.id,
                                })
                              }
                              size="xs"
                              type="button"
                              variant="default"
                            >
                              <PlayIcon className="size-3.5" />
                              {t("artifacts.continueInNewSession")}
                            </Button>
                          </>
                        )}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
