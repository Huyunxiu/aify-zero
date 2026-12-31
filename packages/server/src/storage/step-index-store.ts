import {
  extractStepIndexEntry,
  reduceStepSnapshots,
  resolveViewProjection,
  STEP_FACET_BITS,
} from "@workspace/agent-client";
import type {
  AgentStep,
  AgentToolSet,
  SessionEventRecord,
  ViewProjection,
} from "@workspace/agent-client";
import type { Database } from "@workspace/db";
import { step_index_table, step_tag_table } from "@workspace/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";

import type { Transaction } from "./types";

/** Input needed to project one settled step into `step_index` and `step_tag`. */
export type StepIndexWrite = {
  readonly sessionId: string;
  readonly turnId: string;
  readonly stepSeq: number;
  readonly eventSeq: number;
  readonly step: AgentStep<AgentToolSet>;
};

/** One session segment of a transcript page, used for Fork-aware projection queries. */
export type StepProjectionSegment = {
  readonly sessionId: string;
  readonly turnIds: readonly string[];
};

/** Result of evaluating a `ViewProjection` against `step_index` and `step_tag`. */
export type ProjectedStepSelection = {
  /** Selected `stepSeq` values per `(sessionId:turnId)` key, ordered ascending. */
  readonly stepSeqsByKey: Map<string, number[]>;
  /** Turns that hold older steps before the earliest selected step in the cap. */
  readonly hasEarlierByKey: Set<string>;
  /** Turns that have at least one indexed row in `step_index`. */
  readonly indexedKeys: Set<string>;
};

/** Build a collision-free map key for one `(sessionId, turnId)` pair. */
export function turnSegmentKey(sessionId: string, turnId: string): string {
  return `${sessionId}\0${turnId}`;
}

/**
 * Recompute which single assistant step holds the `answer` bit inside one turn.
 *
 * The latest assistant step with non-empty text owns `answer`. Running this
 * inside the covering index keeps multi-step turns exact without copying bodies.
 */
async function syncTurnAnswerFacetIn(
  tx: Transaction,
  sessionId: string,
  turnId: string
): Promise<void> {
  const textBit = STEP_FACET_BITS.text;
  const answerBit = STEP_FACET_BITS.answer;

  const rows = await tx
    .select({
      stepSeq: step_index_table.stepSeq,
      facetMask: step_index_table.facetMask,
    })
    .from(step_index_table)
    .where(
      and(
        eq(step_index_table.sessionId, sessionId),
        eq(step_index_table.turnId, turnId),
        eq(step_index_table.stepType, "assistant")
      )
    )
    .orderBy(asc(step_index_table.stepSeq));

  let latestTextSeq: number | undefined;
  for (const row of rows) {
    if ((row.facetMask & textBit) !== 0) {
      latestTextSeq = row.stepSeq;
    }
  }

  for (const row of rows) {
    const hasAnswer = (row.facetMask & answerBit) !== 0;
    const shouldHaveAnswer =
      latestTextSeq !== undefined && row.stepSeq === latestTextSeq;
    if (hasAnswer === shouldHaveAnswer) {
      continue;
    }
    const nextMask = shouldHaveAnswer
      ? row.facetMask | answerBit
      : row.facetMask & ~answerBit;
    await tx
      .update(step_index_table)
      .set({ facetMask: nextMask })
      .where(
        and(
          eq(step_index_table.sessionId, sessionId),
          eq(step_index_table.turnId, turnId),
          eq(step_index_table.stepSeq, row.stepSeq)
        )
      );
  }
}

/** Upsert one settled step's objective facts and tags inside an open transaction. */
export async function upsertStepIndexIn(
  tx: Transaction,
  input: StepIndexWrite
): Promise<void> {
  const entry = extractStepIndexEntry(
    input.step,
    input.stepSeq,
    input.eventSeq
  );

  await tx
    .insert(step_index_table)
    .values({
      sessionId: input.sessionId,
      turnId: input.turnId,
      stepSeq: entry.stepSeq,
      stepId: entry.stepId,
      stepType: entry.stepType,
      status: entry.status,
      createdAt: entry.createdAt,
      completedAt: entry.completedAt,
      eventSeq: entry.eventSeq,
      facetMask: entry.facetMask,
      actionMask: entry.actionMask,
      durationMs: entry.durationMs,
      totalTokens: entry.totalTokens,
    })
    .onConflictDoUpdate({
      target: [
        step_index_table.sessionId,
        step_index_table.turnId,
        step_index_table.stepSeq,
      ],
      set: {
        stepId: entry.stepId,
        stepType: entry.stepType,
        status: entry.status,
        completedAt: entry.completedAt,
        eventSeq: entry.eventSeq,
        facetMask: entry.facetMask,
        actionMask: entry.actionMask,
        durationMs: entry.durationMs,
        totalTokens: entry.totalTokens,
      },
    });

  await tx
    .delete(step_tag_table)
    .where(
      and(
        eq(step_tag_table.sessionId, input.sessionId),
        eq(step_tag_table.turnId, input.turnId),
        eq(step_tag_table.stepSeq, entry.stepSeq)
      )
    );

  if (entry.tags.length > 0) {
    await tx.insert(step_tag_table).values(
      entry.tags.map((tag) => ({
        sessionId: input.sessionId,
        turnId: input.turnId,
        tag,
        stepSeq: entry.stepSeq,
      }))
    );
  }

  if (entry.stepType === "assistant") {
    await syncTurnAnswerFacetIn(tx, input.sessionId, input.turnId);
  }
}

/**
 * Rebuild `step_index` and `step_tag` for one session deterministically from its
 * Session Event Log.
 */
export async function rebuildStepIndexFromEvents(
  db: Database,
  sessionId: string,
  events: readonly SessionEventRecord[]
): Promise<number> {
  const byTurn = new Map<string, SessionEventRecord[]>();
  const latestEventSeqByStep = new Map<string, number>();

  for (const event of events) {
    if (event.type !== "step.settle" || !event.turnId) {
      continue;
    }
    const list = byTurn.get(event.turnId) ?? [];
    list.push(event);
    byTurn.set(event.turnId, list);
    if (event.stepId) {
      latestEventSeqByStep.set(`${event.turnId}\0${event.stepId}`, event.seq);
    }
  }

  const indexRows: (typeof step_index_table.$inferInsert)[] = [];
  const tagRows: (typeof step_tag_table.$inferInsert)[] = [];

  for (const [turnId, turnEvents] of byTurn) {
    const steps = reduceStepSnapshots<AgentToolSet>(turnEvents);
    const extracted = steps.map((recorded, idx) => {
      const stepSeq = recorded.stepSeq ?? idx;
      const eventSeq =
        latestEventSeqByStep.get(`${turnId}\0${recorded.step.id}`) ?? 0;
      return extractStepIndexEntry(recorded.step, stepSeq, eventSeq);
    });

    let latestAnswerSeq: number | undefined;
    for (const entry of extracted) {
      if (entry.stepType === "assistant" && entry.hasAssistantText) {
        latestAnswerSeq = entry.stepSeq;
      }
    }

    for (const entry of extracted) {
      const facetMask =
        latestAnswerSeq !== undefined &&
        entry.stepType === "assistant" &&
        entry.stepSeq === latestAnswerSeq
          ? entry.facetMask | STEP_FACET_BITS.answer
          : entry.facetMask;

      indexRows.push({
        sessionId,
        turnId,
        stepSeq: entry.stepSeq,
        stepId: entry.stepId,
        stepType: entry.stepType,
        status: entry.status,
        createdAt: entry.createdAt,
        completedAt: entry.completedAt,
        eventSeq: entry.eventSeq,
        facetMask,
        actionMask: entry.actionMask,
        durationMs: entry.durationMs,
        totalTokens: entry.totalTokens,
      });

      for (const tag of entry.tags) {
        tagRows.push({
          sessionId,
          turnId,
          tag,
          stepSeq: entry.stepSeq,
        });
      }
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(step_tag_table)
      .where(eq(step_tag_table.sessionId, sessionId));
    await tx
      .delete(step_index_table)
      .where(eq(step_index_table.sessionId, sessionId));

    if (indexRows.length > 0) {
      await tx.insert(step_index_table).values(indexRows);
    }
    if (tagRows.length > 0) {
      await tx.insert(step_tag_table).values(tagRows);
    }
  });

  return indexRows.length;
}

/**
 * Evaluate a read-time `ViewProjection` against `step_index` and `step_tag`.
 *
 * Uses only B-tree covering index bitwise filters and exact `step_tag` lookups
 * (zero `LIKE` scans) and enforces `stepLimitPerTurn` on every returned turn.
 */
export async function queryProjectedStepSeqs(
  db: Database,
  input: {
    readonly segments: readonly StepProjectionSegment[];
    readonly projection?: ViewProjection;
  }
): Promise<ProjectedStepSelection> {
  const plan = resolveViewProjection(input.projection);
  const stepSeqsByKey = new Map<string, number[]>();
  const hasEarlierByKey = new Set<string>();
  const indexedKeys = new Set<string>();

  for (const segment of input.segments) {
    if (segment.turnIds.length === 0) {
      continue;
    }

    const existingTurns = await db
      .selectDistinct({ turnId: step_index_table.turnId })
      .from(step_index_table)
      .where(
        and(
          eq(step_index_table.sessionId, segment.sessionId),
          inArray(step_index_table.turnId, [...segment.turnIds])
        )
      );
    for (const row of existingTurns) {
      indexedKeys.add(turnSegmentKey(segment.sessionId, row.turnId));
    }
    if (existingTurns.length === 0) {
      continue;
    }

    if (plan.includeAllVisible) {
      for (const { turnId } of existingTurns) {
        const rows = await db
          .select({
            stepSeq: step_index_table.stepSeq,
          })
          .from(step_index_table)
          .where(
            and(
              eq(step_index_table.sessionId, segment.sessionId),
              eq(step_index_table.turnId, turnId),
              sql`${step_index_table.stepType} != 'extension'`
            )
          )
          .orderBy(desc(step_index_table.stepSeq))
          .limit(plan.stepLimitPerTurn + 1);

        if (rows.length === 0) {
          continue;
        }
        const key = turnSegmentKey(segment.sessionId, turnId);
        if (rows.length > plan.stepLimitPerTurn) {
          hasEarlierByKey.add(key);
        }
        const cappedDesc = rows
          .slice(0, plan.stepLimitPerTurn)
          .map((row) => row.stepSeq);
        stepSeqsByKey.set(key, cappedDesc.toReversed());
      }
      continue;
    }

    // Non-assistant turns (user, compaction, steering) always surface step 0.
    // Silent `extension` steps stay excluded from every visible projection.
    // Assistant turns match pure integer bitmasks inside `idx_step_index_covering`.
    const maskChecks = [];
    if (plan.facetMask !== 0) {
      maskChecks.push(
        sql`(${step_index_table.facetMask} & ${plan.facetMask}) != 0`
      );
    }
    if (plan.actionMask !== 0) {
      maskChecks.push(
        sql`(${step_index_table.actionMask} & ${plan.actionMask}) != 0`
      );
    }

    const filterExpr =
      maskChecks.length === 0
        ? sql`${step_index_table.stepType} != 'assistant'`
        : sql`(${step_index_table.stepType} != 'assistant' OR (${sql.join(
            maskChecks,
            sql` OR `
          )}))`;

    const facetRows = await db
      .select({
        turnId: step_index_table.turnId,
        stepSeq: step_index_table.stepSeq,
        facetMask: step_index_table.facetMask,
      })
      .from(step_index_table)
      .where(
        and(
          eq(step_index_table.sessionId, segment.sessionId),
          inArray(step_index_table.turnId, [...segment.turnIds]),
          sql`${step_index_table.stepType} != 'extension'`,
          filterExpr
        )
      )
      .orderBy(asc(step_index_table.turnId), asc(step_index_table.stepSeq));

    const matchedByKey = new Map<string, Set<number>>();
    const answerSeqByKey = new Map<string, number>();

    for (const row of facetRows) {
      const key = turnSegmentKey(segment.sessionId, row.turnId);
      const set = matchedByKey.get(key) ?? new Set<number>();
      set.add(row.stepSeq);
      matchedByKey.set(key, set);
      if ((row.facetMask & STEP_FACET_BITS.answer) !== 0) {
        answerSeqByKey.set(key, row.stepSeq);
      }
    }

    if (plan.tags.length > 0) {
      const tagRows = await db
        .select({
          turnId: step_tag_table.turnId,
          stepSeq: step_tag_table.stepSeq,
        })
        .from(step_tag_table)
        .where(
          and(
            eq(step_tag_table.sessionId, segment.sessionId),
            inArray(step_tag_table.turnId, [...segment.turnIds]),
            inArray(step_tag_table.tag, plan.tags)
          )
        );
      for (const row of tagRows) {
        const key = turnSegmentKey(segment.sessionId, row.turnId);
        const set = matchedByKey.get(key) ?? new Set<number>();
        set.add(row.stepSeq);
        matchedByKey.set(key, set);
      }
    }

    for (const [key, seqSet] of matchedByKey) {
      const sorted = [...seqSet].toSorted((a, b) => a - b);
      if (sorted.length <= plan.stepLimitPerTurn) {
        stepSeqsByKey.set(key, sorted);
        continue;
      }

      hasEarlierByKey.add(key);
      const tail = sorted.slice(-plan.stepLimitPerTurn);
      const answerSeq = answerSeqByKey.get(key);
      if (answerSeq !== undefined && !tail.includes(answerSeq)) {
        tail[0] = answerSeq;
        tail.sort((a, b) => a - b);
      }
      stepSeqsByKey.set(key, tail);
    }
  }

  return { stepSeqsByKey, hasEarlierByKey, indexedKeys };
}
