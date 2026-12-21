import type { QueryClient } from "@tanstack/react-query";
import {
  BOTS_CHANGED_MESSAGE_TYPE,
  parseBotsChanged,
} from "@workspace/shared/ws-protocol";
import type { BotsChangedData } from "@workspace/shared/ws-protocol";

import { useChannelStore } from "../stores/channel";

/**
 * Make every Bot view stale when a Bot changed.
 *
 * The list, the Delegation candidates, the Capabilities assignments, and the
 * open settings view read one Bot each, so a change to any of them must
 * refresh all four. A create or delete moves the candidates too, which is why
 * the key has no to-Bot part here.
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

  if (data.botId !== undefined) {
    void queryClient.invalidateQueries({ queryKey: ["bot", data.botId] });
  }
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
