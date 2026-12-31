import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import type {
  RegistryAdapterKind,
  RegistryItemKind,
  RegistryItemRef,
  RegistryItemSummary,
  RequestedPin,
} from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Switch } from "@workspace/ui/components/switch";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui/components/tabs";
import { Textarea } from "@workspace/ui/components/textarea";
import { toast } from "@workspace/ui/components/toast";
import {
  DownloadIcon,
  GlobeIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { formatPinLabel } from "./plugin-queries";

function parseAuthHeaderLines(raw: string): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const idx = trimmed.indexOf(":");
    if (idx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (key && value) {
      headers[key] = value;
    }
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export type PluginRegistryDialogProps = {
  readonly open: boolean;
  readonly installedCanonicalIds: ReadonlySet<string>;
  /** The item kind that the Store shows first. */
  readonly initialKind?: "all" | RegistryItemKind;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRequestInstall: (input: {
    readonly item: RegistryItemRef;
    readonly pin?: RequestedPin;
    readonly displayName?: string;
  }) => void;
};

/** Multi-source Plugin Store browser and Registry Source management modal. */
export function PluginRegistryDialog({
  open,
  installedCanonicalIds,
  initialKind = "all",
  onOpenChange,
  onRequestInstall,
}: PluginRegistryDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<"browse" | "sources">("browse");
  const [searchText, setSearchText] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | RegistryItemKind>(
    initialKind
  );
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [selectedDistributions, setSelectedDistributions] = useState<
    Record<string, string>
  >({});
  const [directTarget, setDirectTarget] = useState("");

  const [namespace, setNamespace] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [adapterKind, setAdapterKind] =
    useState<RegistryAdapterKind>("aify-json");
  const [sourceUrl, setSourceUrl] = useState("");
  const [authHeadersDraft, setAuthHeadersDraft] = useState("");

  const sourcesQuery = useQuery({
    queryKey: ["plugin-registries"],
    enabled: open,
    queryFn: async () => await client.registry.list(),
  });

  const discoverQuery = useQuery({
    queryKey: [
      "plugin-registry-discover",
      sourceFilter,
      kindFilter,
      searchText.trim(),
    ],
    enabled: open && activeTab === "browse",
    queryFn: async () =>
      await client.registry.discover({
        ...(sourceFilter === "all" ? {} : { sourceId: sourceFilter }),
        query: {
          ...(searchText.trim() ? { query: searchText.trim() } : {}),
          ...(kindFilter === "all" ? {} : { kind: kindFilter }),
        },
      }),
  });

  const toggleSourceMutation = useMutation({
    mutationFn: async (input: { sourceId: string; enabled: boolean }) =>
      await client.registry.update(input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["plugin-registries"] });
      await queryClient.invalidateQueries({
        queryKey: ["plugin-registry-discover"],
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const createSourceMutation = useMutation({
    mutationFn: async () => {
      const authHeaders = parseAuthHeaderLines(authHeadersDraft);
      return await client.registry.create({
        namespace: namespace.trim(),
        displayName: displayName.trim(),
        adapterKind,
        url: sourceUrl.trim(),
        enabled: true,
        ...(authHeaders === undefined ? {} : { authHeaders }),
      });
    },
    onSuccess: async () => {
      setNamespace("");
      setDisplayName("");
      setSourceUrl("");
      setAuthHeadersDraft("");
      await queryClient.invalidateQueries({ queryKey: ["plugin-registries"] });
      await queryClient.invalidateQueries({
        queryKey: ["plugin-registry-discover"],
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const deleteSourceMutation = useMutation({
    mutationFn: async (sourceId: string) =>
      await client.registry.delete({ sourceId }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["plugin-registries"] });
      await queryClient.invalidateQueries({
        queryKey: ["plugin-registry-discover"],
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const sources = sourcesQuery.data?.items ?? [];
  const pages = discoverQuery.data?.pages ?? [];
  const discoveredItems: (RegistryItemSummary & {
    readonly stale?: boolean;
  })[] = pages.flatMap((page) =>
    page.items.map((item) => ({
      ...item,
      ...(page.stale ? { stale: true } : {}),
    }))
  );

  const handleInstallItem = (item: RegistryItemSummary) => {
    const chosenDistribution =
      selectedDistributions[item.canonicalId] ??
      item.distributions?.find((d) => d.supported && d.recommended)?.id ??
      item.distributions?.find((d) => d.supported)?.id;
    onRequestInstall({
      item: {
        canonicalId: item.canonicalId,
        namespace: item.namespace,
        name: item.name,
        kind: item.kind,
        locator: item.locator,
      },
      ...(item.latestVersion || chosenDistribution
        ? {
            pin: {
              ...(item.latestVersion ? { version: item.latestVersion } : {}),
              ...(chosenDistribution
                ? { distribution: chosenDistribution }
                : {}),
            },
          }
        : {}),
      displayName: item.displayName ?? item.name,
    });
  };

  const handleDirectPreview = () => {
    const trimmed = directTarget.trim();
    if (!trimmed) {
      return;
    }
    const isRemote =
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("git@") ||
      trimmed.startsWith("ssh://");
    onRequestInstall({
      item: isRemote ? { directUrl: trimmed } : { directLocalPath: trimmed },
      displayName: trimmed,
    });
  };

  const adapterItems = [
    {
      value: "aify-json",
      label: t("capabilities.plugins.store.sources.adapterAify"),
    },
    {
      value: "mcp-registry",
      label: t("capabilities.plugins.store.sources.adapterMcp"),
    },
    {
      value: "skill-source",
      label: t("capabilities.plugins.store.sources.adapterSkill"),
    },
    {
      value: "direct-source",
      label: t("capabilities.plugins.store.sources.adapterDirect"),
    },
  ];

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-hidden" size="large">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GlobeIcon aria-hidden className="size-4" />
            {t("capabilities.plugins.store.title")}
          </DialogTitle>
        </DialogHeader>

        <Tabs
          className="flex min-h-0 flex-1 flex-col gap-3"
          onValueChange={(next) => {
            if (next === "browse" || next === "sources") {
              setActiveTab(next);
            }
          }}
          value={activeTab}
        >
          <TabsList variant="line">
            <TabsTrigger value="browse">
              {t("capabilities.plugins.store.tabBrowse")}
            </TabsTrigger>
            <TabsTrigger value="sources">
              {t("capabilities.plugins.store.tabSources")}
              <span className="ml-1 text-muted-foreground text-xs tabular-nums">
                {sources.length}
              </span>
            </TabsTrigger>
          </TabsList>

          <TabsContent
            className="flex min-h-0 flex-1 flex-col gap-3"
            value="browse"
          >
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-44 flex-1">
                <SearchIcon
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  aria-label={t("capabilities.plugins.store.searchPlaceholder")}
                  className="h-8 pl-8 text-sm"
                  onChange={(event) => {
                    setSearchText(event.target.value);
                  }}
                  placeholder={t(
                    "capabilities.plugins.store.searchPlaceholder"
                  )}
                  value={searchText}
                />
              </div>

              <SegmentedControl
                onValueChange={(next) => {
                  if (
                    next === "all" ||
                    next === "plugin" ||
                    next === "skill" ||
                    next === "mcp-server"
                  ) {
                    setKindFilter(next);
                  }
                }}
                size="sm"
                value={kindFilter}
              >
                <SegmentedControlItem value="all">
                  {t("capabilities.plugins.store.kindAll")}
                </SegmentedControlItem>
                <SegmentedControlItem value="plugin">
                  {t("capabilities.plugins.store.kindPlugin")}
                </SegmentedControlItem>
                <SegmentedControlItem value="skill">
                  {t("capabilities.plugins.store.kindSkill")}
                </SegmentedControlItem>
                <SegmentedControlItem value="mcp-server">
                  {t("capabilities.plugins.store.kindMcp")}
                </SegmentedControlItem>
              </SegmentedControl>

              <Select
                items={[
                  {
                    value: "all",
                    label: t("capabilities.plugins.store.allSources"),
                  },
                  ...sources
                    .filter((src) => src.enabled)
                    .map((src) => ({
                      value: src.sourceId,
                      label: `${src.displayName} (${src.namespace})`,
                    })),
                ]}
                onValueChange={(value) => {
                  if (value) {
                    setSourceFilter(value);
                  }
                }}
                value={sourceFilter}
              >
                <SelectTrigger className="h-8 w-44 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">
                    {t("capabilities.plugins.store.allSources")}
                  </SelectItem>
                  {sources
                    .filter((src) => src.enabled)
                    .map((src) => (
                      <SelectItem key={src.sourceId} value={src.sourceId}>
                        {src.displayName} ({src.namespace})
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>

              <Button
                loading={discoverQuery.isFetching}
                onClick={() => {
                  void discoverQuery.refetch();
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <RefreshCwIcon aria-hidden className="size-3.5" />
                {t("capabilities.plugins.store.refresh")}
              </Button>
            </div>

            <div className="scroll-fade -mx-4 flex max-h-[42vh] flex-col gap-2 overflow-y-auto px-4">
              {discoverQuery.isLoading ? (
                <div className="py-8 text-center text-muted-foreground text-sm">
                  {t("capabilities.loading")}
                </div>
              ) : discoveredItems.length === 0 ? (
                <div className="rounded-lg border border-border bg-muted/20 py-8 text-center text-muted-foreground text-sm">
                  {t("capabilities.plugins.store.empty")}
                </div>
              ) : (
                discoveredItems.map((item) => {
                  const isInstalled = installedCanonicalIds.has(
                    item.canonicalId
                  );
                  const chosenDist =
                    selectedDistributions[item.canonicalId] ??
                    item.distributions?.find(
                      (d) => d.supported && d.recommended
                    )?.id ??
                    item.distributions?.find((d) => d.supported)?.id;

                  return (
                    <div
                      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
                      key={item.canonicalId}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-sm">
                              {item.displayName ?? item.name}
                            </span>
                            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground text-xs">
                              {item.canonicalId}
                            </code>
                            <Badge className="font-normal" variant="secondary">
                              {item.kind}
                            </Badge>
                            {item.latestVersion ? (
                              <span className="font-mono text-muted-foreground text-xs">
                                {formatPinLabel({
                                  version: item.latestVersion,
                                })}
                              </span>
                            ) : null}
                            {item.stale ? (
                              <Badge className="font-normal" variant="outline">
                                {t("capabilities.plugins.store.cachedStale")}
                              </Badge>
                            ) : null}
                            {item.status === "deprecated" ? (
                              <Badge variant="destructive">
                                {t("capabilities.plugins.store.deprecated")}
                              </Badge>
                            ) : null}
                          </div>
                          {item.description ? (
                            <p className="line-clamp-2 text-muted-foreground text-xs">
                              {item.description}
                            </p>
                          ) : null}
                        </div>

                        {isInstalled ? (
                          <Badge
                            className="shrink-0 font-normal"
                            variant="outline"
                          >
                            {t("capabilities.plugins.store.installed")}
                          </Badge>
                        ) : (
                          <Button
                            className="shrink-0"
                            disabled={
                              item.distributions !== undefined &&
                              item.distributions.length > 0 &&
                              chosenDist === undefined
                            }
                            onClick={() => {
                              handleInstallItem(item);
                            }}
                            size="sm"
                            type="button"
                          >
                            <DownloadIcon aria-hidden className="size-3.5" />
                            {t("capabilities.plugins.store.install")}
                          </Button>
                        )}
                      </div>

                      {item.distributions && item.distributions.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <span className="text-muted-foreground text-xs">
                            {t("capabilities.plugins.store.distributions")}:
                          </span>
                          {item.distributions.map((dist) => {
                            const selected = chosenDist === dist.id;
                            return (
                              <Button
                                disabled={!dist.supported}
                                key={dist.id}
                                onClick={() => {
                                  setSelectedDistributions((prev) => ({
                                    ...prev,
                                    [item.canonicalId]: dist.id,
                                  }));
                                }}
                                size="sm"
                                title={dist.unavailableReason}
                                type="button"
                                variant={selected ? "default" : "outline"}
                              >
                                {dist.type}
                                {dist.recommended
                                  ? ` (${t("capabilities.plugins.store.recommended")})`
                                  : ""}
                                {!dist.supported && dist.unavailableReason
                                  ? ` · ${dist.unavailableReason}`
                                  : ""}
                              </Button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>

            <form
              className="flex items-center gap-2 border-t border-border pt-3"
              onSubmit={(event) => {
                event.preventDefault();
                handleDirectPreview();
              }}
            >
              <Input
                aria-label={t("capabilities.plugins.store.directInstall")}
                autoCapitalize="none"
                autoComplete="off"
                className="h-8 font-mono text-xs"
                onChange={(event) => {
                  setDirectTarget(event.target.value);
                }}
                placeholder={t("capabilities.plugins.store.directPlaceholder")}
                spellCheck={false}
                value={directTarget}
              />
              <Button
                disabled={directTarget.trim().length === 0}
                size="sm"
                type="submit"
                variant="outline"
              >
                {t("capabilities.plugins.store.directPreview")}
              </Button>
            </form>
          </TabsContent>

          <TabsContent
            className="scroll-fade -mx-4 flex max-h-[55vh] flex-col gap-4 overflow-y-auto px-4"
            value="sources"
          >
            <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
              {sources.map((src) => (
                <div
                  className="flex items-center justify-between gap-3 px-3 py-2.5"
                  key={src.sourceId}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-sm">
                        {src.displayName}
                      </span>
                      <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-muted-foreground text-xs">
                        {src.namespace}
                      </code>
                      <Badge className="font-normal" variant="secondary">
                        {src.adapterKind}
                      </Badge>
                      {src.builtinPreset ? (
                        <Badge className="font-normal" variant="outline">
                          {t("capabilities.plugins.store.sources.preset")}
                        </Badge>
                      ) : null}
                    </div>
                    <span className="truncate font-mono text-muted-foreground text-xs">
                      {src.url}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <Switch
                      aria-label={src.displayName}
                      checked={src.enabled}
                      disabled={toggleSourceMutation.isPending}
                      onCheckedChange={(enabled) => {
                        toggleSourceMutation.mutate({
                          sourceId: src.sourceId,
                          enabled,
                        });
                      }}
                    />
                    {src.builtinPreset ? null : (
                      <Button
                        aria-label={`${t("capabilities.plugins.store.sources.delete")} ${src.displayName}`}
                        disabled={deleteSourceMutation.isPending}
                        onClick={() => {
                          deleteSourceMutation.mutate(src.sourceId);
                        }}
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <form
              className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/20 p-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !namespace.trim() ||
                  !displayName.trim() ||
                  !sourceUrl.trim()
                ) {
                  return;
                }
                createSourceMutation.mutate();
              }}
            >
              <span className="font-medium text-xs">
                {t("capabilities.plugins.store.sources.addTitle")}
              </span>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  aria-label={t("capabilities.plugins.store.sources.namespace")}
                  autoCapitalize="none"
                  autoComplete="off"
                  className="h-8 font-mono text-xs"
                  onChange={(event) => {
                    setNamespace(event.target.value);
                  }}
                  placeholder={t(
                    "capabilities.plugins.store.sources.namespacePlaceholder"
                  )}
                  spellCheck={false}
                  value={namespace}
                />
                <Input
                  aria-label={t(
                    "capabilities.plugins.store.sources.displayName"
                  )}
                  className="h-8 text-xs"
                  onChange={(event) => {
                    setDisplayName(event.target.value);
                  }}
                  placeholder={t(
                    "capabilities.plugins.store.sources.displayNamePlaceholder"
                  )}
                  value={displayName}
                />
                <Select
                  items={adapterItems}
                  onValueChange={(value) => {
                    if (
                      value === "aify-json" ||
                      value === "mcp-registry" ||
                      value === "skill-source" ||
                      value === "direct-source"
                    ) {
                      setAdapterKind(value);
                    }
                  }}
                  value={adapterKind}
                >
                  <SelectTrigger
                    aria-label={t("capabilities.plugins.store.sources.adapter")}
                    className="h-8 text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {adapterItems.map((entry) => (
                      <SelectItem key={entry.value} value={entry.value}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  aria-label={t("capabilities.plugins.store.sources.url")}
                  autoCapitalize="none"
                  autoComplete="off"
                  className="h-8 font-mono text-xs"
                  onChange={(event) => {
                    setSourceUrl(event.target.value);
                  }}
                  placeholder={t(
                    "capabilities.plugins.store.sources.urlPlaceholder"
                  )}
                  spellCheck={false}
                  value={sourceUrl}
                />
              </div>
              <Textarea
                aria-label={t("capabilities.plugins.store.sources.authHeaders")}
                className="min-h-12 font-mono text-xs"
                onChange={(event) => {
                  setAuthHeadersDraft(event.target.value);
                }}
                placeholder={t(
                  "capabilities.plugins.store.sources.authHeadersPlaceholder"
                )}
                spellCheck={false}
                value={authHeadersDraft}
              />
              <div className="flex justify-end">
                <Button
                  disabled={
                    !namespace.trim() ||
                    !displayName.trim() ||
                    !sourceUrl.trim() ||
                    createSourceMutation.isPending
                  }
                  loading={createSourceMutation.isPending}
                  size="sm"
                  type="submit"
                >
                  <PlusIcon aria-hidden className="size-3.5" />
                  {t("capabilities.plugins.store.sources.add")}
                </Button>
              </div>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
