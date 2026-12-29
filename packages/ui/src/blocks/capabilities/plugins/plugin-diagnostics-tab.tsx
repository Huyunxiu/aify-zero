import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import type {
  CapabilityScope,
  PluginDiagnosticAction,
  PluginDiagnosticItem,
} from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import { toast } from "@workspace/ui/components/toast";
import {
  ArrowUpRightIcon,
  CheckIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { DiagnosticSeverityBadge } from "./plugin-badges";
import {
  formatPinLabel,
  invalidatePluginQueries,
  matchesPluginDiagnostic,
} from "./plugin-queries";
import type { PluginOverviewItem } from "./plugin-queries";

export type PluginDiagnosticsTabProps = {
  readonly plugin: PluginOverviewItem;
  readonly globalDiagnostics: readonly PluginDiagnosticItem[];
  readonly contextDiagnostics?: readonly PluginDiagnosticItem[];
  readonly onOpenConfigTab: (scope?: CapabilityScope, scopeId?: string) => void;
  readonly onOpenUpgrade: () => void;
};

/** Shared diagnostic action runner used in the plugin detail page and contextual views. */
export function usePluginDiagnosticActions(options: {
  readonly onOpenConfig?: (
    installId: string | undefined,
    scope?: CapabilityScope,
    scopeId?: string,
    canonicalId?: string
  ) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const runActionMutation = useMutation({
    mutationFn: async (action: PluginDiagnosticAction) => {
      switch (action.kind) {
        case "disable-local-override": {
          if (action.skillName) {
            await client.skill.setGlobalEnabled({
              name: action.skillName,
              enabled: false,
            });
          }
          break;
        }
        case "rename-runtime-name": {
          if (action.installId && action.suggestedRuntimeName) {
            await client.plugin.setRuntimeName({
              installId: action.installId,
              runtimeName: action.suggestedRuntimeName,
            });
          }
          break;
        }
        case "disable-component": {
          if (action.installId && action.componentKey) {
            await client.plugin.setComponentEnabled({
              installId: action.installId,
              componentKey: action.componentKey,
              enabled: false,
              confirmGuardHook: true,
            });
          }
          break;
        }
        case "disable-plugin": {
          if (action.installId) {
            await client.plugin.setEnabled({
              installId: action.installId,
              enabled: false,
            });
          }
          break;
        }
        case "refetch-pin": {
          if (action.installId) {
            await client.plugin.repairFromPin({
              installId: action.installId,
            });
          }
          break;
        }
        case "rollback": {
          if (action.installId) {
            await client.plugin.rollback({
              installId: action.installId,
              includeCoordinatedDependencies: true,
            });
          }
          break;
        }
        case "open-config": {
          options.onOpenConfig?.(
            action.installId,
            action.scope,
            action.scopeId,
            action.canonicalId
          );
          return;
        }
        case "confirm-url-secret-inheritance": {
          if (
            action.installId &&
            (action.scope === "bot" || action.scope === "project") &&
            action.scopeId &&
            action.urlFingerprint
          ) {
            await client.plugin.confirmUrlSecretInheritance({
              installId: action.installId,
              scope: action.scope,
              scopeId: action.scopeId,
              urlFingerprint: action.urlFingerprint,
            });
          }
          break;
        }
        case "retry-mcp": {
          if (action.serverId) {
            await client.mcp.retry({
              id: action.serverId,
              ...(action.configFingerprint === undefined
                ? {}
                : { configFingerprint: action.configFingerprint }),
            });
          }
          break;
        }
        case "reload-plugin": {
          if (action.installId) {
            await client.plugin.reload({ installId: action.installId });
          }
          break;
        }
        default: {
          const unreachable: never = action.kind;
          throw new Error(
            `Unsupported diagnostic action: ${String(unreachable)}`
          );
        }
      }
      await invalidatePluginQueries(queryClient);
    },
    onSuccess: (_data, action) => {
      if (action.kind === "rollback") {
        toast({
          description: t(
            "capabilities.plugins.drawer.diagnostics.rollbackDone"
          ),
          type: "success",
        });
      }
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  return runActionMutation;
}

/** Diagnostic item list card shared between plugin detail and Bot/Project/Session views. */
export function PluginDiagnosticCard({
  item,
  busy,
  onRunAction,
}: {
  readonly item: PluginDiagnosticItem;
  readonly busy: boolean;
  readonly onRunAction: (action: PluginDiagnosticAction) => void;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-lg border p-3 text-xs",
        item.severity === "alert"
          ? "border-destructive/40 bg-destructive/10"
          : "border-info/30 bg-info/10"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">{item.title}</span>
        <div className="flex items-center gap-1.5">
          <Badge className="font-mono font-normal" variant="outline">
            {item.code}
          </Badge>
          <DiagnosticSeverityBadge severity={item.severity} />
        </div>
      </div>

      <p className="text-muted-foreground leading-relaxed">{item.message}</p>

      {item.actions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {item.actions.map((action) => (
            <Button
              disabled={busy}
              key={`${action.kind}:${action.label}`}
              onClick={() => {
                onRunAction(action);
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Diagnostics filter, remediation actions, integrity repair, and two-slot rollback tab. */
export function PluginDiagnosticsTab({
  plugin,
  globalDiagnostics,
  contextDiagnostics = [],
  onOpenConfigTab,
  onOpenUpgrade,
}: PluginDiagnosticsTabProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [viewFilter, setViewFilter] = useState<"all" | "global" | "session">(
    "all"
  );
  const [includeCoordinated, setIncludeCoordinated] = useState(true);

  const isManagedCopy = plugin.record.installMode === "managed-copy";
  const rollbackPreviewQuery = useQuery({
    queryKey: ["plugin-rollback-preview", plugin.record.installId],
    enabled: isManagedCopy,
    queryFn: async () =>
      await client.plugin.previewRollback({
        installId: plugin.record.installId,
      }),
  });

  const actionMutation = usePluginDiagnosticActions({
    onOpenConfig: (_installId, scope, scopeId) => {
      onOpenConfigTab(scope, scopeId);
    },
  });

  const rollbackMutation = useMutation({
    mutationFn: async () =>
      await client.plugin.rollback({
        installId: plugin.record.installId,
        includeCoordinatedDependencies: includeCoordinated,
      }),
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

  const verifyIntegrityMutation = useMutation({
    mutationFn: async () =>
      await client.plugin.verifyIntegrity({
        installId: plugin.record.installId,
      }),
    onSuccess: async (result) => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: result.intact
          ? t("capabilities.plugins.drawer.diagnostics.integrityOk")
          : t("capabilities.plugins.drawer.diagnostics.integrityFailed"),
        type: result.intact ? "success" : "error",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const repairMutation = useMutation({
    mutationFn: async () =>
      await client.plugin.repairFromPin({
        installId: plugin.record.installId,
      }),
    onSuccess: async () => {
      await invalidatePluginQueries(queryClient);
      toast({
        description: t("capabilities.plugins.drawer.diagnostics.integrityOk"),
        type: "success",
      });
    },
    onError: (error: unknown) => {
      toast({ description: getErrorMessage(error), type: "error" });
    },
  });

  const ownGlobal = globalDiagnostics.filter((item) =>
    matchesPluginDiagnostic(item, plugin)
  );
  const ownContext = contextDiagnostics.filter((item) =>
    matchesPluginDiagnostic(item, plugin)
  );

  const visibleDiagnostics: PluginDiagnosticItem[] =
    viewFilter === "global"
      ? ownGlobal
      : viewFilter === "session"
        ? ownContext
        : [
            ...ownGlobal,
            ...ownContext.filter(
              (ctx) => !ownGlobal.some((glob) => glob.id === ctx.id)
            ),
          ];

  const rollbackPreview = rollbackPreviewQuery.data;

  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            onValueChange={(next) => {
              if (next === "all" || next === "global" || next === "session") {
                setViewFilter(next);
              }
            }}
            size="sm"
            value={viewFilter}
          >
            <SegmentedControlItem value="all">
              {t("capabilities.plugins.drawer.diagnostics.filterAll")}
            </SegmentedControlItem>
            <SegmentedControlItem value="global">
              {t("capabilities.plugins.drawer.diagnostics.filterGlobal")}
            </SegmentedControlItem>
            <SegmentedControlItem value="session">
              {t("capabilities.plugins.drawer.diagnostics.filterSession")}
            </SegmentedControlItem>
          </SegmentedControl>

          {isManagedCopy ? (
            <div className="flex items-center gap-1.5">
              <Button
                loading={verifyIntegrityMutation.isPending}
                onClick={() => {
                  verifyIntegrityMutation.mutate();
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <ShieldCheckIcon aria-hidden className="size-3.5" />
                {t("capabilities.plugins.actions.verifyIntegrity")}
              </Button>
              {plugin.record.status === "quarantined" ? (
                <Button
                  loading={repairMutation.isPending}
                  onClick={() => {
                    repairMutation.mutate();
                  }}
                  size="sm"
                  type="button"
                >
                  <RefreshCwIcon aria-hidden className="size-3.5" />
                  {t("capabilities.plugins.actions.repairFromPin")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        {visibleDiagnostics.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-3 text-muted-foreground text-xs">
            <CheckIcon aria-hidden className="size-3.5 text-success" />
            <span>{t("capabilities.plugins.drawer.diagnostics.empty")}</span>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {visibleDiagnostics.map((item) => (
              <PluginDiagnosticCard
                busy={actionMutation.isPending}
                item={item}
                key={item.id}
                onRunAction={(action) => {
                  actionMutation.mutate(action);
                }}
              />
            ))}
          </div>
        )}
      </section>

      {isManagedCopy ? (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
              {t("capabilities.plugins.drawer.diagnostics.revisionsTitle")}
            </h3>
            <Button onClick={onOpenUpgrade} size="sm" type="button">
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
              {t("capabilities.plugins.actions.upgrade")}
            </Button>
          </div>

          <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-xs">
            <div className="flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium font-mono text-foreground">
                    {formatPinLabel(
                      plugin.record.pin,
                      t("capabilities.plugins.pinLocal")
                    )}
                  </span>
                  <Badge
                    className="border-success/30 bg-success/10 font-normal text-success"
                    variant="outline"
                  >
                    {t("capabilities.plugins.drawer.diagnostics.activeSlot")}
                  </Badge>
                </div>
                <span className="truncate font-mono text-muted-foreground">
                  {plugin.record.activeRevision}
                  {plugin.record.pin.integrity
                    ? ` · ${plugin.record.pin.integrity.slice(0, 20)}…`
                    : ""}
                </span>
              </div>
            </div>

            {plugin.record.previousRevision ? (
              <div className="flex flex-col gap-2 px-3 py-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium font-mono text-foreground">
                        {rollbackPreview?.targetPin
                          ? formatPinLabel(
                              rollbackPreview.targetPin,
                              t("capabilities.plugins.pinLocal")
                            )
                          : plugin.record.previousRevision}
                      </span>
                      <Badge className="font-normal" variant="outline">
                        {t(
                          "capabilities.plugins.drawer.diagnostics.previousSlot"
                        )}
                      </Badge>
                    </div>
                    <span className="truncate font-mono text-muted-foreground">
                      {plugin.record.previousRevision}
                    </span>
                  </div>

                  <Button
                    disabled={
                      rollbackPreviewQuery.isLoading ||
                      rollbackPreview?.canRollback === false ||
                      rollbackMutation.isPending
                    }
                    loading={rollbackMutation.isPending}
                    onClick={() => {
                      rollbackMutation.mutate();
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <RotateCcwIcon aria-hidden className="size-3.5" />
                    {t(
                      "capabilities.plugins.drawer.diagnostics.rollbackConfirm",
                      {
                        version: rollbackPreview?.targetPin
                          ? formatPinLabel(
                              rollbackPreview.targetPin,
                              t("capabilities.plugins.pinLocal")
                            )
                          : plugin.record.previousRevision,
                      }
                    )}
                  </Button>
                </div>

                {rollbackPreview &&
                rollbackPreview.coordinatedDependencies.length > 0 ? (
                  <label className="flex cursor-pointer items-center gap-2 text-muted-foreground text-xs">
                    <Checkbox
                      checked={includeCoordinated}
                      onCheckedChange={(checked) => {
                        setIncludeCoordinated(checked === true);
                      }}
                    />
                    <span>
                      {t(
                        "capabilities.plugins.drawer.diagnostics.rollbackCoordinated",
                        {
                          count: rollbackPreview.coordinatedDependencies.length,
                        }
                      )}
                    </span>
                  </label>
                ) : null}

                {rollbackPreview && rollbackPreview.blockers.length > 0 ? (
                  <div className="flex flex-col gap-1 rounded-md border border-destructive/30 bg-destructive/10 p-2 text-destructive">
                    {rollbackPreview.blockers.map((blocker) => (
                      <span
                        className="flex items-center gap-1.5"
                        key={blocker.reason}
                      >
                        <TriangleAlertIcon
                          aria-hidden
                          className="size-3 shrink-0"
                        />
                        {blocker.blockingPlugins.length > 0
                          ? t(
                              "capabilities.plugins.drawer.diagnostics.rollbackBlocked",
                              {
                                plugins: blocker.blockingPlugins.join(", "),
                              }
                            )
                          : blocker.reason}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="px-3 py-2.5 text-muted-foreground">
                {t("capabilities.plugins.drawer.diagnostics.noRollbackSlot")}
              </div>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
