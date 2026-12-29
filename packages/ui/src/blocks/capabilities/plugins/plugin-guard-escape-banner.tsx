import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { extractPluginHookGuardFailure } from "@workspace/shared/plugin";
import type { PluginHookGuardFailure } from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { toast } from "@workspace/ui/components/toast";
import {
  RotateCcwIcon,
  ShieldOffIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useTranslation } from "react-i18next";

import { invalidatePluginQueries } from "./plugin-queries";

export { extractPluginHookGuardFailure };

export type PluginGuardEscapeBannerProps = {
  readonly failure: PluginHookGuardFailure;
};

/** Fail-closed `onError: "deny"` escape hatch banner surfaced directly on blocked tool steps. */
export function PluginGuardEscapeBanner({
  failure,
}: PluginGuardEscapeBannerProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: async () => await client.plugin.list(),
  });

  const matchingPlugin = pluginsQuery.data?.items.find(
    (item) => item.record.canonicalId === failure.canonicalId
  );
  const canRollback =
    matchingPlugin !== undefined &&
    matchingPlugin.record.installMode === "managed-copy" &&
    matchingPlugin.record.previousRevision !== null;

  const rollbackMutation = useMutation({
    mutationFn: async () => {
      if (!matchingPlugin) {
        return;
      }
      await client.plugin.rollback({
        installId: matchingPlugin.record.installId,
        includeCoordinatedDependencies: true,
      });
    },
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.drawer.diagnostics.rollbackDone"),
        type: "success",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const disableHookMutation = useMutation({
    mutationFn: async () => {
      if (!matchingPlugin) {
        return;
      }
      await client.plugin.setComponentEnabled({
        installId: matchingPlugin.record.installId,
        componentKey: failure.hookKey,
        enabled: false,
        confirmGuardHook: true,
      });
    },
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.guardEscape.disabledHookToast", {
          hook: failure.hookId ?? failure.hookKey,
        }),
        type: "info",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const disableAllMutation = useMutation({
    mutationFn: async () => {
      await client.setting.update({ pluginHooksEnabled: false });
    },
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.guardEscape.disabledAllToast"),
        type: "warning",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const busy =
    rollbackMutation.isPending ||
    disableHookMutation.isPending ||
    disableAllMutation.isPending;

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs"
      role="alert"
    >
      <div className="flex flex-wrap items-center gap-2">
        <TriangleAlertIcon
          aria-hidden
          className="size-3.5 shrink-0 text-destructive"
        />
        <span className="font-semibold text-foreground">
          {failure.kind === "needs-config-blocking"
            ? t("capabilities.plugins.guardEscape.needsConfig")
            : t("capabilities.plugins.guardEscape.title")}
        </span>
        <Badge className="font-mono font-normal" variant="outline">
          {failure.pluginName}
        </Badge>
        <Badge className="font-mono font-normal" variant="secondary">
          {failure.hookId ?? failure.hookKey}
        </Badge>
      </div>

      <p className="text-muted-foreground leading-relaxed">{failure.reason}</p>

      {failure.stderrExcerpt.trim().length > 0 ? (
        <pre
          className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted p-2 font-mono text-foreground text-xs"
          data-part="code-block"
        >
          {failure.stderrExcerpt}
        </pre>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {failure.actions.includes("rollback") && canRollback ? (
          <Button
            disabled={busy}
            loading={rollbackMutation.isPending}
            onClick={() => {
              rollbackMutation.mutate();
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <RotateCcwIcon aria-hidden className="size-3.5" />
            {t("capabilities.plugins.guardEscape.rollback")}
          </Button>
        ) : null}

        {failure.actions.includes("disable-hook") && matchingPlugin ? (
          <Button
            disabled={busy}
            loading={disableHookMutation.isPending}
            onClick={() => {
              disableHookMutation.mutate();
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("capabilities.plugins.guardEscape.disableHook")}
          </Button>
        ) : null}

        {failure.actions.includes("disable-all-hooks") ? (
          <Button
            disabled={busy}
            loading={disableAllMutation.isPending}
            onClick={() => {
              disableAllMutation.mutate();
            }}
            size="sm"
            type="button"
            variant="destructive"
          >
            <ShieldOffIcon aria-hidden className="size-3.5" />
            {t("capabilities.plugins.guardEscape.disableAllHooks")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
