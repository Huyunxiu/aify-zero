import { TriangleAlertIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { CapabilityOriginBadge, PluginHealthBadge } from "./plugin-badges";
import type { PluginHealthState } from "./plugin-badges";
import type { PluginOverviewItem } from "./plugin-queries";

export type PluginOverviewLayout = "cards" | "list";

export type PluginOverviewOrigin = "builtin" | "plugin" | "registry";

export type PluginOverviewViewItem = {
  readonly plugin: PluginOverviewItem;
  readonly name: string;
  readonly origin: PluginOverviewOrigin;
  readonly health: PluginHealthState;
  readonly alertCount: number;
  readonly contributionCount: number;
  readonly summary: string;
  readonly pinLabel: string;
  readonly onOpen: () => void;
};

type RenderActions = (item: PluginOverviewViewItem) => ReactNode;

function PluginBadges({ item }: { readonly item: PluginOverviewViewItem }) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <CapabilityOriginBadge
        isLocalDev={item.plugin.record.installMode === "local-link"}
        origin={item.origin}
      />
      <PluginHealthBadge health={item.health} />
      <span className="font-mono text-muted-foreground text-xs">
        {item.pinLabel}
      </span>
      {item.alertCount > 0 ? (
        <span className="inline-flex items-center gap-1 text-warning text-xs tabular-nums">
          <TriangleAlertIcon aria-hidden className="size-3.5" />
          {t("capabilities.plugins.counts.diagnostics", {
            count: item.alertCount,
          })}
        </span>
      ) : null}
    </div>
  );
}

/** The Card view of the Plugins section. */
export function PluginCards({
  items,
  renderActions,
}: {
  readonly items: readonly PluginOverviewViewItem[];
  readonly renderActions: RenderActions;
}) {
  const { t } = useTranslation();

  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {items.map((item) => (
        <li className="min-w-0" key={item.plugin.record.installId}>
          <article className="flex h-full flex-col rounded-xl border border-border bg-card p-4 transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm">
            <h2 className="min-w-0 break-words">
              <button
                className={cn(
                  "text-left font-medium text-sm hover:underline focus-visible:outline-1 focus-visible:outline-primary",
                  item.plugin.record.enabled
                    ? "text-foreground"
                    : "text-muted-foreground"
                )}
                onClick={item.onOpen}
                type="button"
              >
                {item.name}
              </button>
            </h2>
            <div className="mt-2">
              <PluginBadges item={item} />
            </div>
            <p className="mt-2 line-clamp-2 break-words text-muted-foreground text-xs leading-5">
              {item.summary}
            </p>
            <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-4">
              <span className="text-muted-foreground text-xs">
                {t("capabilities.plugins.counts.contributions", {
                  count: item.contributionCount,
                })}
              </span>
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                {renderActions(item)}
              </div>
            </div>
          </article>
        </li>
      ))}
    </ul>
  );
}
