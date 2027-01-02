import { eventIteratorToUnproxiedDataStream } from "@orpc/client";
import type { QueryClient } from "@tanstack/react-query";
import type { ViewProjection } from "@workspace/agent-client";

import type {
  BackgroundActivityTransport,
  SessionTransport,
} from "../session/session-client";
import { client, queryClient } from "./orpc";

/** Slice of the oRPC session client required by {@link createOrpcSessionTransport}. */
export type OrpcSessionRpc = Pick<
  typeof client.session,
  | "listSessionTranscript"
  | "listTurnSteps"
  | "getSession"
  | "streamSessionEvents"
  | "createSession"
  | "resumeSession"
  | "continueSession"
  | "stopSession"
  | "listInboxItems"
  | "enqueueInboxItem"
  | "cancelInboxItem"
  | "clearInboxItems"
  | "listSessionActivities"
  | "stopSessionSubagent"
  | "respondSessionSubagentApproval"
  | "killSessionJob"
  | "streamJobOutput"
  | "cancelSessionTimer"
>;

export type CreateOrpcSessionTransportOptions = {
  rpcClient?: OrpcSessionRpc;
  queryClient?: QueryClient;
  /** When true, omits write capabilities (used by read-only Subagent View). */
  readOnly?: boolean;
};

export const sessionTranscriptQueryKey = (
  sessionId: string,
  projection?: ViewProjection
) =>
  projection === undefined
    ? (["listSessionTranscript", sessionId] as const)
    : (["listSessionTranscript", sessionId, projection] as const);

/**
 * Production oRPC adapter implementing {@link SessionTransport}.
 *
 * Centralizes QueryClient caching for initial `listSessionTranscript` pages,
 * cursor forwarding (`since`) for `streamSessionEvents`, per-turn step page
 * reads, and typed `createSession` / `stopSession` / inbox requests.
 */
export function createOrpcSessionTransport(
  options?: CreateOrpcSessionTransportOptions
): SessionTransport {
  const rpcClient = options?.rpcClient ?? client.session;
  const qc = options?.queryClient ?? queryClient;

  /** One aggregate read, six controls, and one raw output stream. */
  const activities: BackgroundActivityTransport = {
    list: async ({ sessionId }) =>
      await rpcClient.listSessionActivities({ sessionId }),
    stopSubagent: async ({ sessionId, subagentSessionId }) =>
      await rpcClient.stopSessionSubagent({ sessionId, subagentSessionId }),
    respondSubagentApproval: async ({
      sessionId,
      subagentSessionId,
      approvals,
    }) =>
      await rpcClient.respondSessionSubagentApproval({
        sessionId,
        subagentSessionId,
        approvals,
      }),
    killJob: async ({ sessionId, jobId }) =>
      await rpcClient.killSessionJob({ sessionId, jobId }),
    cancelTimer: async ({ sessionId, timerId }) =>
      await rpcClient.cancelSessionTimer({ sessionId, timerId }),
    openJobOutput: async ({ sessionId, jobId, fromByte, abortSignal }) => {
      const stream = await rpcClient.streamJobOutput(
        {
          sessionId,
          jobId,
          ...(fromByte === undefined ? {} : { fromByte }),
        },
        { signal: abortSignal }
      );

      return eventIteratorToUnproxiedDataStream(stream);
    },
  };

  const base: SessionTransport = {
    activities,
    loadTranscript: async ({ sessionId, beforeTurnId, limit, projection }) => {
      if (beforeTurnId === undefined && limit === undefined) {
        return await qc.fetchQuery({
          queryKey: sessionTranscriptQueryKey(sessionId, projection),
          queryFn: async ({ signal }) =>
            await rpcClient.listSessionTranscript(
              {
                sessionId,
                ...(projection === undefined ? {} : { projection }),
              },
              { signal }
            ),
        });
      }

      return await rpcClient.listSessionTranscript({
        sessionId,
        ...(beforeTurnId === undefined ? {} : { beforeTurnId }),
        ...(limit === undefined ? {} : { limit }),
        ...(projection === undefined ? {} : { projection }),
      });
    },
    loadTurnSteps: async ({
      sessionId,
      turnId,
      beforeStepSeq,
      afterStepSeq,
      limit,
    }) =>
      await rpcClient.listTurnSteps({
        sessionId,
        turnId,
        ...(beforeStepSeq === undefined ? {} : { beforeStepSeq }),
        ...(afterStepSeq === undefined ? {} : { afterStepSeq }),
        ...(limit === undefined ? {} : { limit }),
      }),
    getSessionStatus: async ({ sessionId }) => {
      const result = await rpcClient.getSession({ sessionId });
      return result.session?.status;
    },
    openEvents: async ({ sessionId, since, abortSignal }) => {
      const stream = await rpcClient.streamSessionEvents(
        {
          sessionId,
          ...(since === undefined ? {} : { since }),
        },
        { signal: abortSignal }
      );
      return eventIteratorToUnproxiedDataStream(stream);
    },
  };

  if (options?.readOnly === true) {
    // A read-only record cannot control another session's work, and its output
    // stream belongs to the session that owns it.
    return { ...base, activities: undefined };
  }

  return {
    ...base,
    write: {
      send: async ({ sessionId, turns, abortSignal, approvals, payload }) => {
        await rpcClient.createSession(
          {
            sessionId,
            turns: approvals?.length ? [] : turns.slice(-1),
            model: payload.model,
            ...(payload.modelEffort === undefined
              ? {}
              : { modelEffort: payload.modelEffort }),
            ...(payload.botId === undefined ? {} : { botId: payload.botId }),
            ...(payload.projectId === undefined
              ? {}
              : { projectId: payload.projectId }),
            ...(payload.computerId === undefined
              ? {}
              : { computerId: payload.computerId }),
            ...(payload.approvalPolicy === undefined
              ? {}
              : { approvalPolicy: payload.approvalPolicy }),
            ...(approvals === undefined ? {} : { approvals }),
          },
          { signal: abortSignal }
        );
      },
      resume: async ({ sessionId }) =>
        await rpcClient.resumeSession({ sessionId }),
      continueInterrupted: async ({ sessionId, model, modelEffort }) =>
        await rpcClient.continueSession({
          sessionId,
          ...(model === undefined ? {} : { model }),
          ...(modelEffort === undefined ? {} : { modelEffort }),
        }),
      stop: async ({ sessionId, keepSubagents }) =>
        await rpcClient.stopSession({
          sessionId,
          ...(keepSubagents === true ? { keepSubagents: true } : {}),
        }),
      inbox: {
        list: async ({ sessionId }) => {
          const result = await rpcClient.listInboxItems({ sessionId });
          return result.items;
        },
        enqueue: async (input) => await rpcClient.enqueueInboxItem(input),
        cancel: async ({ sessionId, itemId }) =>
          await rpcClient.cancelInboxItem({ sessionId, itemId }),
        clear: async ({ sessionId }) =>
          await rpcClient.clearInboxItems({ sessionId }),
      },
    },
  };
}

/** Shared production transport for interactive Session views. */
export const orpcSessionTransport = createOrpcSessionTransport();

/** Shared production transport for read-only Subagent View transcripts. */
export const orpcReadOnlySessionTransport = createOrpcSessionTransport({
  readOnly: true,
});
