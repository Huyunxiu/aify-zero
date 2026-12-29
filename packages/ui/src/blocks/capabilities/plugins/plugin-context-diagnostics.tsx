import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { CapabilityScope } from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import { CheckIcon, ExternalLinkIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/transport/orpc";
import { useTranslation } from "react-i18next";

import {
  PluginDiagnosticCard,
  usePluginDiagnosticActions,
} from "./plugin-diagnostics-tab";

export type PluginContextDiagnosticsProps = {
  readonly sessionId?: string;
  readonly botId?: string;
  readonly projectId?: string;
  readonly compact?: boolean;
};

/** Contextual effective-chain diagnostics for a Bot, Project, or active Session. */
export function PluginContextDiagnostics({
  sessionId,
  botId,
  projectId,
  compact = false,
}: PluginContextDiagnosticsProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const query = useQuery({
    queryKey: [
      "plugin-diagnostics-context",
      sessionId ?? "",
      botId ?? "",
      projectId ?? "",
    ],
    enabled: Boolean(sessionId || botId || projectId),
    queryFn: async () =>
      await client.plugin.diagnosticsContext({
        ...(sessionId ? { sessionId } : {}),
        ...(botId ? { botId } : {}),
        ...(projectId ? { projectId } : {}),
      }),
  });

  const actionMutation = usePluginDiagnosticActions({
    onOpenConfig: (
      installId: string | undefined,
      scope?: CapabilityScope,
      scopeId?: string,
      canonicalId?: string
    ) => {
      const scopeSearch = {
        ...(scope ? { scope } : {}),
        ...(scope === "bot" && scopeId ? { botId: scopeId } : {}),
        ...(scope === "project" && scopeId ? { projectId: scopeId } : {}),
      };

      if (installId) {
        void navigate({
          params: { installId },
          search: { tab: "config", ...scopeSearch },
          to: "/capabilities/plugins/$installId",
        });
        return;
      }
      if (canonicalId) {
        void navigate({
          search: { canonicalId, tab: "config", ...scopeSearch },
          to: "/capabilities/plugins/repo-local",
        });
      }
    },
  });

  const report = query.data;
  const items = report?.items ?? [];

  return (
    <div className="flex flex-col gap-2.5">
      {compact ? null : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm">
              {t("capabilities.plugins.context.title")}
            </span>
            {report?.trustState && report.trustState !== "not-required" ? (
              <Badge className="font-normal" variant="outline">
                {t("capabilities.plugins.context.trustState", {
                  state: t(
                    `capabilities.plugins.trust.states.${report.trustState}`
                  ),
                })}
              </Badge>
            ) : null}
          </div>
          <Button
            onClick={() => {
              void navigate({ to: "/capabilities/plugins" });
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            <ExternalLinkIcon aria-hidden className="size-3.5" />
            {t("capabilities.plugins.context.openCapabilities")}
          </Button>
        </div>
      )}

      {query.isLoading ? (
        <div className="py-4 text-center text-muted-foreground text-xs">
          {t("capabilities.loading")}
        </div>
      ) : items.length === 0 ? (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-muted-foreground text-xs">
          <CheckIcon aria-hidden className="size-3.5 text-success" />
          <span>{t("capabilities.plugins.drawer.diagnostics.empty")}</span>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {items.map((item) => (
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
    </div>
  );
}
