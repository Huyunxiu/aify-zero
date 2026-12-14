import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ARTIFACT_KINDS } from "@workspace/agent-client";
import type { ArtifactKind } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { Badge } from "@workspace/ui/components/badge";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import { isDesktopShell, openLocalPath } from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import { cn } from "@workspace/ui/lib/utils";
import {
  ArrowUpRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LayersIcon,
  PlayIcon,
  RotateCwIcon,
} from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { ArtifactKindIcon } from "../preview/artifact-kind-icon";
import {
  ArtifactPreview,
  supportsSourceToggle,
} from "../preview/artifact-preview";
import {
  artifactFileUrl,
  formatArtifactBytes,
  primaryArtifactFile,
} from "../preview/artifact-url";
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
  const [selectedArtifactId, setSelectedArtifactId] = React.useState<
    string | null
  >(null);
  const [selectedRevisionId, setSelectedRevisionId] = React.useState<
    string | null
  >(null);
  const [mode, setMode] = React.useState<"preview" | "source">("preview");
  const [reloadKey, setReloadKey] = React.useState(0);

  const portfolioQuery = useQuery({
    queryKey: ["bot-artifacts", bot.id, selectedKind, includeArchived],
    queryFn: () =>
      client.artifact.listByBot({
        botId: bot.id,
        ...(selectedKind === undefined ? {} : { kind: selectedKind }),
        includeArchived,
      }),
  });

  const items = portfolioQuery.data?.artifacts ?? [];
  const selectedItem =
    items.find((item) => item.id === selectedArtifactId) ?? items[0] ?? null;

  React.useEffect(() => {
    setSelectedRevisionId(null);
    setMode("preview");
  }, [selectedItem?.id]);

  const detailQuery = useQuery({
    queryKey: ["artifact-detail", selectedItem?.id],
    queryFn: () => client.artifact.get({ artifactId: selectedItem?.id ?? "" }),
    enabled: selectedItem !== null,
  });

  const detail = detailQuery.data;
  const revisions = detail?.revisions ?? [];
  const activeRevision =
    revisions.find((rev) => rev.id === selectedRevisionId) ??
    revisions.at(-1) ??
    detail?.currentRevision;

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

  const primaryFile =
    activeRevision !== undefined
      ? primaryArtifactFile(activeRevision.files, activeRevision.entryPath)
      : undefined;
  const downloadHref =
    selectedItem && activeRevision && primaryFile
      ? artifactFileUrl(
          selectedItem.sessionId,
          activeRevision.id,
          primaryFile.relativePath,
          { download: true }
        )
      : undefined;
  const localEntryPath =
    activeRevision !== undefined
      ? detail?.localEntryPaths[activeRevision.id]
      : undefined;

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
        <label className="flex items-center gap-2 text-muted-foreground text-xs">
          <span>{t("artifacts.showArchived")}</span>
          <Switch
            aria-label={t("artifacts.showArchived")}
            checked={includeArchived}
            onCheckedChange={(checked) => setIncludeArchived(checked)}
          />
        </label>
      </div>

      {portfolioQuery.isPending ? (
        <Hint>{t("artifacts.loading")}</Hint>
      ) : items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-border bg-card p-10 text-center">
          <LayersIcon className="size-8 text-muted-foreground" />
          <p className="font-medium text-foreground text-sm">
            {t("artifacts.botEmpty")}
          </p>
          <p className="max-w-sm text-muted-foreground text-xs">
            {t("artifacts.botEmptyHint")}
          </p>
        </div>
      ) : (
        <div className="grid min-h-[480px] flex-1 grid-cols-1 gap-4 overflow-hidden md:grid-cols-[280px_1fr]">
          <div className="flex flex-col gap-1 overflow-y-auto rounded-xl border border-border bg-card p-2">
            {items.map((item) => {
              const isSelected = item.id === selectedItem?.id;
              return (
                <button
                  className={cn(
                    "flex w-full cursor-pointer flex-col gap-1 rounded-lg px-3 py-2 text-left transition-colors",
                    isSelected
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-accent/50"
                  )}
                  key={item.id}
                  onClick={() => setSelectedArtifactId(item.id)}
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

          <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
            {selectedItem && detail && activeRevision ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {revisions.map((rev) => (
                      <Button
                        key={rev.id}
                        onClick={() => setSelectedRevisionId(rev.id)}
                        size="xs"
                        type="button"
                        variant={
                          rev.id === activeRevision.id ? "secondary" : "ghost"
                        }
                      >
                        v{rev.revisionNumber}
                      </Button>
                    ))}
                    <span className="ml-1 text-muted-foreground text-xs">
                      {formatArtifactBytes(activeRevision.totalBytes)}
                    </span>
                    {supportsSourceToggle(detail.kind) ? (
                      <div className="flex items-center gap-1 border-l pl-2">
                        <Button
                          onClick={() => setMode("preview")}
                          size="xs"
                          type="button"
                          variant={mode === "preview" ? "secondary" : "ghost"}
                        >
                          {t("artifacts.modePreview")}
                        </Button>
                        <Button
                          onClick={() => setMode("source")}
                          size="xs"
                          type="button"
                          variant={mode === "source" ? "secondary" : "ghost"}
                        >
                          {t("artifacts.modeSource")}
                        </Button>
                      </div>
                    ) : null}
                    {detail.kind === "html" && mode === "preview" ? (
                      <Button
                        aria-label={t("artifacts.reload")}
                        onClick={() => setReloadKey((k) => k + 1)}
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                      >
                        <RotateCwIcon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {downloadHref ? (
                      <a
                        aria-label={t("artifacts.download")}
                        className={buttonVariants({
                          size: "xs",
                          variant: "ghost",
                        })}
                        download={primaryFile?.relativePath ?? detail.title}
                        href={downloadHref}
                        title={t("artifacts.download")}
                      >
                        <DownloadIcon className="size-3.5" />
                        {t("artifacts.download")}
                      </a>
                    ) : null}
                    {isDesktopShell && localEntryPath ? (
                      <Button
                        onClick={() => {
                          void openLocalPath(localEntryPath);
                        }}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        <ExternalLinkIcon className="size-3.5" />
                        {t("artifacts.openExternal")}
                      </Button>
                    ) : null}
                    <Button
                      onClick={() => {
                        void navigate({
                          params: { sessionId: selectedItem.sessionId },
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
                          sourceArtifactId: selectedItem.id,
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
                  </div>
                </div>
                <div className="min-h-0 flex-1">
                  <ArtifactPreview
                    buildFileUrl={(relPath, opts) =>
                      artifactFileUrl(
                        selectedItem.sessionId,
                        activeRevision.id,
                        relPath,
                        opts
                      )
                    }
                    description={activeRevision.description}
                    entryPath={activeRevision.entryPath}
                    fileCount={activeRevision.fileCount}
                    files={activeRevision.files}
                    kind={detail.kind}
                    localEntryPath={localEntryPath}
                    mode={mode}
                    reloadKey={reloadKey}
                    title={detail.title}
                    totalBytes={activeRevision.totalBytes}
                  />
                </div>
              </>
            ) : (
              <Hint>{t("artifacts.loading")}</Hint>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
