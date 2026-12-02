import type { AgentStep, AgentToolSet } from "@workspace/agent-client";
import { hydrateTurn } from "@workspace/agent/store";
import type {
  AgentStore,
  RecordedStep,
  TurnRecord,
  TurnSummaryEntry,
} from "@workspace/agent/store";
import type { Database, TurnModel } from "@workspace/db";
import { session_event_table, turn_table } from "@workspace/db";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { SessionStore } from "./session-store";
import { readStepChains } from "./step-store";

/** One turn of a branch, and the session that owns it. */
type BranchEntry = {
  sessionId: string;
  turn: TurnModel;
};
/** The turn a settled compaction step kept, when its payload holds one. */
function retainedFromCompaction(payload: unknown): string | undefined {
  const step = (payload as { step?: AgentStep<AgentToolSet> } | null)?.step;
  if (step?.type !== "compaction") {
    return undefined;
  }
  for (const part of step.content) {
    if (part.type === "compaction" && part.record?.retainedFromTurnId) {
      return part.record.retainedFromTurnId;
    }
  }
  return undefined;
}

export class TurnBranch implements Pick<
  AgentStore,
  "getBranchTurns" | "listTurnSummaries" | "modelHistoryStartTurnId"
> {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /**
   * The branch as segments, oldest first. One segment is one session's run of
   * turns.
   *
   * A fork keeps no turn rows of its own: its head points into the session it
   * came from. The walk leaves a session where the parent is not one of its
   * rows, and continues in that session's fork parent.
   *
   * `load` reads one session's rows. A reader that needs less than the whole
   * turn asks for less, and the walk stays the same.
   */
  async #walkBranch<T extends { turnId: string; parentId: string | null }>(
    sessionId: string,
    load: (sessionId: string) => Promise<T[]>
  ): Promise<{ sessionId: string; turns: T[] }[]> {
    const sessions = new SessionStore(this.#db);
    const session = await sessions.getSessionById(sessionId);
    if (!session?.activeHeadId) {
      return [];
    }

    const segments: { sessionId: string; turns: T[] }[] = [];
    const visited = new Set<string>();
    let currentSessionId: string | null = sessionId;
    let headTurnId: string = session.activeHeadId;

    while (currentSessionId !== null && !visited.has(currentSessionId)) {
      visited.add(currentSessionId);

      const turns = await load(currentSessionId);
      // A branch parent points at a business turn id, which is unique per
      // session. Deleting each turn as the walk passes it also stops a cycle.
      const byId = new Map(turns.map((turn) => [turn.turnId, turn]));

      const chain: T[] = [];
      let current = byId.get(headTurnId);
      while (current) {
        chain.unshift(current);
        byId.delete(current.turnId);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
      if (chain.length > 0) {
        segments.unshift({ sessionId: currentSessionId, turns: chain });
      }

      // A parent this session does not own belongs to the session it forked
      // from. That row is read with no deleted filter on purpose: a soft delete
      // must not cut the history of the sessions that depend on it.
      const nextTurnId =
        chain.length > 0 ? (chain[0]?.parentId ?? null) : headTurnId;
      if (nextTurnId === null) {
        break;
      }
      const owner = await sessions.findSessionRow(currentSessionId);
      const parentSessionId = owner?.forkedFromSessionId ?? null;
      if (parentSessionId === null) {
        break;
      }
      currentSessionId = parentSessionId;
      headTurnId = nextTurnId;
    }

    return segments;
  }
  async getBranchTurns(
    sessionId: string,
    options?: { activeStreamId?: string; fromTurnId?: string }
  ): Promise<TurnRecord[]> {
    const segments = await this.#walkBranch<TurnModel>(
      sessionId,
      async (ownerSessionId) =>
        await this.#db
          .select()
          .from(turn_table)
          .where(eq(turn_table.sessionId, ownerSessionId))
    );
    const branch: BranchEntry[] = segments.flatMap((segment) =>
      segment.turns.map((turn) => ({ sessionId: segment.sessionId, turn }))
    );
    if (branch.length === 0) {
      return [];
    }

    // Range C: load from the turn a compaction kept, not the whole branch. The
    // projection still decides what the model reads; this only bounds the read.
    const fromIndex =
      options?.fromTurnId === undefined
        ? -1
        : branch.findIndex((entry) => entry.turn.turnId === options.fromTurnId);
    const loaded = fromIndex > 0 ? branch.slice(fromIndex) : branch;

    // Steps are read per session, and a turn id is unique only inside one. Two
    // sessions can hold the same turn id, so the map is keyed by both.
    const stepsBySession = new Map<string, Map<string, RecordedStep[]>>();
    for (const ownerSessionId of new Set(
      loaded.map((entry) => entry.sessionId)
    )) {
      const turnIds = loaded
        .filter((entry) => entry.sessionId === ownerSessionId)
        .map((entry) => entry.turn.turnId);
      stepsBySession.set(
        ownerSessionId,
        await readStepChains(this.#db, ownerSessionId, turnIds)
      );
    }

    return loaded.map((entry) =>
      hydrateTurn(
        entry.turn,
        stepsBySession.get(entry.sessionId)?.get(entry.turn.turnId) ?? [],
        options?.activeStreamId
      )
    );
  }
  async listTurnSummaries(sessionId: string): Promise<TurnSummaryEntry[]> {
    // Range A reads only turn rows: no step, no event, and none of the content
    // or detail a summary does not show.
    const segments = await this.#walkBranch(
      sessionId,
      async (ownerSessionId) =>
        await this.#db
          .select({
            turnId: turn_table.turnId,
            type: turn_table.type,
            parentId: turn_table.parentId,
            status: turn_table.status,
            createdAt: turn_table.createdAt,
            summary: turn_table.summary,
          })
          .from(turn_table)
          .where(eq(turn_table.sessionId, ownerSessionId))
    );

    return segments.flatMap((segment) =>
      segment.turns.map((turn) => ({
        id: turn.turnId,
        type: turn.type,
        parentId: turn.parentId,
        status: turn.status,
        createdAt: turn.createdAt,
        summary: turn.summary,
      }))
    );
  }
  async modelHistoryStartTurnId(
    sessionId: string
  ): Promise<string | undefined> {
    const segments = await this.#walkBranch(
      sessionId,
      async (ownerSessionId) =>
        await this.#db
          .select({ turnId: turn_table.turnId, parentId: turn_table.parentId })
          .from(turn_table)
          .where(eq(turn_table.sessionId, ownerSessionId))
    );

    // The boundary is the last compaction on this branch, not anywhere in the
    // session: a compaction on an abandoned branch would move the start of a
    // history that the head does not read. A fork reads its own compaction and
    // the one it inherited, so the walk starts at the newest segment.
    for (const segment of segments.toReversed()) {
      const [row] = await this.#db
        .select({ payload: session_event_table.payload })
        .from(session_event_table)
        .where(
          and(
            eq(session_event_table.sessionId, segment.sessionId),
            eq(session_event_table.type, "step.settle"),
            inArray(
              session_event_table.turnId,
              segment.turns.map((turn) => turn.turnId)
            ),
            sql`json_extract(${session_event_table.payload}, '$.step.type') = 'compaction'`
          )
        )
        .orderBy(desc(session_event_table.seq))
        .limit(1);

      // The newest compaction decides. One that kept no turn replaces the whole
      // history, and an older boundary must not come back through it.
      if (row !== undefined) {
        return retainedFromCompaction(row.payload);
      }
    }

    return undefined;
  }
}
