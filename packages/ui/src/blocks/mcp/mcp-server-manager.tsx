import type { McpServerStatus } from "@workspace/agent-client";
import { mcpAuthType, mcpExposureType } from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Button } from "@workspace/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Switch } from "@workspace/ui/components/switch";
import {
  ChevronDown,
  KeyRound,
  LogOut,
  Pencil,
  PlusIcon,
  Trash,
} from "@workspace/ui/icons";
import type { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingGroup,
  SettingGroupHeader,
  SettingGroupTitle,
  SettingItem,
  SettingItemActions,
  SettingItemContent,
  SettingItemTitle,
  SettingSeparator,
} from "../settings/setting-frame";
import { McpServerDeleteDialog, McpServerDialog } from "./mcp-server-dialog";
import type { McpServerRow, McpTestResult } from "./mcp-server-dialog";

export type { McpServerRow, McpTestResult } from "./mcp-server-dialog";

export type McpStatusRow = Awaited<
  ReturnType<typeof client.mcp.statuses>
>[number];

export const STATUS_DOT: Record<McpServerStatus, string> = {
  idle: "bg-muted-foreground/40",
  connecting: "bg-amber-500",
  ready: "bg-emerald-500",
  degraded: "bg-warning",
  failed: "bg-destructive",
  "circuit-open": "bg-destructive",
  "needs-auth": "bg-amber-500",
};

export const STATUS_LABEL_KEY = {
  idle: "settings.mcp.status.idle",
  connecting: "settings.mcp.status.connecting",
  ready: "settings.mcp.status.ready",
  degraded: "settings.mcp.status.degraded",
  failed: "settings.mcp.status.failed",
  "circuit-open": "settings.mcp.status.circuitOpen",
  "needs-auth": "settings.mcp.status.needsAuth",
} as const satisfies Record<McpServerStatus, string>;

const MANY_RESIDENT_TOOLS = 50;

export type McpServerManagerProps = {
  title: string;
  servers: readonly McpServerRow[];
  statuses: readonly McpStatusRow[];
  takenNames?: readonly string[];
  cwdPlaceholder?: string;
  emptyText?: string;
  /** Display-only filter query; mutations always operate on the full `servers` list. */
  searchQuery?: string;
  headerStart?: React.ReactNode;
  renderServerExtra?: (server: McpServerRow) => React.ReactNode;
  isSaving?: boolean;
  onSaveServers: (nextServers: McpServerRow[]) => Promise<void>;
  onTestServer: (server: McpServerRow) => Promise<McpTestResult>;
  onAuthorize: (id: string) => Promise<unknown>;
  onRevoke: (id: string) => Promise<unknown>;
  isAuthorizing?: boolean;
  isRevoking?: boolean;
};

/** Filter MCP servers for display only; mutations always operate on the full list. */
export function filterMcpServers<T extends McpServerRow>(
  servers: readonly T[],
  searchQuery: string
): readonly T[] {
  const needle = searchQuery.trim().toLocaleLowerCase();
  if (needle === "") {
    return servers;
  }
  return servers.filter((server) => {
    const target =
      server.transport.type === "stdio"
        ? server.transport.command
        : server.transport.url;
    return `${server.name} ${server.transport.type} ${target}`
      .toLocaleLowerCase()
      .includes(needle);
  });
}

/**
 * Shared MCP server list, OAuth action menu, and add/edit/test dialog.
 *
 * Reused across global Capabilities and per-Bot private MCP configuration.
 */
export function McpServerManager({
  title,
  servers,
  statuses,
  takenNames = [],
  cwdPlaceholder,
  emptyText,
  searchQuery = "",
  headerStart,
  renderServerExtra,
  isSaving = false,
  onSaveServers,
  onTestServer,
  onAuthorize,
  onRevoke,
  isAuthorizing = false,
  isRevoking = false,
}: McpServerManagerProps) {
  const { t } = useTranslation();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingServer, setEditingServer] = useState<McpServerRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  const statusOf = (id: string) => statuses.find((row) => row.id === id);

  const openCreate = () => {
    setEditingServer(null);
    setDialogOpen(true);
  };

  const openEdit = (server: McpServerRow) => {
    setEditingServer(server);
    setDialogOpen(true);
  };

  const closeDialog = (open: boolean) => {
    setDialogOpen(open);
    if (!open) {
      setEditingServer(null);
    }
  };

  const removeServer = async (id: string) => {
    await onSaveServers(servers.filter((row) => row.id !== id));
    setDeleteTarget(null);
  };

  const visibleServers = filterMcpServers(servers, searchQuery);

  return (
    <div className="flex flex-col">
      <SettingGroupHeader className="flex-row items-center justify-between gap-2">
        {headerStart ?? (
          <SettingGroupTitle className="text-base">{title}</SettingGroupTitle>
        )}
        <Button size="sm" onClick={openCreate}>
          <PlusIcon />
          {t("settings.mcp.addServer")}
        </Button>
      </SettingGroupHeader>

      <SettingGroup>
        {servers.length === 0 ? (
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {emptyText ?? t("settings.mcp.empty")}
          </div>
        ) : visibleServers.length === 0 ? (
          <div className="flex h-20 items-center justify-center text-muted-foreground text-sm">
            {t("capabilities.noMatches")}
          </div>
        ) : (
          visibleServers.map((server, index) => {
            const status = statusOf(server.id);
            const label: McpServerStatus = status?.status ?? "idle";
            const isOAuth = mcpAuthType(server) === "oauth";

            return (
              <Fragment key={server.id}>
                {index > 0 ? <SettingSeparator /> : null}
                <SettingItem variant="muted">
                  <SettingItemContent>
                    <SettingItemTitle>
                      <span
                        className={cn(
                          "size-2 rounded-full",
                          STATUS_DOT[label] ?? STATUS_DOT.idle
                        )}
                      />
                      <span className="font-medium">{server.name}</span>
                      <Badge variant="secondary">{server.transport.type}</Badge>
                    </SettingItemTitle>
                    <div className="flex items-center gap-2 text-muted-foreground text-xs">
                      {status?.toolCount ? (
                        <span>
                          {t("settings.mcp.toolCount", {
                            count: status.toolCount,
                          })}
                          {mcpExposureType(server) === "direct" &&
                          status.toolCount > MANY_RESIDENT_TOOLS ? (
                            <span className="ml-2 text-amber-600">
                              {t("settings.mcp.manyTools")}
                            </span>
                          ) : null}
                        </span>
                      ) : null}

                      {isOAuth ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                className="h-7 gap-1 px-2 text-muted-foreground"
                                size="sm"
                                variant="ghost"
                              />
                            }
                          >
                            {status?.toolCount
                              ? t("settings.mcp.authMenu")
                              : t(STATUS_LABEL_KEY[label])}
                            <ChevronDown />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="start"
                            className="w-auto min-w-44"
                          >
                            <DropdownMenuItem
                              disabled={isAuthorizing}
                              onClick={() => {
                                void onAuthorize(server.id);
                              }}
                            >
                              <KeyRound />
                              {label === "needs-auth" || !status?.authorized
                                ? t("settings.mcp.authorize")
                                : t("settings.mcp.reauthorize")}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={!status?.authorized || isRevoking}
                              onClick={() => {
                                void onRevoke(server.id);
                              }}
                            >
                              <LogOut />
                              {t("settings.mcp.revoke")}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : status?.toolCount ? null : (
                        <span>{t(STATUS_LABEL_KEY[label])}</span>
                      )}
                    </div>
                    {status?.error ? (
                      <p className="text-destructive text-xs">{status.error}</p>
                    ) : null}
                  </SettingItemContent>
                  <SettingItemActions>
                    {renderServerExtra ? renderServerExtra(server) : null}
                    <Switch
                      aria-label={`${t("settings.mcp.enabled")} ${server.name}`}
                      checked={server.enabled ?? true}
                      disabled={isSaving}
                      onCheckedChange={(checked) => {
                        void onSaveServers(
                          servers.map((row) =>
                            row.id === server.id
                              ? { ...row, enabled: checked }
                              : row
                          )
                        );
                      }}
                    />
                    <Button
                      aria-label={`${t("edit")} ${server.name}`}
                      variant="ghost"
                      size="icon-sm"
                      disabled={isSaving}
                      onClick={() => {
                        openEdit(server);
                      }}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      aria-label={`${t("settings.mcp.delete")} ${server.name}`}
                      onClick={() => {
                        setDeleteTarget(server.id);
                      }}
                      size="icon-sm"
                      variant="ghost"
                    >
                      <Trash />
                    </Button>
                  </SettingItemActions>
                </SettingItem>
              </Fragment>
            );
          })
        )}
      </SettingGroup>

      {dialogOpen ? (
        <McpServerDialog
          cwdPlaceholder={cwdPlaceholder}
          editingServer={editingServer}
          key={editingServer?.id ?? "create"}
          onOpenChange={closeDialog}
          onSaveServers={onSaveServers}
          onTestServer={onTestServer}
          open
          servers={servers}
          takenNames={takenNames}
        />
      ) : null}

      <McpServerDeleteDialog
        isSaving={isSaving}
        onConfirm={() => {
          if (deleteTarget !== null) {
            void removeServer(deleteTarget);
          }
        }}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        open={deleteTarget !== null}
        serverName={servers.find((server) => server.id === deleteTarget)?.name}
      />
    </div>
  );
}
