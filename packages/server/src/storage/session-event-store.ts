import type { ActionPayload } from "@workspace/agent-client";
import type { AgentStore } from "@workspace/agent/store";

import type { SessionEventLog } from "./event-log/types";
import { DEFAULT_SESSION_EVENT_PAGE_SIZE } from "./event-log/types";
import type { SessionLocks } from "./session-lock";

export { DEFAULT_SESSION_EVENT_PAGE_SIZE };

export type SessionEventStoreOptions = {
  /** The record that holds the timeline this store reads and appends. */
  readonly events: SessionEventLog;
  /** The per-session lock that serializes one session's appends. */
  readonly locks: SessionLocks;
};

export class SessionEventStore implements Pick<
  AgentStore,
  "listSessionEvents" | "appendSessionEvent" | "appendAction"
> {
  readonly #events: SessionEventLog;
  readonly #locks: SessionLocks;

  constructor(options: SessionEventStoreOptions) {
    this.#events = options.events;
    this.#locks = options.locks;
  }

  async listSessionEvents({
    sessionId,
    afterSeq,
    limit,
  }: {
    sessionId: string;
    afterSeq?: number;
    limit?: number;
  }) {
    return await this.#events.readTimeline({
      sessionId,
      ...(afterSeq === undefined ? {} : { afterSeq }),
      limit: limit ?? DEFAULT_SESSION_EVENT_PAGE_SIZE,
    });
  }

  async appendSessionEvent({
    sessionId,
    event,
  }: {
    sessionId: string;
    event: Parameters<AgentStore["appendSessionEvent"]>[0]["event"];
  }): Promise<number> {
    return await this.#locks.run(
      sessionId,
      async () => await this.#events.append({ sessionId, event })
    );
  }

  async appendAction({
    sessionId,
    action,
    at,
    turnId,
    stepId,
    runId,
  }: {
    sessionId: string;
    action: ActionPayload;
    at: number;
    turnId?: string;
    stepId?: string;
    runId?: string;
  }): Promise<number> {
    return await this.#locks.run(
      sessionId,
      async () =>
        await this.#events.append({
          sessionId,
          event: {
            type: "action",
            at,
            payload: action,
            ...(turnId === undefined ? {} : { turnId }),
            ...(stepId === undefined ? {} : { stepId }),
            ...(runId === undefined ? {} : { runId }),
          },
        })
    );
  }
}
