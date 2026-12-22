import type { QueryClient } from "@tanstack/react-query";
import {
  BOTS_CHANGED_MESSAGE_TYPE,
  parseBotsChanged,
} from "@workspace/shared/ws-protocol";
import type { BotsChangedData } from "@workspace/shared/ws-protocol";

import { useChannelStore } from "../stores/channel";

/**
 * Remove cached views of a Bot.
 *
 * `inactive` leaves a mounted view in place. Use it for a delete event so a
 * mounted settings view does not refetch a Bot that no longer exists.
 */
export function removeBotQueries(
  queryClient: QueryClient,
  botId: string,
  type: "all" | "inactive" = "all"
): void {
  queryClient.removeQueries({ queryKey: ["bot", botId], type });
  queryClient.removeQueries({ queryKey: ["bot-skills", botId], type });
  queryClient.removeQueries({ queryKey: ["bot-mcp-status", botId], type });
}

/**
 * Refresh Bot views when a Bot changes.
 *
 * A created or updated Bot invalidates the list, the Delegation candidates,
 * the Capabilities assignments, and the open Bot settings. A deleted Bot
 * removes inactive Bot caches instead of invalidating them, because an
 * invalidated query would request a Bot that no longer exists.
 */
export function invalidateBots(
  queryClient: QueryClient,
  data: BotsChangedData
): void {
  void queryClient.invalidateQueries({ queryKey: ["list_bots"] });
  void queryClient.invalidateQueries({
    queryKey: ["bot-delegation-candidates"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["capability-assignments"],
  });

  if (data.botId === undefined) {
    return;
  }

  if (data.action === "deleted") {
    removeBotQueries(queryClient, data.botId, "inactive");
    return;
  }

  void queryClient.invalidateQueries({ queryKey: ["bot", data.botId] });
}

/**
 * Refresh the Bot views when the server says a Bot changed.
 *
 * It listens on the channel directly: two changes in one tick are two messages,
 * and a reader of `lastMessage` would see only the second one.
 *
 * @param queryClient - The client that holds the Bot queries.
 * @returns A function that stops listening.
 */
export function subscribeBotsChanged(queryClient: QueryClient): () => void {
  return useChannelStore.getState().listen((message) => {
    if (message.type !== BOTS_CHANGED_MESSAGE_TYPE) {
      return;
    }

    let data: BotsChangedData;

    try {
      data = parseBotsChanged(message.data);
    } catch {
      // An unknown payload is not a reason to refresh a wrong key.
      return;
    }

    invalidateBots(queryClient, data);
  });
}
