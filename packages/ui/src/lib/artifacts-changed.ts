import type { QueryClient } from "@tanstack/react-query";
import {
  ARTIFACTS_CHANGED_MESSAGE_TYPE,
  parseArtifactsChanged,
} from "@workspace/shared/ws-protocol";
import type { ArtifactsChangedData } from "@workspace/shared/ws-protocol";

import { useChannelStore } from "../stores/channel";

/** Invalidate the Artifact queries for one session change. */
export async function invalidateArtifacts(
  queryClient: QueryClient,
  data: ArtifactsChangedData
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: ["artifacts", data.sessionId],
    }),
    queryClient.invalidateQueries({
      queryKey:
        data.artifactId === undefined
          ? ["artifact-detail"]
          : ["artifact-detail", data.artifactId],
    }),
    queryClient.invalidateQueries({ queryKey: ["bot-artifacts"] }),
  ]);
}

/** Listen for `artifacts.changed` broadcasts over the app WebSocket channel. */
export function subscribeArtifactsChanged(
  queryClient: QueryClient
): () => void {
  return useChannelStore.getState().listen((message) => {
    if (message.type !== ARTIFACTS_CHANGED_MESSAGE_TYPE) {
      return;
    }

    let data: ArtifactsChangedData;
    try {
      data = parseArtifactsChanged(message.data);
    } catch {
      return;
    }

    void invalidateArtifacts(queryClient, data);
  });
}
