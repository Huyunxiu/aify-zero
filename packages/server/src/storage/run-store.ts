import type {
  RunOutcome,
  RunResume,
  RunTrigger,
} from "@workspace/agent-client";
import type { AgentStore, OpenRun } from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { session_event_table } from "@workspace/db";
import { and, asc, eq, inArray } from "drizzle-orm";

import { appendEventIn } from "./session-record";

export class RunStore implements Pick<
  AgentStore,
  "startRun" | "endRun" | "listOpenRuns" | "appendRecovery"
> {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async startRun({
    sessionId,
    runId,
    trigger,
    at,
    resume,
  }: {
    sessionId: string;
    runId: string;
    trigger: RunTrigger;
    at: number;
    resume?: RunResume;
  }): Promise<void> {
    await this.#db.transaction(
      async (tx) =>
        await appendEventIn(tx, sessionId, {
          type: "run.start",
          at,
          runId,
          payload: { trigger, ...(resume === undefined ? {} : { resume }) },
        })
    );
  }
  async endRun({
    sessionId,
    runId,
    outcome,
    at,
    failure,
  }: {
    sessionId: string;
    runId: string;
    outcome: RunOutcome;
    at: number;
    failure?: string;
  }): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: session_event_table.id })
        .from(session_event_table)
        .where(
          and(
            eq(session_event_table.sessionId, sessionId),
            eq(session_event_table.runId, runId),
            eq(session_event_table.type, "run.end")
          )
        )
        .limit(1);

      // A superseded run's own `onFinish` may arrive after its successor wrote
      // the end; the first end is the fact.
      if (existing) {
        return;
      }

      await appendEventIn(tx, sessionId, {
        type: "run.end",
        at,
        runId,
        payload: { outcome, ...(failure === undefined ? {} : { failure }) },
      });
    });
  }
  async listOpenRuns(sessionId: string): Promise<OpenRun[]> {
    const rows = await this.#db
      .select({
        type: session_event_table.type,
        runId: session_event_table.runId,
        at: session_event_table.at,
      })
      .from(session_event_table)
      .where(
        and(
          eq(session_event_table.sessionId, sessionId),
          inArray(session_event_table.type, ["run.start", "run.end"])
        )
      )
      .orderBy(asc(session_event_table.seq));

    const open = new Map<string, number>();
    for (const row of rows) {
      if (!row.runId) {
        continue;
      }
      if (row.type === "run.start") {
        open.set(row.runId, row.at.getTime());
      } else {
        open.delete(row.runId);
      }
    }

    return [...open].map(([runId, startedAt]) => ({ runId, startedAt }));
  }
  async appendRecovery({
    sessionId,
    runId,
    reason,
    settledTurnIds,
    at,
  }: {
    sessionId: string;
    runId: string;
    reason: string;
    settledTurnIds: string[];
    at: number;
  }): Promise<void> {
    await this.#db.transaction(
      async (tx) =>
        await appendEventIn(tx, sessionId, {
          type: "recovery",
          at,
          runId,
          payload: { runId, reason, settledTurnIds },
        })
    );
  }
}
