import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  DEFAULT_BOT_ID,
  MEMORY_PINNED_FILE,
  MEMORY_SCOPES,
} from "@workspace/agent-client";
import type {
  MemoryDreamRun,
  MemoryFileEntry,
  MemoryScope,
  MemoryState,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import type { ModelRef } from "@workspace/shared/model";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Spinner } from "@workspace/ui/components/spinner";
import { Switch } from "@workspace/ui/components/switch";
import { Textarea } from "@workspace/ui/components/textarea";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowRightLeftIcon,
  DownloadIcon,
  FileTextIcon,
  PinIcon,
  PlusIcon,
  SparklesIcon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { flattenModels, parseModelRef } from "@workspace/ui/lib/models";
import type { ModelOption } from "@workspace/ui/lib/models";
import { client } from "@workspace/ui/lib/orpc";
import type { TFunction } from "i18next";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingGroupHeader,
  SettingGroupTitle,
  SettingItem,
  SettingItemActions,
  SettingItemContent,
  SettingItemTitle,
  SettingSeparator,
} from "./setting-frame";

const AUTO_MODEL_VALUE = "__auto_memory_model__";

function runStatusLabel(
  status: MemoryDreamRun["status"],
  t: TFunction
): string {
  switch (status) {
    case "running": {
      return t("settings.memory.status.running");
    }
    case "done": {
      return t("settings.memory.status.done");
    }
    case "skipped": {
      return t("settings.memory.status.skipped");
    }
    case "failed": {
      return t("settings.memory.status.failed");
    }
    default: {
      return status;
    }
  }
}

function triggerLabel(
  trigger: MemoryDreamRun["trigger"],
  t: TFunction
): string {
  switch (trigger) {
    case "idle": {
      return t("settings.memory.triggers.idle");
    }
    case "pre_compact": {
      return t("settings.memory.triggers.pre_compact");
    }
    case "manual": {
      return t("settings.memory.triggers.manual");
    }
    default: {
      return trigger;
    }
  }
}

export type MemorySettingsViewProps = {
  readonly memoryEnabled: boolean;
  readonly memoryAutoDream: boolean;
  readonly memoryModel: ModelRef | null;
  readonly models: readonly ModelOption[];
  readonly updatingSettings: boolean;
  readonly scope: MemoryScope;
  readonly scopeId: string;
  readonly bots: readonly { readonly id: string; readonly name: string }[];
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly tab: "notes" | "history";
  readonly files: readonly MemoryFileEntry[];
  readonly runs: readonly MemoryDreamRun[];
  readonly activePath: string | null;
  readonly draft: string;
  readonly dirty: boolean;
  readonly newPath: string;
  readonly dreamBusy: boolean;
  readonly exporting: boolean;
  readonly saving: boolean;
  readonly loadingFiles: boolean;
  readonly loadingFile: boolean;
  readonly moveTargetScope: MemoryScope;
  readonly moveTargetScopeId: string;
  onToggleEnabled: (enabled: boolean) => void;
  onToggleAutoDream: (enabled: boolean) => void;
  onChangeMemoryModel: (model: ModelRef | null) => void;
  onChangeScope: (scope: MemoryScope, scopeId?: string) => void;
  onChangeTab: (tab: "notes" | "history") => void;
  onOpenFile: (path: string) => void;
  onChangeDraft: (text: string) => void;
  onChangeNewPath: (path: string) => void;
  onCreate: (path: string) => void;
  onSave: () => void;
  onDelete: (path: string) => void;
  onChangeMoveTarget: (scope: MemoryScope, scopeId: string) => void;
  onMoveFile: () => void;
  onDreamNow: () => void;
  onExportMarkdown: () => void;
};

/**
 * Pure presentation view for `/settings/memory`.
 *
 * Manages three scopes (`operator`, `bot`, `project`), highlights
 * `PINNED.md` (Dream-protected, operator-editable), and shows Dreaming runs.
 */
export const MemorySettingsView = ({
  memoryEnabled,
  memoryAutoDream,
  memoryModel,
  models,
  updatingSettings,
  scope,
  scopeId,
  bots,
  projects,
  tab,
  files,
  runs,
  activePath,
  draft,
  dirty,
  newPath,
  dreamBusy,
  exporting,
  saving,
  loadingFiles,
  loadingFile,
  moveTargetScope,
  moveTargetScopeId,
  onToggleEnabled,
  onToggleAutoDream,
  onChangeMemoryModel,
  onChangeScope,
  onChangeTab,
  onOpenFile,
  onChangeDraft,
  onChangeNewPath,
  onCreate,
  onSave,
  onDelete,
  onChangeMoveTarget,
  onMoveFile,
  onDreamNow,
  onExportMarkdown,
}: MemorySettingsViewProps) => {
  const { t } = useTranslation();
  const modelItems = [
    {
      label: t("settings.memory.modelAuto"),
      value: AUTO_MODEL_VALUE,
    },
    ...models.map((option) => ({
      label: `${option.providerName} · ${option.name}`,
      value: JSON.stringify(option.ref),
    })),
  ];
  const currentModelValue = memoryModel
    ? JSON.stringify(memoryModel)
    : AUTO_MODEL_VALUE;
  const modelSelectionValid = modelItems.some(
    (item) => item.value === currentModelValue
  );

  const scopeMissingTarget =
    (scope === "bot" && bots.length === 0) ||
    (scope === "project" && projects.length === 0);

  const moveTargetOptions =
    moveTargetScope === "bot"
      ? bots
      : moveTargetScope === "project"
        ? projects
        : [];
  const canMove =
    activePath !== null &&
    !saving &&
    (moveTargetScope === "operator" || moveTargetScopeId.length > 0) &&
    !(moveTargetScope === scope && moveTargetScopeId === scopeId);

  return (
    <div className="mx-auto flex w-2xl flex-col gap-6 pb-12">
      <div>
        <SettingGroupHeader>
          <SettingGroupTitle>{t("settings.memory.title")}</SettingGroupTitle>
          <div className="ml-auto flex items-center gap-2">
            <Button
              disabled={exporting}
              onClick={onExportMarkdown}
              size="sm"
              variant="outline"
            >
              {exporting ? <Spinner /> : <DownloadIcon className="size-4" />}
              {t("settings.memory.export")}
            </Button>
            <Button
              disabled={dreamBusy || !memoryEnabled || scopeMissingTarget}
              onClick={onDreamNow}
              size="sm"
            >
              {dreamBusy ? <Spinner /> : <SparklesIcon className="size-4" />}
              {t("settings.memory.dreamNow")}
            </Button>
          </div>
        </SettingGroupHeader>

        <SettingGroup>
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("settings.memory.enabled")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <Switch
                aria-label={t("settings.memory.enabled")}
                checked={memoryEnabled}
                disabled={updatingSettings}
                onCheckedChange={onToggleEnabled}
              />
            </SettingItemActions>
          </SettingItem>
          <SettingSeparator />
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>
                {t("settings.memory.autoDream")}
              </SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <Switch
                aria-label={t("settings.memory.autoDream")}
                checked={memoryAutoDream}
                disabled={updatingSettings || !memoryEnabled}
                onCheckedChange={onToggleAutoDream}
              />
            </SettingItemActions>
          </SettingItem>
          <SettingSeparator />
          <SettingItem variant="muted">
            <SettingItemContent>
              <SettingItemTitle>{t("settings.memory.model")}</SettingItemTitle>
            </SettingItemContent>
            <SettingItemActions>
              <Select
                disabled={updatingSettings || !memoryEnabled}
                items={modelItems}
                onValueChange={(nextValue) => {
                  if (!nextValue) {
                    return;
                  }
                  onChangeMemoryModel(parseModelRef(nextValue) ?? null);
                }}
                value={
                  modelSelectionValid ? currentModelValue : AUTO_MODEL_VALUE
                }
              >
                <SelectTrigger className="w-56 border-none shadow-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent alignItemWithTrigger>
                  <SelectGroup>
                    {modelItems.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </SettingItemActions>
          </SettingItem>
        </SettingGroup>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          aria-label={t("settings.memory.scopeLabel")}
          className="inline-flex rounded-lg border border-border bg-muted p-0.5"
          role="tablist"
        >
          {MEMORY_SCOPES.map((candidate) => (
            <Button
              aria-selected={scope === candidate}
              key={candidate}
              onClick={() => {
                onChangeScope(candidate);
              }}
              role="tab"
              size="sm"
              tabIndex={0}
              variant={scope === candidate ? "secondary" : "ghost"}
            >
              {t(`settings.memory.scopes.${candidate}`)}
            </Button>
          ))}
        </div>

        {scope === "bot" && bots.length > 0 ? (
          <Select
            items={bots.map((bot) => ({ label: bot.name, value: bot.id }))}
            onValueChange={(nextId) => {
              if (nextId) {
                onChangeScope("bot", nextId);
              }
            }}
            value={scopeId}
          >
            <SelectTrigger
              aria-label={t("settings.memory.target")}
              className="w-52"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger>
              <SelectGroup>
                {bots.map((bot) => (
                  <SelectItem key={bot.id} value={bot.id}>
                    {bot.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : null}

        {scope === "project" && projects.length > 0 ? (
          <Select
            items={projects.map((project) => ({
              label: project.name,
              value: project.id,
            }))}
            onValueChange={(nextId) => {
              if (nextId) {
                onChangeScope("project", nextId);
              }
            }}
            value={scopeId}
          >
            <SelectTrigger
              aria-label={t("settings.memory.target")}
              className="w-52"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger>
              <SelectGroup>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        ) : null}

        <div className="inline-flex rounded-lg border border-border bg-muted p-0.5">
          <Button
            onClick={() => {
              onChangeTab("notes");
            }}
            size="sm"
            variant={tab === "notes" ? "secondary" : "ghost"}
          >
            {t("settings.memory.tabs.notes")}
          </Button>
          <Button
            onClick={() => {
              onChangeTab("history");
            }}
            size="sm"
            variant={tab === "history" ? "secondary" : "ghost"}
          >
            {t("settings.memory.tabs.history")}
          </Button>
        </div>
      </div>

      {scopeMissingTarget ? (
        <SettingGroup>
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {t("settings.memory.noProjectSelected")}
          </div>
        </SettingGroup>
      ) : tab === "notes" ? (
        <>
          <SettingGroup>
            {loadingFiles ? (
              <div className="flex h-16 items-center justify-center">
                <Spinner />
              </div>
            ) : files.length === 0 ? (
              <div className="flex h-16 items-center justify-center text-muted-foreground text-sm">
                {t("settings.memory.emptyNotes")}
              </div>
            ) : (
              files.map((file, index) => (
                <React.Fragment key={file.path}>
                  {index > 0 ? <SettingSeparator /> : null}
                  <SettingItem variant="muted">
                    <SettingItemContent className="min-w-0">
                      <SettingItemTitle>
                        {file.path === MEMORY_PINNED_FILE ? (
                          <PinIcon className="size-4 text-primary" />
                        ) : (
                          <FileTextIcon className="size-4" />
                        )}
                        <span className="truncate font-mono text-sm">
                          {file.path}
                        </span>
                        {file.path === MEMORY_PINNED_FILE ? (
                          <Badge variant="secondary">
                            {t("settings.memory.pinnedBadge")}
                          </Badge>
                        ) : null}
                      </SettingItemTitle>
                    </SettingItemContent>
                    <Button
                      aria-label={t("settings.memory.open")}
                      disabled={saving || activePath === file.path}
                      onClick={() => {
                        onOpenFile(file.path);
                      }}
                      size="sm"
                      variant={activePath === file.path ? "secondary" : "ghost"}
                    >
                      {t("settings.memory.open")}
                    </Button>
                  </SettingItem>
                </React.Fragment>
              ))
            )}
            <SettingSeparator />
            <SettingItem variant="muted">
              <SettingItemContent>
                <Input
                  aria-label={t("settings.memory.newPath")}
                  onChange={(event) => {
                    onChangeNewPath(event.currentTarget.value);
                  }}
                  placeholder={t("settings.memory.newPathPlaceholder")}
                  value={newPath}
                />
              </SettingItemContent>
              <Button
                disabled={newPath.trim().length === 0 || saving}
                onClick={() => {
                  onCreate(newPath.trim());
                }}
                size="sm"
                variant="ghost"
              >
                <PlusIcon className="size-4" />
                {t("settings.memory.create")}
              </Button>
            </SettingItem>
          </SettingGroup>

          {activePath === null ? null : (
            <SettingGroup>
              <SettingItem variant="muted">
                <SettingItemContent aria-busy={loadingFile}>
                  {loadingFile ? (
                    <Spinner />
                  ) : (
                    <Textarea
                      aria-label={activePath}
                      className="min-h-80 font-mono text-sm"
                      onChange={(event) => {
                        onChangeDraft(event.currentTarget.value);
                      }}
                      value={draft}
                    />
                  )}
                </SettingItemContent>
              </SettingItem>
              <SettingSeparator />
              <SettingItem variant="muted">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    items={MEMORY_SCOPES.map((candidate) => ({
                      label: t(`settings.memory.scopes.${candidate}`),
                      value: candidate,
                    }))}
                    onValueChange={(nextScope) => {
                      if (
                        nextScope === "operator" ||
                        nextScope === "bot" ||
                        nextScope === "project"
                      ) {
                        const fallbackId =
                          nextScope === "operator"
                            ? "operator"
                            : nextScope === "bot"
                              ? (bots[0]?.id ?? "")
                              : (projects[0]?.id ?? "");
                        onChangeMoveTarget(nextScope, fallbackId);
                      }
                    }}
                    value={moveTargetScope}
                  >
                    <SelectTrigger
                      aria-label={t("settings.memory.moveToScope")}
                      className="w-32"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger>
                      <SelectGroup>
                        {MEMORY_SCOPES.map((candidate) => (
                          <SelectItem key={candidate} value={candidate}>
                            {t(`settings.memory.scopes.${candidate}`)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  {moveTargetScope !== "operator" &&
                  moveTargetOptions.length > 0 ? (
                    <Select
                      items={moveTargetOptions.map((item) => ({
                        label: item.name,
                        value: item.id,
                      }))}
                      onValueChange={(nextId) => {
                        if (nextId) {
                          onChangeMoveTarget(moveTargetScope, nextId);
                        }
                      }}
                      value={moveTargetScopeId}
                    >
                      <SelectTrigger
                        aria-label={t("settings.memory.moveToTarget")}
                        className="w-40"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent alignItemWithTrigger>
                        <SelectGroup>
                          {moveTargetOptions.map((item) => (
                            <SelectItem key={item.id} value={item.id}>
                              {item.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  ) : null}

                  <Button
                    disabled={!canMove}
                    onClick={onMoveFile}
                    size="sm"
                    variant="outline"
                  >
                    <ArrowRightLeftIcon className="size-4" />
                    {t("settings.memory.move")}
                  </Button>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    disabled={!dirty || saving}
                    onClick={onSave}
                    size="sm"
                  >
                    {t("settings.memory.save")}
                  </Button>
                  <Button
                    aria-label={t("settings.memory.delete")}
                    disabled={saving}
                    onClick={() => {
                      onDelete(activePath);
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                </div>
              </SettingItem>
            </SettingGroup>
          )}
        </>
      ) : (
        <SettingGroup>
          {runs.length === 0 ? (
            <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
              {t("settings.memory.emptyHistory")}
            </div>
          ) : (
            runs.map((run, index) => (
              <React.Fragment key={run.id}>
                {index > 0 ? <SettingSeparator /> : null}
                <SettingItem variant="muted">
                  <SettingItemContent className="min-w-0">
                    <SettingItemTitle>
                      {new Date(run.startedAt).toLocaleString()}
                      <Badge variant="secondary">
                        {runStatusLabel(run.status, t)}
                      </Badge>
                      <Badge variant="outline">
                        {triggerLabel(run.trigger, t)}
                      </Badge>
                    </SettingItemTitle>
                    <p className="text-muted-foreground text-xs tabular-nums">
                      {t("settings.memory.runStats", {
                        files: run.changedFiles.length,
                        tokens: run.usage?.totalTokens ?? 0,
                      })}
                    </p>
                    {run.summary ? (
                      <p className="text-muted-foreground text-xs">
                        {run.summary}
                      </p>
                    ) : null}
                    {run.changedFiles.length > 0 ? (
                      <p className="truncate font-mono text-muted-foreground text-xs">
                        {run.changedFiles.join(", ")}
                      </p>
                    ) : null}
                    {run.error ? (
                      <p className="text-destructive text-xs">{run.error}</p>
                    ) : null}
                  </SettingItemContent>
                </SettingItem>
              </React.Fragment>
            ))
          )}
        </SettingGroup>
      )}
    </div>
  );
};

export type MemorySettingsProps = {
  readonly initialScope?: MemoryScope;
  readonly initialId?: string;
};

/** Global `/settings/memory` container bound to `client.setting` and `client.memory`. */
export function MemorySettings({
  initialScope,
  initialId,
}: MemorySettingsProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [scope, setScope] = React.useState<MemoryScope>(
    initialScope ?? "operator"
  );
  const [selectedBotId, setSelectedBotId] = React.useState<string>(
    initialScope === "bot" && initialId ? initialId : DEFAULT_BOT_ID
  );
  const [selectedProjectId, setSelectedProjectId] = React.useState<string>(
    initialScope === "project" && initialId ? initialId : ""
  );
  const [tab, setTab] = React.useState<"notes" | "history">("notes");
  const [selectedPath, setSelectedPath] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState("");
  const [dirty, setDirty] = React.useState(false);
  const [newPath, setNewPath] = React.useState("");
  const [moveTargetScope, setMoveTargetScope] =
    React.useState<MemoryScope>("operator");
  const [moveTargetScopeId, setMoveTargetScopeId] =
    React.useState<string>("operator");
  const [exporting, setExporting] = React.useState(false);

  React.useEffect(() => {
    if (initialScope !== undefined) {
      setScope(initialScope);
      if (initialScope === "bot" && initialId) {
        setSelectedBotId(initialId);
      }
      if (initialScope === "project" && initialId) {
        setSelectedProjectId(initialId);
      }
      setSelectedPath(null);
      setDirty(false);
    }
  }, [initialId, initialScope]);

  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => await client.setting.get(),
  });
  const botsQuery = useQuery({
    queryKey: ["list_bots"],
    queryFn: async () => await client.bot.list(),
  });
  const projectsQuery = useQuery({
    queryKey: ["list_projects"],
    queryFn: async () => await client.project.list(),
  });

  const bots = botsQuery.data?.bots ?? [];
  const projects = React.useMemo(
    () => projectsQuery.data?.projects ?? [],
    [projectsQuery.data?.projects]
  );

  React.useEffect(() => {
    if (
      scope === "project" &&
      selectedProjectId.length === 0 &&
      projects[0] !== undefined
    ) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, scope, selectedProjectId.length]);

  const activeScopeId =
    scope === "operator"
      ? "operator"
      : scope === "bot"
        ? selectedBotId
        : selectedProjectId;
  const scopeReady = scope === "operator" || activeScopeId.length > 0;

  const stateQuery = useQuery({
    queryKey: ["memory-state", scope, activeScopeId],
    enabled: scopeReady,
    queryFn: async () =>
      await client.memory.state({
        scope,
        ...(scope === "operator" ? {} : { scopeId: activeScopeId }),
      }),
    refetchInterval: (query) =>
      query.state.data?.latestDream?.status === "running" ? 1500 : false,
  });

  const runsQuery = useQuery({
    queryKey: ["memory-runs", scope, activeScopeId],
    enabled: scopeReady,
    queryFn: async () =>
      await client.memory.listRuns({
        scope,
        ...(scope === "operator" ? {} : { scopeId: activeScopeId }),
        limit: 20,
      }),
  });

  const files = stateQuery.data?.files ?? [];
  const activePath = selectedPath ?? files[0]?.path ?? null;

  const fileQuery = useQuery({
    queryKey: ["memory-file", scope, activeScopeId, activePath],
    enabled: scopeReady && activePath !== null,
    queryFn: async () =>
      await client.memory.readFile({
        scope,
        ...(scope === "operator" ? {} : { scopeId: activeScopeId }),
        path: activePath ?? "",
      }),
  });

  React.useEffect(() => {
    if (fileQuery.data === undefined) {
      return;
    }
    setDraft(fileQuery.data.content);
    setDirty(false);
  }, [fileQuery.data]);

  const refreshMemory = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["memory-state", scope, activeScopeId],
      }),
      queryClient.invalidateQueries({
        queryKey: ["memory-file", scope, activeScopeId, activePath],
      }),
      queryClient.invalidateQueries({ queryKey: ["memory-runs"] }),
    ]);
  };

  const removeCachedFile = (path: string): void => {
    queryClient.setQueryData<MemoryState>(
      ["memory-state", scope, activeScopeId],
      (current) =>
        current === undefined
          ? current
          : {
              ...current,
              files: current.files.filter((file) => file.path !== path),
            }
    );
  };

  const refreshScope = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["memory-state", scope, activeScopeId],
      }),
      queryClient.invalidateQueries({ queryKey: ["memory-runs"] }),
    ]);
  };

  const reportError = (error: unknown): void => {
    toast.error(t("requestFailed"), {
      description: getErrorMessage(error),
    });
  };

  const settingsMutation = useMutation({
    mutationFn: async (patch: {
      memoryEnabled?: boolean;
      memoryAutoDream?: boolean;
      memoryModel?: ModelRef | null;
    }) => await client.setting.update(patch),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: reportError,
  });

  const saveMutation = useMutation({
    mutationFn: async () =>
      await client.memory.writeFile({
        scope,
        ...(scope === "operator" ? {} : { scopeId: activeScopeId }),
        path: activePath ?? "",
        content: draft,
      }),
    onSuccess: async () => {
      setDirty(false);
      await refreshMemory();
    },
    onError: reportError,
  });

  const createMutation = useMutation({
    mutationFn: async (path: string) =>
      await client.memory.writeFile({
        scope,
        ...(scope === "operator" ? {} : { scopeId: activeScopeId }),
        path,
        content: "",
        createOnly: true,
      }),
    onSuccess: async (created) => {
      setNewPath("");
      setSelectedPath(created.path);
      await refreshMemory();
    },
    onError: reportError,
  });

  const deleteMutation = useMutation({
    mutationFn: async (path: string) =>
      await client.memory.deleteFile({
        scope,
        ...(scope === "operator" ? {} : { scopeId: activeScopeId }),
        path,
      }),
    onSuccess: async (_result, path) => {
      removeCachedFile(path);
      setSelectedPath(null);
      setDirty(false);
      await refreshScope();
    },
    onError: reportError,
  });

  const moveMutation = useMutation({
    mutationFn: async () =>
      await client.memory.moveFile({
        fromScope: scope,
        ...(scope === "operator" ? {} : { fromScopeId: activeScopeId }),
        fromPath: activePath ?? "",
        toScope: moveTargetScope,
        ...(moveTargetScope === "operator"
          ? {}
          : { toScopeId: moveTargetScopeId }),
      }),
    onSuccess: async (moved) => {
      removeCachedFile(moved.fromPath);
      setSelectedPath(null);
      setDirty(false);
      await Promise.all([
        refreshScope(),
        queryClient.invalidateQueries({
          queryKey: ["memory-state", moved.toScope, moved.toScopeId],
        }),
        queryClient.invalidateQueries({
          queryKey: ["memory-file", moved.toScope, moved.toScopeId],
        }),
      ]);
    },
    onError: reportError,
  });

  const dreamMutation = useMutation({
    mutationFn: async () =>
      await client.memory.dream({
        scope,
        ...(scope === "operator" ? {} : { scopeId: activeScopeId }),
      }),
    onSuccess: async () => {
      await refreshMemory();
    },
    onError: reportError,
  });

  const handleChangeScope = (
    nextScope: MemoryScope,
    nextScopeId?: string
  ): void => {
    setScope(nextScope);
    setSelectedPath(null);
    setDirty(false);

    let resolvedId = nextScopeId;
    if (nextScope === "bot") {
      resolvedId =
        nextScopeId ?? selectedBotId ?? bots[0]?.id ?? DEFAULT_BOT_ID;
      setSelectedBotId(resolvedId);
    } else if (nextScope === "project") {
      resolvedId = nextScopeId ?? (selectedProjectId || projects[0]?.id || "");
      setSelectedProjectId(resolvedId);
    } else {
      resolvedId = undefined;
    }

    void navigate({
      to: "/settings/memory",
      search:
        nextScope === "operator"
          ? {}
          : {
              scope: nextScope,
              ...(resolvedId ? { id: resolvedId } : {}),
            },
      replace: true,
    });
  };

  const handleExportMarkdown = async (): Promise<void> => {
    setExporting(true);
    try {
      const { markdown } = await client.memory.exportMarkdown({});
      const blob = new Blob([markdown], {
        type: "text/markdown;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "aify-memory-export.md";
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      reportError(error);
    } finally {
      setExporting(false);
    }
  };

  const settings = settingsQuery.data;
  const activeModels = flattenModels(settings?.providers ?? []);

  return (
    <MemorySettingsView
      activePath={activePath}
      bots={bots}
      dirty={dirty}
      draft={draft}
      dreamBusy={
        dreamMutation.isPending ||
        stateQuery.data?.latestDream?.status === "running"
      }
      exporting={exporting}
      files={files}
      loadingFile={fileQuery.isLoading}
      loadingFiles={stateQuery.isLoading}
      memoryAutoDream={settings?.memoryAutoDream ?? true}
      memoryEnabled={settings?.memoryEnabled ?? true}
      memoryModel={settings?.memoryModel ?? null}
      models={activeModels}
      moveTargetScope={moveTargetScope}
      moveTargetScopeId={moveTargetScopeId}
      newPath={newPath}
      onChangeDraft={(text) => {
        setDraft(text);
        setDirty(true);
      }}
      onChangeMemoryModel={(model) => {
        settingsMutation.mutate({ memoryModel: model });
      }}
      onChangeMoveTarget={(nextTargetScope, nextTargetScopeId) => {
        setMoveTargetScope(nextTargetScope);
        setMoveTargetScopeId(nextTargetScopeId);
      }}
      onChangeNewPath={setNewPath}
      onChangeScope={handleChangeScope}
      onChangeTab={setTab}
      onCreate={(path) => {
        createMutation.mutate(path);
      }}
      onDelete={(path) => {
        deleteMutation.mutate(path);
      }}
      onDreamNow={() => {
        dreamMutation.mutate();
      }}
      onExportMarkdown={() => {
        void handleExportMarkdown();
      }}
      onMoveFile={() => {
        moveMutation.mutate();
      }}
      onOpenFile={(path) => {
        setSelectedPath(path);
      }}
      onSave={() => {
        saveMutation.mutate();
      }}
      onToggleAutoDream={(enabled) => {
        settingsMutation.mutate({ memoryAutoDream: enabled });
      }}
      onToggleEnabled={(enabled) => {
        settingsMutation.mutate({ memoryEnabled: enabled });
      }}
      projects={projects}
      runs={runsQuery.data?.runs ?? stateQuery.data?.dreams ?? []}
      saving={
        saveMutation.isPending ||
        createMutation.isPending ||
        deleteMutation.isPending ||
        moveMutation.isPending
      }
      scope={scope}
      scopeId={activeScopeId}
      tab={tab}
      updatingSettings={settingsMutation.isPending}
    />
  );
}
