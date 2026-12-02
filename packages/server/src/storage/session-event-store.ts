import type {
  ActionPayload,
  SessionEventInput,
  SessionEventRecord,
} from "@workspace/agent-client";
import type { AgentStore } from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { session_event_table } from "@workspace/db";
import { and, asc, eq, gt } from "drizzle-orm";

import { appendEventIn, toSessionEventRecord } from "./session-record";

/** The default number of events one page of the timeline holds. */
export const DEFAULT_SESSION_EVENT_PAGE_SIZE = 200;

export class SessionEventStore implements Pick<
  AgentStore,
  "listSessionEvents" | "appendSessionEvent" | "appendAction"
> {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async listSessionEvents({
    sessionId,
    afterSeq,
    limit,
  }: {
    sessionId: string;
    afterSeq?: number;
    limit?: number;
  }): Promise<SessionEventRecord[]> {
    const rows = await this.#db
      .select()
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, sessionId),
          ...(afterSeq === undefined
            ? []
            : [gt(session_event_table.seq, afterSeq)])
        )
      )
      .orderBy(asc(session_event_table.seq))
      .limit(limit ?? DEFAULT_SESSION_EVENT_PAGE_SIZE);

    return rows.map(toSessionEventRecord);
  }
  async appendSessionEvent({
    sessionId,
    event,
  }: {
    sessionId: string;
    event: SessionEventInput;
  }): Promise<number> {
    return await this.#db.transaction(
      async (tx) => await appendEventIn(tx, sessionId, event)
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
    return await this.#db.transaction(
      async (tx) =>
        await appendEventIn(tx, sessionId, {
          type: "action",
          at,
          payload: action,
          ...(turnId === undefined ? {} : { turnId }),
          ...(stepId === undefined ? {} : { stepId }),
          ...(runId === undefined ? {} : { runId }),
        })
    );
  }
}
