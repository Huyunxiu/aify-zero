import type { QueryClient } from "@tanstack/react-query";
import {
  DELIVERABLES_CHANGED_MESSAGE_TYPE,
  parseDeliverablesChanged,
} from "@workspace/shared/ws-protocol";
import type { DeliverablesChangedData } from "@workspace/shared/ws-protocol";

import { useChannelStore } from "../../stores/channel";

/** Invalidate the Deliverable (`Outputs`) queries for one session change. */
export async function invalidateDeliverables(
  queryClient: QueryClient,
  data: DeliverablesChangedData
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: ["deliverables", data.sessionId],
    }),
    queryClient.invalidateQueries({
      queryKey:
        data.deliverableId === undefined
          ? ["deliverable-detail"]
          : ["deliverable-detail", data.deliverableId],
    }),
  ]);
}

/** Listen for `deliverables.changed` broadcasts over the app WebSocket channel. */
export function subscribeDeliverablesChanged(
  queryClient: QueryClient
): () => void {
  return useChannelStore.getState().listen((message) => {
    if (message.type !== DELIVERABLES_CHANGED_MESSAGE_TYPE) {
      return;
    }

    let data: DeliverablesChangedData;
    try {
      data = parseDeliverablesChanged(message.data);
    } catch {
      return;
    }

    void invalidateDeliverables(queryClient, data);
  });
}
