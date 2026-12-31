import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import type { RegistryItemRef, RequestedPin } from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { toast } from "@workspace/ui/components/toast";
import {
  DownloadIcon,
  PlugIcon,
  SparklesIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { PluginScopeOption } from "./plugin-config-tab";
import { formatPinLabel, invalidatePluginQueries } from "./plugin-queries";
import type { InstallPlanPreview } from "./plugin-queries";

export type PluginInstallConfirmDialogProps = {
  readonly open: boolean;
  readonly item: RegistryItemRef | null;
  readonly pin?: RequestedPin;
  readonly displayName?: string;
  readonly preview: InstallPlanPreview | null;
  readonly isPreviewLoading?: boolean;
  readonly bots: readonly PluginScopeOption[];
  readonly onOpenChange: (open: boolean) => void;
  readonly onInstalled?: (installId: string) => void;
};

/** Unified install confirmation sheet displaying dependency DAG, MCP transports, Hooks, and required config. */
export function PluginInstallConfirmDialog({
  open,
  item,
  pin,
  displayName,
  preview,
  isPreviewLoading = false,
  bots,
  onOpenChange,
  onInstalled,
}: PluginInstallConfirmDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const runtimeNameInputId = useId();
  const [defaultForAllBots, setDefaultForAllBots] = useState(true);
  const [targetBotIds, setTargetBotIds] = useState<string[]>([]);
  const [runtimeName, setRuntimeName] = useState("");

  const conflictingServer = preview?.aggregated.mcpServers.find(
    (srv) => srv.nameConflict
  );

  useEffect(() => {
    if (!open) {
      setDefaultForAllBots(true);
      setTargetBotIds([]);
      setRuntimeName("");
      return;
    }
    if (conflictingServer?.suggestedRuntimeName) {
      setRuntimeName(conflictingServer.suggestedRuntimeName);
    }
  }, [open, conflictingServer?.suggestedRuntimeName]);

  const installMutation = useMutation({
    mutationFn: async () => {
      if (item === null) {
        return null;
      }
      const trimmedRuntimeName = runtimeName.trim();
      return await client.plugin.install({
        item,
        ...(pin === undefined ? {} : { pin }),
        ...(trimmedRuntimeName ? { runtimeName: trimmedRuntimeName } : {}),
        defaultForAllBots,
        ...(defaultForAllBots ? {} : { targetBotIds }),
      });
    },
    onSuccess: async (result) => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.install.installedToast", {
          name: displayName ?? preview?.rootCanonicalId ?? "",
        }),
        type: "success",
      });
      onOpenChange(false);
      if (result?.root.record.installId) {
        onInstalled?.(result.root.record.installId);
      }
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const titleName =
    displayName ??
    preview?.rootCanonicalId ??
    item?.canonicalId ??
    item?.name ??
    "";

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-hidden" size="large">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <DownloadIcon aria-hidden className="size-4" />
            {t("capabilities.plugins.install.title", { name: titleName })}
          </DialogTitle>
        </DialogHeader>

        <div className="scroll-fade -mx-4 flex max-h-[62vh] flex-col gap-4 overflow-y-auto px-4">
          {isPreviewLoading || preview === null ? (
            <div className="py-8 text-center text-muted-foreground text-sm">
              {t("capabilities.loading")}
            </div>
          ) : (
            <>
              <section className="flex flex-col gap-1.5">
                <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                  {t("capabilities.plugins.install.dependencies")}
                </h3>
                <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-xs">
                  {preview.nodes.map((node) => (
                    <div
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      key={node.canonicalId}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="font-medium font-mono">
                          {node.canonicalId}
                        </span>
                        <Badge className="font-normal" variant="secondary">
                          {node.kind}
                        </Badge>
                        <span className="font-mono text-muted-foreground">
                          {formatPinLabel(node.pin)}
                        </span>
                      </div>
                      <Badge
                        variant={
                          node.action === "install" ? "default" : "outline"
                        }
                      >
                        {node.action === "install"
                          ? t("capabilities.plugins.install.actionInstall")
                          : t("capabilities.plugins.install.actionReuse")}
                      </Badge>
                    </div>
                  ))}
                </div>
              </section>

              {preview.aggregated.skills.length > 0 ? (
                <section className="flex flex-col gap-1.5">
                  <h3 className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
                    <SparklesIcon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.install.skills")}
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {preview.aggregated.skills.map((skill) => (
                      <Badge
                        className="font-mono font-normal"
                        key={skill}
                        variant="secondary"
                      >
                        {skill}
                      </Badge>
                    ))}
                  </div>
                </section>
              ) : null}

              {preview.aggregated.mcpServers.length > 0 ? (
                <section className="flex flex-col gap-1.5">
                  <h3 className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
                    <PlugIcon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.install.mcpServers")}
                  </h3>
                  <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-xs">
                    {preview.aggregated.mcpServers.map((srv) => (
                      <div
                        className="flex flex-col gap-0.5 px-3 py-2"
                        key={`${srv.canonicalId}:${srv.serverKey}`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium font-mono">
                            {srv.runtimeName}
                          </span>
                          <Badge className="font-normal" variant="outline">
                            {srv.transportType}
                          </Badge>
                          {srv.nameConflict ? (
                            <Badge variant="destructive">
                              {t(
                                "capabilities.plugins.install.runtimeNameConflict"
                              )}
                            </Badge>
                          ) : null}
                        </div>
                        <span className="truncate font-mono text-muted-foreground">
                          {srv.command ?? srv.url}
                        </span>
                      </div>
                    ))}
                  </div>

                  {conflictingServer ? (
                    <div className="flex flex-col gap-1 pt-1">
                      <label
                        className="font-medium text-xs"
                        htmlFor={runtimeNameInputId}
                      >
                        {t("capabilities.plugins.install.runtimeNameLabel")}
                      </label>
                      <Input
                        autoCapitalize="none"
                        autoComplete="off"
                        className="h-8 font-mono text-xs"
                        id={runtimeNameInputId}
                        onChange={(event) => {
                          setRuntimeName(event.target.value);
                        }}
                        spellCheck={false}
                        value={runtimeName}
                      />
                    </div>
                  ) : null}
                </section>
              ) : null}

              {preview.aggregated.hooks.length > 0 ? (
                <section className="flex flex-col gap-1.5">
                  <h3 className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs uppercase tracking-wide">
                    <WrenchIcon aria-hidden className="size-3.5" />
                    {t("capabilities.plugins.install.hooks")}
                  </h3>
                  <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-xs">
                    {preview.aggregated.hooks.map((hook, idx) => (
                      <div
                        className="flex flex-col gap-0.5 px-3 py-2"
                        key={`${hook.canonicalId}:${hook.event}:${hook.id ?? idx}`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge className="font-normal" variant="secondary">
                            {hook.event}
                          </Badge>
                          {hook.onError === "deny" ? (
                            <Badge variant="destructive">
                              <TriangleAlertIcon
                                aria-hidden
                                className="size-3"
                              />
                              onError: deny
                            </Badge>
                          ) : null}
                        </div>
                        <span className="truncate font-mono text-muted-foreground">
                          {hook.command}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {preview.aggregated.requiredConfigKeys.length > 0 ? (
                <section className="flex flex-col gap-1.5">
                  <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                    {t("capabilities.plugins.install.requiredConfig")}
                  </h3>
                  <div className="flex flex-wrap gap-1.5">
                    {preview.aggregated.requiredConfigKeys.map((entry) => (
                      <Badge
                        className="font-mono font-normal"
                        key={`${entry.canonicalId}:${entry.key}`}
                        variant="outline"
                      >
                        {entry.key}
                      </Badge>
                    ))}
                  </div>
                </section>
              ) : null}

              <section className="flex flex-col gap-2">
                <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                  {t("capabilities.plugins.install.scopeTitle")}
                </h3>
                <SegmentedControl
                  onValueChange={(next) => {
                    if (next === "all" || next === "selected") {
                      setDefaultForAllBots(next === "all");
                    }
                  }}
                  size="sm"
                  value={defaultForAllBots ? "all" : "selected"}
                >
                  <SegmentedControlItem value="all">
                    {t("capabilities.plugins.install.scopeAll")}
                  </SegmentedControlItem>
                  <SegmentedControlItem value="selected">
                    {t("capabilities.plugins.install.scopeSelected")}
                  </SegmentedControlItem>
                </SegmentedControl>

                {!defaultForAllBots && bots.length > 0 ? (
                  <div className="flex flex-wrap gap-2 rounded-lg border border-border bg-muted/20 p-2.5">
                    {bots.map((bot) => {
                      const checked = targetBotIds.includes(bot.id);
                      return (
                        <label
                          className="flex cursor-pointer items-center gap-1.5 text-xs"
                          key={bot.id}
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(next) => {
                              setTargetBotIds((prev) =>
                                next === true
                                  ? [...new Set([...prev, bot.id])]
                                  : prev.filter((id) => id !== bot.id)
                              );
                            }}
                          />
                          <span>{bot.name}</span>
                        </label>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            </>
          )}
        </div>

        <DialogFooter showDivider>
          <DialogClose render={<Button type="button" variant="outline" />}>
            {t("bots.actions.cancel")}
          </DialogClose>
          <Button
            disabled={
              isPreviewLoading || preview === null || installMutation.isPending
            }
            loading={installMutation.isPending}
            onClick={() => {
              installMutation.mutate();
            }}
            type="button"
          >
            {t("capabilities.plugins.install.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
