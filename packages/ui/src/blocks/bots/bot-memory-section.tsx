import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import { Spinner } from "@workspace/ui/components/spinner";
import { Textarea } from "@workspace/ui/components/textarea";
import { toastManager } from "@workspace/ui/components/toast";
import { client } from "@workspace/ui/lib/orpc";
import { FileTextIcon, PlusIcon, SparklesIcon, Trash2Icon } from "lucide-react";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingGroupHeader,
  SettingGroupTitle,
  SettingItem,
  SettingItemContent,
  SettingItemDescription,
  SettingItemTitle,
  SettingSeparator,
} from "../settings/setting-frame";
import { useBotSettings } from "./bot-settings-context";

export function BotMemorySection() {
  const { bot } = useBotSettings();
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const [selectedPath, setSelectedPath] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState("");
  const [dirty, setDirty] = React.useState(false);
  const [newPath, setNewPath] = React.useState("");

  const stateQuery = useQuery({
    queryKey: ["bot-memory", bot.id],
    queryFn: async () => await client.bot.memoryState({ botId: bot.id }),
    refetchInterval: (query) =>
      query.state.data?.latestConsolidation?.status === "running"
        ? 1500
        : false,
  });

  const files = stateQuery.data?.files ?? [];
  const latest = stateQuery.data?.latestConsolidation ?? null;
  const consolidations = stateQuery.data?.consolidations ?? [];
  const activePath = selectedPath ?? files[0]?.path ?? null;

  const fileQuery = useQuery({
    queryKey: ["bot-memory-file", bot.id, activePath],
    enabled: activePath !== null,
    queryFn: async () =>
      await client.bot.memoryFile({ botId: bot.id, path: activePath ?? "" }),
  });

  React.useEffect(() => {
    if (fileQuery.data === undefined) {
      return;
    }
    setDraft(fileQuery.data.content);
    setDirty(false);
  }, [fileQuery.data]);

  const refresh = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["bot-memory", bot.id] }),
      queryClient.invalidateQueries({
        queryKey: ["bot-memory-file", bot.id, activePath],
      }),
    ]);
  };

  const saveMutation = useMutation({
    mutationFn: async () =>
      await client.bot.writeMemoryFile({
        botId: bot.id,
        path: activePath ?? "",
        content: draft,
      }),
    onSuccess: async () => {
      setDirty(false);
      await refresh();
    },
    onError: (error) => {
      toastManager.add({
        title: t("requestFailed"),
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const createMutation = useMutation({
    mutationFn: async (path: string) =>
      await client.bot.writeMemoryFile({ botId: bot.id, path, content: "" }),
    onSuccess: async (created) => {
      setNewPath("");
      setSelectedPath(created.path);
      await refresh();
    },
    onError: (error) => {
      toastManager.add({
        title: t("requestFailed"),
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (path: string) =>
      await client.bot.deleteMemoryFile({ botId: bot.id, path }),
    onSuccess: async () => {
      setSelectedPath(null);
      setDirty(false);
      await refresh();
    },
    onError: (error) => {
      toastManager.add({
        title: t("requestFailed"),
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const consolidateMutation = useMutation({
    mutationFn: async () =>
      await client.bot.consolidateMemory({ botId: bot.id }),
    onSuccess: async () => {
      await refresh();
    },
    onError: (error) => {
      toastManager.add({
        title: t("requestFailed"),
        description: getErrorMessage(error),
        type: "error",
      });
    },
  });

  const busy = consolidateMutation.isPending || latest?.status === "running";
  const saving =
    saveMutation.isPending ||
    createMutation.isPending ||
    deleteMutation.isPending;

  return (
    <div className="mx-auto flex w-2xl flex-col gap-6">
      <div>
        <SettingGroupHeader>
          <SettingGroupTitle>{t("bots.sections.memory")}</SettingGroupTitle>
        </SettingGroupHeader>

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>{t("bots.memory.title")}</SettingItemTitle>
              <SettingItemDescription>
                {t("bots.memory.description")}
              </SettingItemDescription>
            </SettingItemContent>
          </SettingItem>
        </SettingGroup>
      </div>

      <div>
        <SettingGroupHeader>
          <SettingGroupTitle>{t("bots.memory.filesTitle")}</SettingGroupTitle>
        </SettingGroupHeader>

        <SettingGroup>
          {stateQuery.isPending ? (
            <div className="flex h-16 items-center justify-center">
              <Spinner />
            </div>
          ) : files.length === 0 ? (
            <div className="flex h-16 items-center justify-center text-muted-foreground text-sm">
              {t("bots.memory.empty")}
            </div>
          ) : (
            files.map((file, index) => (
              <React.Fragment key={file.path}>
                {index > 0 ? <SettingSeparator /> : null}
                <SettingItem variant="muted">
                  <SettingItemContent className="min-w-0">
                    <SettingItemTitle>
                      <FileTextIcon className="size-4" />
                      {file.path}
                    </SettingItemTitle>
                  </SettingItemContent>
                  <Button
                    aria-label={t("bots.memory.open")}
                    disabled={saving || activePath === file.path}
                    onClick={() => {
                      setSelectedPath(file.path);
                    }}
                    size="sm"
                    variant={activePath === file.path ? "secondary" : "ghost"}
                  >
                    {t("bots.memory.open")}
                  </Button>
                </SettingItem>
              </React.Fragment>
            ))
          )}

          <SettingSeparator />

          <SettingItem variant="muted">
            <SettingItemContent>
              <Input
                aria-label={t("bots.memory.newPath")}
                onChange={(event) => {
                  setNewPath(event.currentTarget.value);
                }}
                placeholder={t("bots.memory.newPathPlaceholder")}
                value={newPath}
              />
            </SettingItemContent>
            <Button
              disabled={newPath.trim().length === 0 || saving}
              onClick={() => {
                createMutation.mutate(newPath.trim());
              }}
              size="sm"
              variant="ghost"
            >
              <PlusIcon className="size-4" />
              {t("bots.memory.create")}
            </Button>
          </SettingItem>
        </SettingGroup>
      </div>

      {activePath === null ? null : (
        <div>
          <SettingGroupHeader>
            <SettingGroupTitle>{activePath}</SettingGroupTitle>
          </SettingGroupHeader>

          <SettingGroup>
            <SettingItem variant="muted">
              <SettingItemContent>
                {fileQuery.isPending ? (
                  <Spinner />
                ) : (
                  <Textarea
                    aria-label={activePath}
                    className="min-h-96 font-mono text-sm"
                    onChange={(event) => {
                      setDraft(event.currentTarget.value);
                      setDirty(true);
                    }}
                    value={draft}
                  />
                )}
              </SettingItemContent>
            </SettingItem>

            <SettingSeparator />

            <SettingItem variant="muted">
              <SettingItemContent>
                <SettingItemDescription>
                  {t("bots.memory.pathLabel", { path: activePath })}
                </SettingItemDescription>
              </SettingItemContent>
              <div className="flex items-center gap-2">
                <Button
                  disabled={!dirty || saving}
                  onClick={() => {
                    saveMutation.mutate();
                  }}
                  size="sm"
                >
                  {t("bots.memory.save")}
                </Button>
                <Button
                  aria-label={t("bots.memory.delete")}
                  disabled={saving}
                  onClick={() => {
                    deleteMutation.mutate(activePath);
                  }}
                  size="sm"
                  variant="ghost"
                >
                  <Trash2Icon className="size-4" />
                </Button>
              </div>
            </SettingItem>
          </SettingGroup>
        </div>
      )}

      <div>
        <SettingGroupHeader>
          <SettingGroupTitle>
            {t("bots.memory.consolidateTitle")}
          </SettingGroupTitle>
        </SettingGroupHeader>

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("bots.memory.consolidateDescription")}
              </SettingItemTitle>
              <SettingItemDescription>
                {t("bots.memory.consolidateHint")}
              </SettingItemDescription>
            </SettingItemContent>
            <Button
              disabled={busy}
              onClick={() => {
                consolidateMutation.mutate();
              }}
              size="sm"
            >
              {busy ? <Spinner /> : <SparklesIcon className="size-4" />}
              {t("bots.memory.consolidate")}
            </Button>
          </SettingItem>

          {consolidations.map((run) => (
            <React.Fragment key={run.id}>
              <SettingSeparator />
              <SettingItem variant="muted">
                <SettingItemContent className="min-w-0">
                  <SettingItemTitle>
                    {new Date(run.startedAt).toLocaleString()}
                    <Badge variant="secondary">
                      {run.status === "running"
                        ? t("bots.memory.status.running")
                        : run.status === "done"
                          ? t("bots.memory.status.done")
                          : t("bots.memory.status.failed")}
                    </Badge>
                  </SettingItemTitle>
                  <SettingItemDescription>
                    {t("bots.memory.latestSummary", {
                      files: run.changedFiles.length,
                      tokens: run.usage?.totalTokens ?? 0,
                    })}
                  </SettingItemDescription>
                  {run.summary === null ? null : (
                    <SettingItemDescription>
                      {run.summary}
                    </SettingItemDescription>
                  )}
                  {run.changedFiles.length === 0 ? null : (
                    <SettingItemDescription>
                      {t("bots.memory.changedFiles", {
                        files: run.changedFiles.join(", "),
                      })}
                    </SettingItemDescription>
                  )}
                  {run.error === null ? null : (
                    <SettingItemDescription>{run.error}</SettingItemDescription>
                  )}
                </SettingItemContent>
              </SettingItem>
            </React.Fragment>
          ))}
        </SettingGroup>
      </div>
    </div>
  );
}
