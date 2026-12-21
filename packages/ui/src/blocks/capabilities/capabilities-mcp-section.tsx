import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getErrorMessage } from "@workspace/shared/errors";
import { Input } from "@workspace/ui/components/input";
import { toast } from "@workspace/ui/components/toast";
import { SearchIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/orpc";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { McpServerManager } from "../mcp/mcp-server-manager";
import type { McpServerRow } from "../mcp/mcp-server-manager";
import { computeNextBotMcpConfig, isBotUsingGlobalMcp } from "./bot-assignment";
import type { CapabilityAssignmentBot } from "./bot-assignment";
import { BotAssignmentPopover } from "./bot-assignment-popover";

/** Global MCP Servers section inside `/capabilities/mcp`. */
export function CapabilitiesMcpSection() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");
  const [busyBotId, setBusyBotId] = useState<string | null>(null);

  const serversQuery = useQuery({
    queryKey: ["settings"],
    queryFn: async () => await client.setting.get(),
    select: (data) => data.mcpServers ?? [],
  });

  const statusQuery = useQuery({
    queryKey: ["mcp-status"],
    queryFn: async () => await client.mcp.statuses(),
    refetchInterval: 15_000,
  });

  const assignmentsQuery = useQuery({
    queryKey: ["capability-assignments"],
    queryFn: async () => await client.bot.listCapabilityAssignments(),
  });

  const saveMutation = useMutation({
    mutationFn: async (mcpServers: McpServerRow[]) =>
      await client.setting.update({ mcpServers }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["settings"] });
      void queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
      void queryClient.invalidateQueries({ queryKey: ["bot-mcp-status"] });
    },
  });

  const authorizeMutation = useMutation({
    mutationFn: async (id: string) => await client.mcp.authorize({ id }),
    onSuccess: (result) => {
      if (result.url !== undefined) {
        window.open(result.url, "_blank", "noopener,noreferrer");
      }
      void queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => await client.mcp.revoke({ id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["mcp-status"] });
    },
  });

  const servers = serversQuery.data ?? [];
  const bots = assignmentsQuery.data?.bots ?? [];
  const allServerIds = servers.map((server) => server.id);

  const handleToggleBot = async (
    serverId: string,
    bot: CapabilityAssignmentBot,
    checked: boolean
  ) => {
    const { mcp: nextMcp, modeChangedFromAll } = computeNextBotMcpConfig(
      bot.mcp,
      serverId,
      checked,
      allServerIds
    );
    setBusyBotId(bot.id);
    try {
      await client.bot.updateGlobalMcp({
        botId: bot.id,
        globalMode: nextMcp.globalMode,
        globalServerIds: nextMcp.globalServerIds,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["capability-assignments"] }),
        queryClient.invalidateQueries({ queryKey: ["bots"] }),
        queryClient.invalidateQueries({ queryKey: ["bot-mcp-status", bot.id] }),
      ]);
      if (modeChangedFromAll) {
        toast({
          description: t("capabilities.bots.convertedFromAll", {
            bot: bot.name,
          }),
          type: "info",
        });
      }
    } catch (error) {
      toast({ description: getErrorMessage(error), type: "error" });
    } finally {
      setBusyBotId(null);
    }
  };

  return (
    <McpServerManager
      headerStart={
        <div className="relative w-48 lg:w-56">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={t("capabilities.mcp.search")}
            className="h-8 pl-8 text-sm"
            onChange={(event) => {
              setSearchQuery(event.target.value);
            }}
            placeholder={t("capabilities.mcp.search")}
            value={searchQuery}
          />
        </div>
      }
      isAuthorizing={authorizeMutation.isPending}
      isRevoking={revokeMutation.isPending}
      isSaving={saveMutation.isPending}
      onAuthorize={async (id) => await authorizeMutation.mutateAsync(id)}
      onRevoke={async (id) => await revokeMutation.mutateAsync(id)}
      onSaveServers={async (nextServers) => {
        await saveMutation.mutateAsync(nextServers);
      }}
      onTestServer={async (server) => await client.mcp.test(server)}
      renderServerExtra={(server) => (
        <BotAssignmentPopover
          bots={bots}
          busyBotId={busyBotId}
          isAllMode={(bot) => bot.mcp.globalMode === "all"}
          isUsing={(bot) => isBotUsingGlobalMcp(bot.mcp, server.id)}
          label={`${t("capabilities.bots.assignTitle")} ${server.name}`}
          onToggle={(bot, checked) => {
            void handleToggleBot(server.id, bot, checked);
          }}
        />
      )}
      searchQuery={searchQuery}
      servers={servers}
      statuses={statusQuery.data ?? []}
      title={t("capabilities.sections.mcp")}
    />
  );
}
