import {
  addTurnToBranchMetrics,
  countsTowardBranch,
  emptyBranchMetrics,
  emptyTurnSummary,
  summarizeNumberedSteps,
} from "@workspace/agent-client";
import type {
  AgentStep,
  AgentToolSet,
  AgentTurn,
  BranchMetrics,
  TurnMetrics,
  TurnSummary,
  ViewProjection,
} from "@workspace/agent-client";
import {
  compactDetail,
  hydrateTurn,
  visibleStepsForTurn,
} from "@workspace/agent/store";
import type {
  AgentStore,
  NumberedStep,
  RecordedStep,
  TurnRecord,
  TranscriptPage,
  TranscriptTurnItem,
  TurnBranchRead,
  TurnSummaryEntry,
} from "@workspace/agent/store";
import type { Database, TurnModel } from "@workspace/db";
import { turn_table } from "@workspace/db";
import { desc, eq } from "drizzle-orm";

import type { SessionEventLog } from "./event-log/types";
import { SessionStore } from "./session-store";
import { queryProjectedStepSeqs, turnSegmentKey } from "./step-index-store";
import { readStepChains, readTargetedStepChains } from "./step-store";

const DEFAULT_TRANSCRIPT_PAGE_SIZE = 50;
/** Maximum turns returned per IM transcript page. */
export const MAX_TRANSCRIPT_PAGE_SIZE = 100;

/** One turn of a branch, and the session that owns it. */
type BranchEntry = {
  sessionId: string;
  turn: TurnModel;
};

/**
 * The settled numbers one stored turn carries.
 *
 * A turn saved before the header held `TurnPerformance` could name another
 * shape there, and that shape has no turn duration to add. The reader keeps
 * such a turn's usage and drops the value it cannot read.
 * @param turn - one stored turn row.
 * @returns the header facts this build can add up.
 */
function storedTurnMetrics(turn: TurnModel): TurnMetrics {
  const detail = compactDetail(turn.detail);
  const performance = detail.performance as
    | { durationMs?: unknown }
    | undefined;

  return {
    ...(detail.usage === undefined ? {} : { usage: detail.usage }),
    ...(typeof performance?.durationMs === "number"
      ? { performance: detail.performance }
      : {}),
  };
}

/**
 * The cumulative facts of a slice of a branch.
 *
 * It reads the stored turn headers, not their step chains: the numbers were
 * settled when each turn ended, so a page of the transcript needs no extra
 * query to state the totals of the turns a reader has not loaded.
 * @param entries - one slice of the branch, in transcript order.
 * @returns the cumulative usage and performance of those turns.
 */
function branchMetricsOfEntries(
  entries: readonly BranchEntry[]
): BranchMetrics {
  let metrics = emptyBranchMetrics();

  for (const { turn } of entries) {
    if (!countsTowardBranch(turn)) {
      continue;
    }

    metrics = addTurnToBranchMetrics(metrics, storedTurnMetrics(turn));
  }

  return metrics;
}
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
  | "getBranchTurns"
  | "listTranscriptPage"
  | "listTurnSummaries"
  | "modelHistoryStartTurnId"
> {
  readonly #db: Database;
  readonly #events: SessionEventLog;

  constructor(db: Database, events: SessionEventLog) {
    this.#db = db;
    this.#events = events;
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
  /**
   * The branch as plain rows.
   *
   * With `tailTurns`, each segment is read tail-first and bounded, so a reader
   * that asks about the head of a long branch does not load its history. A head
   * that is not among the newest rows — a row written after it, or a branch that
   * skips — falls back to the unbounded read: a tail read must not report an
   * empty history.
   */
  async #loadBranchEntries(
    sessionId: string,
    tailTurns?: number
  ): Promise<BranchEntry[]> {
    const segments = await this.#walkBranch<TurnModel>(
      sessionId,
      async (ownerSessionId) =>
        tailTurns === undefined
          ? await this.#db
              .select()
              .from(turn_table)
              .where(eq(turn_table.sessionId, ownerSessionId))
          : await this.#db
              .select()
              .from(turn_table)
              .where(eq(turn_table.sessionId, ownerSessionId))
              .orderBy(desc(turn_table.rowId))
              .limit(tailTurns)
    );

    if (tailTurns !== undefined && segments.length === 0) {
      return await this.#loadBranchEntries(sessionId);
    }

    return segments.flatMap((segment) =>
      segment.turns.map((turn) => ({ sessionId: segment.sessionId, turn }))
    );
  }

  async getBranchTurns(
    sessionId: string,
    options?: TurnBranchRead
  ): Promise<TurnRecord[]> {
    const branch = await this.#loadBranchEntries(sessionId, options?.tailTurns);
    if (branch.length === 0) {
      return [];
    }

    // Range C: load from the turn a compaction kept, not the whole branch. The
    // projection still decides what the model reads; this only bounds the read.
    const fromIndex =
      options?.fromTurnId === undefined
        ? -1
        : branch.findIndex((entry) => entry.turn.turnId === options.fromTurnId);
    const ranged = fromIndex > 0 ? branch.slice(fromIndex) : branch;

    // The newest turns of that range. `tailTurns` already bounded each segment
    // read; a fork chain can still hold more than asked for, so the tail is
    // clamped once here before the step chains are read.
    const loaded =
      options?.tailTurns === undefined
        ? ranged
        : ranged.slice(-Math.max(1, options.tailTurns));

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
        await readStepChains(this.#events, ownerSessionId, turnIds)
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
  /**
   * Resolve the ordered `(sessionId, turnIds)` segments along one session's
   * Fork lineage without filtering soft-deleted ancestors.
   */
  async resolveBranchSegments(
    sessionId: string
  ): Promise<{ sessionId: string; turnIds: string[] }[]> {
    const segments = await this.#walkBranch(
      sessionId,
      async (ownerSessionId) =>
        await this.#db
          .select({ turnId: turn_table.turnId, parentId: turn_table.parentId })
          .from(turn_table)
          .where(eq(turn_table.sessionId, ownerSessionId))
    );
    return segments.map((segment) => ({
      sessionId: segment.sessionId,
      turnIds: segment.turns.map((turn) => turn.turnId),
    }));
  }

  async findTurnOwnerSessionId(
    sessionId: string,
    turnId: string
  ): Promise<string | null> {
    const segments = await this.#walkBranch(
      sessionId,
      async (ownerSessionId) =>
        await this.#db
          .select({ turnId: turn_table.turnId, parentId: turn_table.parentId })
          .from(turn_table)
          .where(eq(turn_table.sessionId, ownerSessionId))
    );

    for (const segment of segments) {
      if (segment.turns.some((turn) => turn.turnId === turnId)) {
        return segment.sessionId;
      }
    }
    return null;
  }

  async listTranscriptPage({
    sessionId,
    beforeTurnId,
    limit,
    activeStreamId,
    projection,
  }: {
    sessionId: string;
    beforeTurnId?: string;
    limit?: number;
    activeStreamId?: string;
    projection?: ViewProjection;
  }): Promise<TranscriptPage> {
    const branch = await this.#loadBranchEntries(sessionId);
    if (branch.length === 0) {
      return { items: [], subagentStatuses: {}, hasMore: false };
    }

    const pageSize = Math.min(
      Math.max(limit ?? DEFAULT_TRANSCRIPT_PAGE_SIZE, 1),
      MAX_TRANSCRIPT_PAGE_SIZE
    );
    let end = branch.length;
    if (beforeTurnId !== undefined) {
      const idx = branch.findIndex(
        (entry) => entry.turn.turnId === beforeTurnId
      );
      if (idx !== -1) {
        end = idx;
      }
    }

    const start = Math.max(0, end - pageSize);
    const pageEntries = branch.slice(start, end);
    const hasMore = start > 0;
    const nextBeforeTurnId = hasMore ? pageEntries[0]?.turn.turnId : undefined;
    // The turns older than this page are exactly what the reader still has to
    // fetch, so their totals can go with it and a session total stays exact.
    const unloadedMetrics = hasMore
      ? branchMetricsOfEntries(branch.slice(0, start))
      : undefined;

    const segmentTurnIds = new Map<string, string[]>();
    for (const entry of pageEntries) {
      const ids = segmentTurnIds.get(entry.sessionId) ?? [];
      ids.push(entry.turn.turnId);
      segmentTurnIds.set(entry.sessionId, ids);
    }

    const projected = await queryProjectedStepSeqs(this.#db, {
      segments: [...segmentTurnIds.entries()].map(([ownerId, turnIds]) => ({
        sessionId: ownerId,
        turnIds,
      })),
      projection,
    });

    const stepsBySession = new Map<
      string,
      Map<string, RecordedStep<AgentToolSet>[]>
    >();
    const targetsBySession = new Map<
      string,
      { turnId: string; stepSeqs: number[] }[]
    >();
    const unindexedTurnIdsBySession = new Map<string, Set<string>>();

    for (const entry of pageEntries) {
      const key = turnSegmentKey(entry.sessionId, entry.turn.turnId);
      const hasStepIndex = projected.indexedKeys.has(key);

      if (entry.turn.type === "assistant" && entry.turn.summary === null) {
        const unindexed =
          unindexedTurnIdsBySession.get(entry.sessionId) ?? new Set<string>();
        unindexed.add(entry.turn.turnId);
        unindexedTurnIdsBySession.set(entry.sessionId, unindexed);
      } else if (hasStepIndex) {
        const seqs = projected.stepSeqsByKey.get(key) ?? [];
        const list = targetsBySession.get(entry.sessionId) ?? [];
        list.push({ turnId: entry.turn.turnId, stepSeqs: seqs });
        targetsBySession.set(entry.sessionId, list);
      } else if (
        entry.turn.type === "user" ||
        entry.turn.type === "compaction"
      ) {
        const list = targetsBySession.get(entry.sessionId) ?? [];
        list.push({ turnId: entry.turn.turnId, stepSeqs: [0] });
        targetsBySession.set(entry.sessionId, list);
      } else {
        const unindexed =
          unindexedTurnIdsBySession.get(entry.sessionId) ?? new Set<string>();
        unindexed.add(entry.turn.turnId);
        unindexedTurnIdsBySession.set(entry.sessionId, unindexed);
      }
    }

    for (const [ownerSessionId, targets] of targetsBySession) {
      stepsBySession.set(
        ownerSessionId,
        await readTargetedStepChains(this.#events, ownerSessionId, targets)
      );
    }

    // Any turn written without `step_index` rows falls back to reading its chain.
    const wholeChainsByTurn = new Map<string, RecordedStep<AgentToolSet>[]>();
    for (const [ownerSessionId, turnIds] of unindexedTurnIdsBySession) {
      const chains = await readStepChains(this.#events, ownerSessionId, [
        ...turnIds,
      ]);
      for (const [turnId, chain] of chains) {
        wholeChainsByTurn.set(turnSegmentKey(ownerSessionId, turnId), chain);
      }
    }

    const subagentIds = new Set<string>();
    const items: TranscriptTurnItem[] = pageEntries.map((entry) => {
      const key = turnSegmentKey(entry.sessionId, entry.turn.turnId);
      const rawSteps =
        wholeChainsByTurn.get(key) ??
        stepsBySession.get(entry.sessionId)?.get(entry.turn.turnId) ??
        [];
      const visibleSteps = visibleStepsForTurn(
        entry.turn.status,
        rawSteps,
        activeStreamId
      );
      const surfacedSteps: NumberedStep[] = visibleSteps.map(
        (step, position) => ({
          stepSeq: step.stepSeq ?? position,
          step: step.step,
        })
      );

      const unindexed =
        unindexedTurnIdsBySession
          .get(entry.sessionId)
          ?.has(entry.turn.turnId) ?? false;
      const summary =
        unindexed && entry.turn.summary === null
          ? summarizeNumberedSteps(surfacedSteps)
          : ((entry.turn.summary as TurnSummary | null) ?? emptyTurnSummary());

      for (const id of summary.startedSubagentIds) {
        subagentIds.add(id);
      }

      const hasEarlierSteps = projected.hasEarlierByKey.has(key);

      return {
        id: entry.turn.turnId,
        type: entry.turn.type as AgentTurn["type"],
        parentId: entry.turn.parentId,
        status: entry.turn.status,
        createdAt: entry.turn.createdAt.getTime(),
        ...(entry.turn.completedAt === null
          ? {}
          : { completedAt: entry.turn.completedAt.getTime() }),
        metadata: entry.turn.metadata,
        detail: compactDetail(entry.turn.detail),
        summary,
        surfacedSteps,
        ...(hasEarlierSteps ? { hasEarlierSteps: true } : {}),
      };
    });

    const subagentStatuses = await new SessionStore(
      this.#db
    ).listSessionStatuses([...subagentIds]);

    return {
      items,
      subagentStatuses,
      hasMore,
      ...(nextBeforeTurnId === undefined ? {} : { nextBeforeTurnId }),
      ...(unloadedMetrics === undefined ? {} : { unloadedMetrics }),
    };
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
            metadata: turn_table.metadata,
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
        metadata: turn.metadata,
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
      const payload = await this.#events.readLatestCompaction({
        sessionId: segment.sessionId,
        turnIds: segment.turns.map((turn) => turn.turnId),
      });

      // The newest compaction decides. One that kept no turn replaces the whole
      // history, and an older boundary must not come back through it.
      if (payload !== undefined) {
        return retainedFromCompaction(payload);
      }
    }

    return undefined;
  }
}
