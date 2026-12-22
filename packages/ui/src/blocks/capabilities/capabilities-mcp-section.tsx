import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Input } from "@workspace/ui/components/input";
import { SearchIcon } from "@workspace/ui/icons";
import { client } from "@workspace/ui/lib/orpc";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { McpServerManager } from "../mcp/mcp-server-manager";
import type { McpServerRow } from "../mcp/mcp-server-manager";
import { computeNextBotMcpConfig, isBotUsingGlobalMcp } from "./bot-assignment";
import {
  BotAssignmentPopover,
  useCapabilityBotToggle,
} from "./bot-assignment-popover";

export function CapabilitiesMcpSection() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchQuery, setSearchQuery] = useState("");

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

  const { busyBotIds, toggle: toggleBot } = useCapabilityBotToggle({
    botQueryKey: "bot-mcp-status",
    save: async (serverId, bot, checked) => {
      const { mcp: nextMcp, modeChangedFromAll } = computeNextBotMcpConfig(
        bot.mcp,
        serverId,
        checked,
        allServerIds
      );
      await client.bot.updateGlobalMcp({
        botId: bot.id,
        globalMode: nextMcp.globalMode,
        globalServerIds: nextMcp.globalServerIds,
      });
      return { modeChangedFromAll };
    },
  });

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
          busyBotIds={busyBotIds}
          isAllMode={(bot) => bot.mcp.globalMode === "all"}
          isUsing={(bot) => isBotUsingGlobalMcp(bot.mcp, server.id)}
          label={`${t("capabilities.bots.assignTitle")} ${server.name}`}
          onToggle={(bot, checked) => {
            void toggleBot(server.id, bot, checked);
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
