import type { QueryClient } from "@tanstack/react-query";
import {
  ARTIFACTS_CHANGED_MESSAGE_TYPE,
  parseArtifactsChanged,
} from "@workspace/shared/ws-protocol";
import type { ArtifactsChangedData } from "@workspace/shared/ws-protocol";

import { useChannelStore } from "../stores/channel";

/** Invalidate session Artifact queries when the server reports an Artifact change. */
export function invalidateArtifacts(
  queryClient: QueryClient,
  data: ArtifactsChangedData
): void {
  void queryClient.invalidateQueries({
    queryKey: ["artifacts", data.sessionId],
  });
  if (data.artifactId !== undefined) {
    void queryClient.invalidateQueries({
      queryKey: ["artifact-detail", data.artifactId],
    });
  } else {
    void queryClient.invalidateQueries({ queryKey: ["artifact-detail"] });
  }
  void queryClient.invalidateQueries({ queryKey: ["bot-artifacts"] });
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

    invalidateArtifacts(queryClient, data);
  });
}
