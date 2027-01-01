import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { Input } from "@workspace/ui/components/input";
import { toast } from "@workspace/ui/components/toast";
import { ArrowUpRightIcon, TriangleAlertIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  formatPinLabel,
  invalidatePluginQueries,
  pluginDisplayName,
} from "./plugin-queries";
import type { PluginOverviewItem } from "./plugin-queries";

export type PluginUpgradeDialogProps = {
  readonly plugin: PluginOverviewItem | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
};

function buildRequestedPin(
  rawTarget: string
): { readonly version?: string; readonly commitSha?: string } | undefined {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^[0-9a-f]{40}$/i.test(trimmed)) {
    return { commitSha: trimmed.toLowerCase() };
  }
  return { version: trimmed.replace(/^v/, "") };
}

/** Atomic upgrade and security-diff preview dialog for one managed Install Record. */
export function PluginUpgradeDialog({
  plugin,
  open,
  onOpenChange,
}: PluginUpgradeDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [targetVersion, setTargetVersion] = useState("");
  const [submittedTarget, setSubmittedTarget] = useState("");

  const requestedPin = buildRequestedPin(submittedTarget);

  const previewQuery = useQuery({
    queryKey: [
      "plugin-upgrade-preview",
      plugin?.record.installId ?? "",
      submittedTarget,
    ],
    enabled: open && plugin !== null,
    retry: false,
    queryFn: async () =>
      await client.plugin.previewUpgrade({
        installId: plugin!.record.installId,
        ...(requestedPin === undefined ? {} : { pin: requestedPin }),
      }),
  });

  const upgradeMutation = useMutation({
    mutationFn: async (input: {
      installId: string;
      pin?: { version?: string; commitSha?: string };
    }) => await client.plugin.upgrade(input),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.upgrade.upgradedToast", {
          name: plugin ? pluginDisplayName(plugin) : "",
        }),
        type: "success",
      });
      onOpenChange(false);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  if (plugin === null) {
    return null;
  }

  const name = pluginDisplayName(plugin);
  const preview = previewQuery.data ?? null;
  const localLabel = t("capabilities.plugins.pinLocal");
  const diff = preview?.diff;
  const hasDiffItems =
    diff !== undefined &&
    (diff.mcpChanges.length > 0 ||
      diff.hookChanges.length > 0 ||
      diff.mutedHookKeyChanges.length > 0 ||
      diff.dependencyChanges.length > 0 ||
      diff.configChanges.length > 0);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-hidden" size="large">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowUpRightIcon aria-hidden className="size-4" />
            {t("capabilities.plugins.upgrade.title", { name })}
          </DialogTitle>
        </DialogHeader>

        <div className="scroll-fade -mx-4 flex max-h-[60vh] flex-col gap-4 overflow-y-auto px-4">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setSubmittedTarget(targetVersion.trim());
            }}
          >
            <Input
              aria-label={t("capabilities.plugins.upgrade.targetVersion")}
              autoCapitalize="none"
              autoComplete="off"
              className="h-8 font-mono text-xs"
              onChange={(event) => {
                setTargetVersion(event.target.value);
              }}
              placeholder={t(
                "capabilities.plugins.upgrade.targetVersionPlaceholder"
              )}
              spellCheck={false}
              value={targetVersion}
            />
            <Button
              loading={previewQuery.isFetching}
              size="sm"
              type="submit"
              variant="outline"
            >
              {t("capabilities.plugins.upgrade.check")}
            </Button>
          </form>

          {previewQuery.isError ? (
            <p className="text-destructive text-xs" role="alert">
              {getErrorMessage(previewQuery.error)}
            </p>
          ) : null}

          {previewQuery.isLoading && preview === null ? (
            <div className="py-6 text-center text-muted-foreground text-sm">
              {t("capabilities.loading")}
            </div>
          ) : preview === null ? null : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="secondary">
                  {preview.direction === "downgrade"
                    ? t("capabilities.plugins.upgrade.directionDowngrade")
                    : preview.direction === "reinstall"
                      ? t("capabilities.plugins.upgrade.directionReinstall")
                      : t("capabilities.plugins.upgrade.directionUpgrade")}
                </Badge>
                {preview.nodes.map((node) => (
                  <span
                    className="font-mono text-muted-foreground"
                    key={node.canonicalId}
                  >
                    {node.canonicalId}:{" "}
                    {node.fromPin
                      ? formatPinLabel(node.fromPin, localLabel)
                      : t("capabilities.plugins.pinNew")}{" "}
                    → {formatPinLabel(node.toPin, localLabel)}
                  </span>
                ))}
              </div>

              {preview.blockers.length > 0 ? (
                <div
                  className="flex flex-col gap-1 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-destructive text-xs"
                  role="alert"
                >
                  {preview.blockers.map((blocker) => (
                    <div className="flex items-center gap-1.5" key={blocker}>
                      <TriangleAlertIcon
                        aria-hidden
                        className="size-3.5 shrink-0"
                      />
                      <span>{blocker}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {!hasDiffItems ? (
                <p className="rounded-lg border border-border bg-muted/20 px-3 py-3 text-muted-foreground text-xs">
                  {t("capabilities.plugins.upgrade.noChanges")}
                </p>
              ) : (
                <>
                  {diff.mcpChanges.length > 0 ? (
                    <section className="flex flex-col gap-1.5">
                      <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                        {t("capabilities.plugins.upgrade.mcpChanges")}
                      </h3>
                      <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-xs">
                        {diff.mcpChanges.map((entry) => (
                          <div
                            className="flex flex-col gap-0.5 px-3 py-2"
                            key={`${entry.canonicalId}:${entry.serverKey}`}
                          >
                            <div className="flex items-center gap-2">
                              <span className="font-medium font-mono">
                                {entry.runtimeName}
                              </span>
                              <Badge variant="outline">{entry.change}</Badge>
                            </div>
                            {entry.after ? (
                              <span className="font-mono text-muted-foreground">
                                {entry.after.command ?? entry.after.url}
                              </span>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </section>
                  ) : null}

                  {diff.hookChanges.length > 0 ? (
                    <section className="flex flex-col gap-1.5">
                      <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                        {t("capabilities.plugins.upgrade.hookChanges")}
                      </h3>
                      <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-xs">
                        {diff.hookChanges.map((entry) => (
                          <div
                            className="flex flex-col gap-0.5 px-3 py-2"
                            key={entry.hookKey}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium font-mono">
                                {entry.id ?? entry.event}
                              </span>
                              <Badge variant="secondary">{entry.event}</Badge>
                              <Badge variant="outline">{entry.change}</Badge>
                              {entry.after?.onError === "deny" ? (
                                <Badge variant="destructive">
                                  onError: deny
                                </Badge>
                              ) : null}
                            </div>
                            {entry.after ? (
                              <span className="font-mono text-muted-foreground">
                                {entry.after.command}
                              </span>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </section>
                  ) : null}

                  {diff.mutedHookKeyChanges.length > 0 ? (
                    <section className="flex flex-col gap-1.5">
                      <h3 className="font-medium text-warning text-xs uppercase tracking-wide">
                        {t("capabilities.plugins.upgrade.mutedHookWarnings")}
                      </h3>
                      <div className="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
                        {diff.mutedHookKeyChanges.map((warn) => (
                          <p key={warn.previousHookKey}>{warn.reason}</p>
                        ))}
                      </div>
                    </section>
                  ) : null}

                  {diff.dependencyChanges.length > 0 ? (
                    <section className="flex flex-col gap-1.5">
                      <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                        {t("capabilities.plugins.upgrade.dependencyChanges")}
                      </h3>
                      <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-xs">
                        {diff.dependencyChanges.map((dep) => (
                          <div
                            className="flex items-center justify-between gap-2 px-3 py-2"
                            key={dep.canonicalId}
                          >
                            <span className="font-mono">{dep.canonicalId}</span>
                            <Badge variant="outline">{dep.action}</Badge>
                          </div>
                        ))}
                      </div>
                    </section>
                  ) : null}

                  {diff.configChanges.length > 0 ? (
                    <section className="flex flex-col gap-1.5">
                      <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                        {t("capabilities.plugins.upgrade.configChanges")}
                      </h3>
                      <div className="flex flex-wrap gap-1.5">
                        {diff.configChanges.map((cfg) => (
                          <Badge
                            className="font-mono font-normal"
                            key={`${cfg.canonicalId}:${cfg.key}`}
                            variant={
                              cfg.change === "added-required"
                                ? "destructive"
                                : "outline"
                            }
                          >
                            {cfg.key} ({cfg.change})
                          </Badge>
                        ))}
                      </div>
                    </section>
                  ) : null}
                </>
              )}

              {preview.affectedTrustedProjects.length > 0 ? (
                <section className="flex flex-col gap-1.5">
                  <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                    {t("capabilities.plugins.upgrade.affectedProjects")}
                  </h3>
                  <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-xs">
                    {preview.affectedTrustedProjects.map((project) => (
                      <div
                        className="flex items-center justify-between gap-2 px-3 py-2"
                        key={project.projectId}
                      >
                        <span className="font-medium">
                          {project.projectName}
                        </span>
                        <Badge
                          variant={
                            project.compatible ? "secondary" : "destructive"
                          }
                        >
                          {project.compatible
                            ? t("capabilities.plugins.upgrade.compatible")
                            : t("capabilities.plugins.upgrade.incompatible")}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          )}
        </div>

        <DialogFooter showDivider>
          <DialogClose render={<Button type="button" variant="outline" />}>
            {t("bots.actions.cancel")}
          </DialogClose>
          <Button
            disabled={!preview?.canProceed || upgradeMutation.isPending}
            loading={upgradeMutation.isPending}
            onClick={() => {
              upgradeMutation.mutate({
                installId: plugin.record.installId,
                ...(requestedPin === undefined ? {} : { pin: requestedPin }),
              });
            }}
            type="button"
          >
            {t("capabilities.plugins.upgrade.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
