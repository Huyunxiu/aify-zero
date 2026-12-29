import { useMutation, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import type { PluginDiagnosticItem } from "@workspace/shared/plugin";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@workspace/ui/components/alert-dialog";
import { Badge } from "@workspace/ui/components/badge";
import { Switch } from "@workspace/ui/components/switch";
import { toast } from "@workspace/ui/components/toast";
import {
  BotIcon,
  LayersIcon,
  Palette,
  PlugIcon,
  SparklesIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  invalidatePluginQueries,
  matchesPluginDiagnostic,
} from "./plugin-queries";
import type { PluginOverviewItem } from "./plugin-queries";

type PendingGuardConfirm =
  | { readonly kind: "component"; readonly componentKey: string }
  | { readonly kind: "mute-all" };

export type PluginComponentsTabProps = {
  readonly plugin: PluginOverviewItem;
  readonly globalDiagnostics?: readonly PluginDiagnosticItem[];
};

/** Component-level master toggles for Skills, MCP Servers, Plugin Hooks, and Phase 2 declarations. */
export function PluginComponentsTab({
  plugin,
  globalDiagnostics = [],
}: PluginComponentsTabProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [guardConfirm, setGuardConfirm] = useState<PendingGuardConfirm | null>(
    null
  );

  const isQuarantined = plugin.record.status === "quarantined";
  const allHooksMuted =
    plugin.hooks.length > 0 && plugin.hooks.every((hook) => hook.disabled);
  const hasEnabledGuardHook = plugin.hooks.some(
    (hook) => hook.isFailClosedGuard && !hook.disabled
  );

  const toggleComponentMutation = useMutation({
    mutationFn: async (input: {
      componentKey: string;
      enabled: boolean;
      confirmGuardHook?: boolean;
    }) =>
      await client.plugin.setComponentEnabled({
        installId: plugin.record.installId,
        ...input,
      }),
    onSuccess: async () => {
      setGuardConfirm(null);
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const muteAllHooksMutation = useMutation({
    mutationFn: async (input: { muted: boolean; confirmGuardHook?: boolean }) =>
      await client.plugin.setAllHooksMuted({
        installId: plugin.record.installId,
        ...input,
      }),
    onSuccess: async () => {
      setGuardConfirm(null);
      await invalidatePluginQueries(queryClient);
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const phase2Items: {
    readonly key: string;
    readonly name: string;
    readonly kind: "theme" | "ui" | "template";
  }[] = [
    ...(plugin.manifest?.themes ?? []).map((theme) => ({
      key: `theme:${theme.id}`,
      name: theme.displayName,
      kind: "theme" as const,
    })),
    ...(plugin.manifest?.ui?.toolViews ?? []).map((view) => ({
      key: `ui:tool:${view.id}`,
      name: view.title,
      kind: "ui" as const,
    })),
    ...(plugin.manifest?.ui?.panelTabs ?? []).map((tab) => ({
      key: `ui:tab:${tab.id}`,
      name: tab.title,
      kind: "ui" as const,
    })),
    ...(plugin.manifest?.ui?.pages ?? []).map((page) => ({
      key: `ui:page:${page.id}`,
      name: page.title,
      kind: "ui" as const,
    })),
    ...(plugin.manifest?.templates?.bots ?? []).map((entry, idx) => ({
      key: `template:bot:${idx}`,
      name:
        typeof entry === "string"
          ? entry
          : typeof entry.name === "string"
            ? entry.name
            : `bot-${idx + 1}`,
      kind: "template" as const,
    })),
    ...(plugin.manifest?.templates?.automations ?? []).map((entry, idx) => ({
      key: `template:automation:${idx}`,
      name:
        typeof entry === "string"
          ? entry
          : typeof entry.name === "string"
            ? entry.name
            : `automation-${idx + 1}`,
      kind: "template" as const,
    })),
  ];

  const totalCount =
    plugin.skills.length +
    plugin.mcpServers.length +
    plugin.hooks.length +
    phase2Items.length;

  const busy =
    toggleComponentMutation.isPending || muteAllHooksMutation.isPending;

  return (
    <div className="flex flex-col gap-3">
      {plugin.hooks.length > 0 ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2">
          <span className="font-medium text-sm">
            {t("capabilities.plugins.drawer.components.muteAllHooks")}
          </span>
          <Switch
            aria-label={t(
              "capabilities.plugins.drawer.components.muteAllHooks"
            )}
            checked={allHooksMuted}
            disabled={isQuarantined || busy}
            onCheckedChange={(muted) => {
              if (muted && hasEnabledGuardHook) {
                setGuardConfirm({ kind: "mute-all" });
                return;
              }
              muteAllHooksMutation.mutate({ muted });
            }}
          />
        </div>
      ) : null}

      {totalCount === 0 ? (
        <div className="rounded-lg border border-border bg-muted/20 px-3 py-6 text-center text-muted-foreground text-sm">
          {t("capabilities.plugins.drawer.components.empty")}
        </div>
      ) : (
        <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
          {plugin.skills.map((skill) => {
            const disambigDiag = globalDiagnostics.find(
              (diag) =>
                diag.code === "disambiguated" &&
                diag.componentType === "skill" &&
                matchesPluginDiagnostic(diag, plugin) &&
                (diag.componentKey === skill.componentKey ||
                  diag.details?.originalName === skill.name)
            );
            const resolvedName =
              typeof disambigDiag?.details?.resolvedName === "string"
                ? disambigDiag.details.resolvedName
                : undefined;

            return (
              <div
                className="flex items-center justify-between gap-3 px-3 py-2.5"
                key={skill.componentKey}
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <SparklesIcon
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-sm">
                        {resolvedName ?? skill.name}
                      </span>
                      <Badge className="font-normal" variant="secondary">
                        {t("capabilities.plugins.drawer.components.kind.skill")}
                      </Badge>
                      {resolvedName && resolvedName !== skill.name ? (
                        <Badge
                          className="border-warning/30 bg-warning/10 font-mono font-normal text-warning"
                          variant="outline"
                        >
                          {t(
                            "capabilities.plugins.drawer.components.originalName",
                            { name: skill.name }
                          )}
                        </Badge>
                      ) : null}
                    </div>
                    {skill.description ? (
                      <span className="line-clamp-2 text-muted-foreground text-xs">
                        {skill.description}
                      </span>
                    ) : null}
                  </div>
                </div>

                <Switch
                  aria-label={skill.name}
                  checked={!skill.disabled}
                  disabled={isQuarantined || busy}
                  onCheckedChange={(enabled) => {
                    toggleComponentMutation.mutate({
                      componentKey: skill.componentKey,
                      enabled,
                    });
                  }}
                  size="sm"
                />
              </div>
            );
          })}

          {plugin.mcpServers.map((server) => (
            <div
              className="flex items-center justify-between gap-3 px-3 py-2.5"
              key={server.componentKey}
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <PlugIcon
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium font-mono text-sm">
                      {server.runtimeName}
                    </span>
                    <Badge className="font-normal" variant="secondary">
                      {t("capabilities.plugins.drawer.components.kind.mcp")}
                    </Badge>
                    <Badge className="font-normal" variant="outline">
                      {server.transportType}
                    </Badge>
                    {server.runtimeName !== server.serverKey ? (
                      <Badge
                        className="border-warning/30 bg-warning/10 font-mono font-normal text-warning"
                        variant="outline"
                      >
                        {t(
                          "capabilities.plugins.drawer.components.originalName",
                          { name: server.serverKey }
                        )}
                      </Badge>
                    ) : null}
                  </div>
                </div>
              </div>

              <Switch
                aria-label={server.runtimeName}
                checked={!server.disabled}
                disabled={isQuarantined || busy}
                onCheckedChange={(enabled) => {
                  toggleComponentMutation.mutate({
                    componentKey: server.componentKey,
                    enabled,
                  });
                }}
                size="sm"
              />
            </div>
          ))}

          {plugin.hooks.map((hook) => (
            <div
              className="flex items-center justify-between gap-3 px-3 py-2.5"
              key={hook.hookKey}
            >
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <WrenchIcon
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium font-mono text-sm">
                      {hook.id ?? hook.event}
                    </span>
                    <Badge className="font-normal" variant="secondary">
                      {hook.event}
                    </Badge>
                    {hook.isFailClosedGuard ? (
                      <Badge
                        className="border-warning/30 bg-warning/10 font-normal text-warning"
                        variant="outline"
                      >
                        <TriangleAlertIcon aria-hidden className="size-3" />
                        {t(
                          "capabilities.plugins.drawer.components.guardHookBadge"
                        )}
                      </Badge>
                    ) : null}
                  </div>
                  <span className="truncate font-mono text-muted-foreground text-xs">
                    {hook.command}
                  </span>
                </div>
              </div>

              <Switch
                aria-label={hook.id ?? hook.hookKey}
                checked={!hook.disabled}
                disabled={isQuarantined || busy}
                onCheckedChange={(enabled) => {
                  if (!enabled && hook.isFailClosedGuard) {
                    setGuardConfirm({
                      kind: "component",
                      componentKey: hook.hookKey,
                    });
                    return;
                  }
                  toggleComponentMutation.mutate({
                    componentKey: hook.hookKey,
                    enabled,
                  });
                }}
                size="sm"
              />
            </div>
          ))}

          {phase2Items.map((item) => (
            <div
              className="flex items-center justify-between gap-3 px-3 py-2.5 opacity-75"
              key={item.key}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="text-muted-foreground">
                  {item.kind === "theme" ? (
                    <Palette aria-hidden className="size-3.5" />
                  ) : item.kind === "ui" ? (
                    <LayersIcon aria-hidden className="size-3.5" />
                  ) : (
                    <BotIcon aria-hidden className="size-3.5" />
                  )}
                </span>
                <span className="truncate font-medium text-sm">
                  {item.name}
                </span>
                <Badge className="font-normal" variant="secondary">
                  {t(
                    `capabilities.plugins.drawer.components.kind.${item.kind}`
                  )}
                </Badge>
                <Badge className="font-normal" variant="outline">
                  {t("capabilities.plugins.drawer.components.phase2Notice")}
                </Badge>
              </div>
              <Switch
                aria-label={item.name}
                checked={false}
                disabled
                size="sm"
              />
            </div>
          ))}
        </div>
      )}

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setGuardConfirm(null);
          }
        }}
        open={guardConfirm !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("capabilities.plugins.drawer.components.guardConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {guardConfirm?.kind === "mute-all"
                ? t(
                    "capabilities.plugins.drawer.components.guardConfirmMuteAll"
                  )
                : t("capabilities.plugins.drawer.components.guardConfirmBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("bots.actions.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (guardConfirm === null) {
                  return;
                }
                if (guardConfirm.kind === "mute-all") {
                  muteAllHooksMutation.mutate({
                    muted: true,
                    confirmGuardHook: true,
                  });
                } else {
                  toggleComponentMutation.mutate({
                    componentKey: guardConfirm.componentKey,
                    enabled: false,
                    confirmGuardHook: true,
                  });
                }
              }}
              variant="destructive"
            >
              {t("capabilities.plugins.drawer.components.guardConfirmAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
