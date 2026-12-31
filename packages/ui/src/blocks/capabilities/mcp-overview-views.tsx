import type { CapabilityOrigin } from "@workspace/shared/plugin";
import { Badge } from "@workspace/ui/components/badge";
import { cn } from "@workspace/ui/lib/utils";
import { Fragment } from "react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingItem,
  SettingItemActions,
  SettingSeparator,
} from "../settings/setting-frame";
import { CapabilityOriginBadge } from "./plugins/plugin-badges";

export type McpOverviewLayout = "cards" | "list";

export type McpOverviewItem = {
  readonly key: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly origin: CapabilityOrigin;
  readonly transportType: string;
  readonly isLocalDev?: boolean;
  readonly recommendedDirect?: boolean;
  readonly ownerName?: string;
  readonly statusLabel: string;
  readonly statusDot: string;
  readonly toolCount?: number;
  readonly error?: string;
  readonly onOpen?: () => void;
  readonly cardExtra?: ReactNode;
  readonly botAssignment?: ReactNode;
  readonly cardActions?: ReactNode;
  readonly listActions?: ReactNode;
};

function McpBadges({
  includeExtra = false,
  item,
}: {
  readonly includeExtra?: boolean;
  readonly item: McpOverviewItem;
}) {
  const { t } = useTranslation();

  return (
    <>
      <CapabilityOriginBadge
        isLocalDev={item.isLocalDev ?? false}
        origin={item.origin}
      />
      <Badge className="font-normal" variant="secondary">
        {item.transportType}
      </Badge>
      {item.recommendedDirect ? (
        <Badge
          className="border-info/30 bg-info/10 font-normal text-info"
          variant="outline"
        >
          {t("capabilities.mcp.exposure.recommendedDirect")}
        </Badge>
      ) : null}
      {item.ownerName ? (
        <Badge className="font-normal" variant="outline">
          {t("capabilities.mcp.fromPlugin", { plugin: item.ownerName })}
        </Badge>
      ) : null}
      {includeExtra && item.cardExtra ? (
        <span className="relative z-20 inline-flex">{item.cardExtra}</span>
      ) : null}
    </>
  );
}

function McpStatus({ item }: { readonly item: McpOverviewItem }) {
  const { t } = useTranslation();

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-muted-foreground text-xs">
      <span className="inline-flex items-center gap-1.5">
        <span className={cn("size-2 shrink-0 rounded-full", item.statusDot)} />
        {item.statusLabel}
      </span>
      {item.toolCount ? (
        <span>
          ·{" "}
          {t("settings.mcp.toolCount", {
            count: item.toolCount,
          })}
        </span>
      ) : null}
      {item.error ? (
        <span className="truncate text-destructive" title={item.error}>
          · {item.error}
        </span>
      ) : null}
    </div>
  );
}

function McpTitle({
  interactive = true,
  item,
}: {
  readonly interactive?: boolean;
  readonly item: McpOverviewItem;
}) {
  const className = cn(
    "font-medium text-sm",
    item.enabled ? "text-foreground" : "text-muted-foreground"
  );

  if (!interactive || !item.onOpen) {
    return <span className={className}>{item.name}</span>;
  }

  return (
    <button
      className={cn(
        "cursor-pointer text-left after:absolute after:inset-0 after:z-10 after:content-[''] focus-visible:outline-1 focus-visible:outline-primary",
        className
      )}
      onClick={item.onOpen}
      type="button"
    >
      {item.name}
    </button>
  );
}

function McpRowContent({ item }: { readonly item: McpOverviewItem }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <McpTitle interactive={false} item={item} />
        <McpBadges item={item} />
      </div>
      <McpStatus item={item} />
    </>
  );
}

/** The Card view of the MCP Servers section. */
export function McpOverviewCards({
  items,
}: {
  readonly items: readonly McpOverviewItem[];
}) {
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {items.map((item) => (
        <li className="min-w-0" key={item.key}>
          <article className="relative flex h-full flex-col rounded-xl border border-border bg-card p-3 transition-[border-color,box-shadow] hover:border-border-strong hover:shadow-sm">
            <h2 className="min-w-0 break-words">
              <McpTitle item={item} />
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <McpBadges includeExtra item={item} />
            </div>
            <div className="mt-2">
              <McpStatus item={item} />
            </div>
            <div className="relative z-20 mt-auto flex flex-wrap items-center gap-2 pt-4">
              {item.botAssignment}
              <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
                {item.cardActions}
              </div>
            </div>
          </article>
        </li>
      ))}
    </ul>
  );
}

/** The List view of the MCP Servers section. */
export function McpOverviewList({
  items,
}: {
  readonly items: readonly McpOverviewItem[];
}) {
  return (
    <SettingGroup>
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {index > 0 ? <SettingSeparator /> : null}
          <SettingItem
            className="transition-colors first:rounded-t-[inherit] last:rounded-b-[inherit] hover:bg-accent/50"
            variant="muted"
          >
            {item.onOpen ? (
              <button
                className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left focus-visible:rounded-sm focus-visible:outline-1 focus-visible:outline-ring"
                onClick={item.onOpen}
                type="button"
              >
                <McpRowContent item={item} />
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <McpRowContent item={item} />
              </div>
            )}
            <SettingItemActions className="flex shrink-0 flex-wrap items-center gap-1.5">
              {item.botAssignment}
              {item.listActions}
            </SettingItemActions>
          </SettingItem>
        </Fragment>
      ))}
    </SettingGroup>
  );
}
