import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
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
import { toast } from "@workspace/ui/components/toast";
import { Trash2Icon, TriangleAlertIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/orpc";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { invalidatePluginQueries, pluginDisplayName } from "./plugin-queries";
import type { PluginOverviewItem } from "./plugin-queries";

const DESTRUCTIVE_FILL_CLASS =
  "bg-destructive text-destructive-foreground hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90";

export type PluginUninstallDialogProps = {
  readonly plugin: PluginOverviewItem | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onUninstalled?: (installId: string) => void;
};

/** Uninstall confirmation dialog with reference-counted dependency cleanup and optional data deletion. */
export function PluginUninstallDialog({
  plugin,
  open,
  onOpenChange,
  onUninstalled,
}: PluginUninstallDialogProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [selectedCleanupIds, setSelectedCleanupIds] = useState<string[]>([]);
  const [deleteData, setDeleteData] = useState(false);

  const previewQuery = useQuery({
    queryKey: ["plugin-uninstall-preview", plugin?.record.installId ?? ""],
    enabled: open && plugin !== null,
    queryFn: async () =>
      await client.plugin.previewUninstall({
        installId: plugin!.record.installId,
      }),
  });

  useEffect(() => {
    if (!open) {
      setSelectedCleanupIds([]);
      setDeleteData(false);
      return;
    }
    if (previewQuery.data) {
      // Pre-check orphan dependency installs (`installedBy === "dependency"` with no remaining dependents).
      setSelectedCleanupIds(
        previewQuery.data.cleanupCandidates.map((item) => item.installId)
      );
    }
  }, [open, previewQuery.data]);

  const uninstallMutation = useMutation({
    mutationFn: async () => {
      if (plugin === null) {
        return;
      }
      await client.plugin.uninstall({
        installId: plugin.record.installId,
        cleanupDependencyIds: selectedCleanupIds,
        deleteData,
      });
    },
    onSuccess: async () => {
      if (plugin === null) {
        return;
      }
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.uninstall.uninstalledToast", {
          name: pluginDisplayName(plugin),
        }),
        type: "success",
      });
      onUninstalled?.(plugin.record.installId);
      onOpenChange(false);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  if (plugin === null) {
    return null;
  }

  const preview = previewQuery.data;
  const blockedBy = preview?.blockedBy ?? [];
  const cleanupCandidates = preview?.cleanupCandidates ?? [];
  const isBlocked = blockedBy.length > 0;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent size="medium">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Trash2Icon aria-hidden className="size-4 text-destructive" />
            {t("capabilities.plugins.uninstall.title", {
              name: pluginDisplayName(plugin),
            })}
          </DialogTitle>
        </DialogHeader>

        {previewQuery.isLoading ? (
          <div className="py-6 text-center text-muted-foreground text-sm">
            {t("capabilities.loading")}
          </div>
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            {isBlocked ? (
              <div
                className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-destructive text-xs"
                role="alert"
              >
                <span className="flex items-center gap-1.5 font-medium">
                  <TriangleAlertIcon aria-hidden className="size-3.5" />
                  {t("capabilities.plugins.uninstall.blockedTitle")}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {blockedBy.map((dep) => (
                    <Badge
                      className="font-mono font-normal"
                      key={dep.installId}
                      variant="outline"
                    >
                      {dep.canonicalId}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <p className="text-muted-foreground text-xs">
                  {t("capabilities.plugins.uninstall.deleteConfigNotice")}
                </p>

                {cleanupCandidates.length > 0 ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-3">
                    <span className="font-medium text-xs">
                      {t("capabilities.plugins.uninstall.cleanupDeps")}
                    </span>
                    <div className="flex flex-col gap-1.5">
                      {cleanupCandidates.map((candidate) => {
                        const checked = selectedCleanupIds.includes(
                          candidate.installId
                        );
                        return (
                          <label
                            className="flex cursor-pointer items-center gap-2 text-xs"
                            key={candidate.installId}
                          >
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(next) => {
                                setSelectedCleanupIds((prev) =>
                                  next === true
                                    ? [
                                        ...new Set([
                                          ...prev,
                                          candidate.installId,
                                        ]),
                                      ]
                                    : prev.filter(
                                        (id) => id !== candidate.installId
                                      )
                                );
                              }}
                            />
                            <span className="font-mono">
                              {candidate.canonicalId}
                            </span>
                            <Badge className="font-normal" variant="secondary">
                              {candidate.kind}
                            </Badge>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border p-3 text-xs">
                  <Checkbox
                    checked={deleteData}
                    onCheckedChange={(next) => {
                      setDeleteData(next === true);
                    }}
                  />
                  <span className="min-w-0 break-all text-muted-foreground">
                    {t("capabilities.plugins.uninstall.deleteData", {
                      path: plugin.dataDir,
                    })}
                  </span>
                </label>
              </>
            )}
          </div>
        )}

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>
            {t("bots.actions.cancel")}
          </DialogClose>
          <Button
            className={DESTRUCTIVE_FILL_CLASS}
            disabled={
              previewQuery.isLoading || isBlocked || uninstallMutation.isPending
            }
            loading={uninstallMutation.isPending}
            onClick={() => {
              uninstallMutation.mutate();
            }}
            type="button"
            variant="destructive"
          >
            {t("capabilities.plugins.uninstall.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
