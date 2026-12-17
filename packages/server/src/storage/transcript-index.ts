/**
 * The recall index over settled main-session Turns.
 *
 * SQLite FTS5 with the `trigram` tokenizer serves Chinese and English substring
 * queries without an external tokenizer. The words live in `transcript_turn`,
 * which the virtual table indexes with external content: one copy of the text,
 * and every field a query filters on is a real column with a real index. A full
 * scan stays the exception, not the shape of every read.
 *
 * The index is a derived read model. The Session Event Log is the source of
 * truth, so a lost row is rebuilt from it and never the other way around.
 *
 * @module
 */

import {
  TRANSCRIPT_INDEX_MAX_CHARS,
  TRANSCRIPT_INDEX_TAIL_CHARS,
  TRANSCRIPT_SEARCH_TOTAL_CAP,
  TRANSCRIPT_TOOL_SKELETON_MAX_CHARS,
  TRANSCRIPT_TURN_MAX_CHARS,
} from "@workspace/agent-client";
import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";
import type { TurnRecord } from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { session_table, transcript_turn_table } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";

import type { Transaction } from "./types";

/** One settled turn to put into the index. */
type IndexedTurn = {
  sessionId: string;
  turnId: string;
  botId: string;
  role: "user" | "assistant";
  content: string;
  settledAt: number;
};

/** One search hit, as the tool reports it. */
export type TranscriptSearchHit = {
  sessionId: string;
  title: string;
  at: number;
  role: string;
  snippet: string;
};

/** The filters one search applies. */
export type TranscriptSearchInput = {
  botId: string;
  scope?: "bot" | "project";
  query: string;
  /** The session that asks; it never matches itself. */
  currentSessionId: string;
  from?: number;
  to?: number;
  projectId?: string;
  limit: number;
};

/** One indexed turn a read returns. */
export type TranscriptReadRow = {
  turnId: string;
  role: string;
  at: number;
  text: string;
};

function summarizeToolTarget(input: unknown): string {
  if (typeof input !== "object" || input === null) {
    return "";
  }
  const record = input as Record<string, unknown>;
  for (const key of ["path", "command", "query", "url", "skill", "sessionId"]) {
    const val = record[key];
    if (typeof val === "string" && val.trim().length > 0) {
      const compact = val.trim().replace(/\s+/gu, " ");
      return compact.length > 40 ? `${compact.slice(0, 39)}…` : compact;
    }
  }
  return "";
}

function toolSkeletonOf(turn: AgentTurn<AgentToolSet>): string {
  if (turn.type !== "assistant") {
    return "";
  }

  const order: string[] = [];
  const calls = new Map<
    string,
    { toolName: string; target: string; outcome: string }
  >();

  for (const step of turn.content) {
    for (const rawPart of step.content) {
      const part = rawPart as {
        type?: unknown;
        toolCallId?: unknown;
        toolName?: unknown;
        input?: unknown;
        output?: unknown;
      };
      if (
        part.type === "tool-call" &&
        typeof part.toolCallId === "string" &&
        typeof part.toolName === "string"
      ) {
        if (!calls.has(part.toolCallId)) {
          order.push(part.toolCallId);
        }
        calls.set(part.toolCallId, {
          toolName: part.toolName,
          target: summarizeToolTarget(part.input),
          outcome: "call",
        });
        continue;
      }
      if (part.type === "tool-result" && typeof part.toolCallId === "string") {
        const held = calls.get(part.toolCallId);
        const output = part.output as { type?: unknown } | null | undefined;
        const outcome =
          output?.type === "error-text"
            ? "err"
            : output?.type === "execution-denied"
              ? "denied"
              : "ok";
        if (held !== undefined) {
          held.outcome = outcome;
        } else if (typeof part.toolName === "string") {
          order.push(part.toolCallId);
          calls.set(part.toolCallId, {
            toolName: part.toolName,
            target: "",
            outcome,
          });
        }
      }
    }
  }

  if (order.length === 0) {
    return "";
  }

  const segments: string[] = [];
  for (const id of order) {
    const entry = calls.get(id);
    if (entry === undefined) {
      continue;
    }
    const label =
      entry.target.length > 0
        ? `${entry.toolName}(${entry.target})`
        : entry.toolName;
    segments.push(`${label} ${entry.outcome}`);
  }

  const raw = `[tools: ${segments.join("; ")}]`;
  if (raw.length <= TRANSCRIPT_TOOL_SKELETON_MAX_CHARS) {
    return raw;
  }
  return `${raw.slice(0, TRANSCRIPT_TOOL_SKELETON_MAX_CHARS - 2)}…]`;
}

/**
 * Extract the text and a concise tool-action skeleton a Turn contributes to
 * recall.
 *
 * Raw tool inputs and outputs remain in the Session Event Log so large outputs
 * never bloat the trigram index, while the bounded skeleton lets recall and
 * Dreaming see which files, commands, and queries ran.
 */
export function recallTextOf(turn: AgentTurn<AgentToolSet>): string {
  if (turn.type !== "user" && turn.type !== "assistant") {
    return "";
  }

  const parts: string[] = [];
  for (const step of turn.content) {
    for (const part of step.content) {
      if (part.type === "text" && part.text.trim().length > 0) {
        parts.push(part.text);
      }
    }
  }

  const skeleton = toolSkeletonOf(turn);
  if (skeleton.length > 0) {
    parts.push(skeleton);
  }

  return parts.join("\n\n").trim();
}

/** Split text into user-perceived characters, so a code point is one unit. */
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

/** The user-perceived characters of one text. */
const graphemesOf = (text: string): string[] =>
  Array.from(
    graphemeSegmenter.segment(text),
    (segment: Intl.SegmentData) => segment.segment
  );

/**
 * Cut one Turn's text to the index budget.
 *
 * A pasted log or a generated essay must not sit in the index at full size: the
 * trigram index is about three times the text, and one row is one search hit.
 * The head keeps the topic and the tail keeps the latest context; the Session
 * Event Log still holds every word.
 */
function boundedRecallText(text: string): string {
  const graphemes = graphemesOf(text);
  if (graphemes.length <= TRANSCRIPT_INDEX_MAX_CHARS) {
    return text;
  }

  const head = graphemes
    .slice(0, TRANSCRIPT_INDEX_MAX_CHARS - TRANSCRIPT_INDEX_TAIL_CHARS)
    .join("");
  const tail = graphemes.slice(-TRANSCRIPT_INDEX_TAIL_CHARS).join("");

  return `${head}\n…\n${tail}`;
}

/** Quote one search token for an FTS5 MATCH expression. */
function quoteToken(token: string): string {
  return `"${token.replace(/"/gu, '""')}"`;
}

/** The MATCH expression for a user keyword query. */
export function matchExpression(query: string): string {
  return query
    .split(/\s+/u)
    .filter((token) => token.length > 0)
    .map(quoteToken)
    .join(" AND ");
}

/** The number of characters the trigram tokenizer sees. */
function characterCount(text: string): number {
  return graphemesOf(text).length;
}

/**
 * Whether every word of a query is long enough for the trigram tokenizer.
 *
 * One short word makes the whole MATCH expression invalid, so such a query
 * reads through `LIKE` instead.
 */
function supportsMatch(query: string): boolean {
  return query
    .trim()
    .split(/\s+/u)
    .every((token) => characterCount(token) >= 3);
}

/** One row's cell as text. */
function textCell(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  return typeof value === "number" ? String(value) : "";
}

/** One row's cell as a number. */
function numberCell(value: unknown): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

/**
 * The index of one database.
 *
 * One instance per `SQLiteStore`; the store calls {@link indexTurn} after a turn
 * settles, and the Bot Memory tools call {@link search} and {@link read}.
 */
export class TranscriptIndex {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  /** Put one settled turn into the index, replacing an older copy. */
  async indexTurn(turn: IndexedTurn): Promise<void> {
    const content = boundedRecallText(turn.content.trim());

    await this.#db.transaction(async (tx) => {
      await this.#removeTurnIn(tx, turn.sessionId, turn.turnId);
      if (content.length === 0) {
        return;
      }
      await this.#insertTurnIn(tx, { ...turn, content });
    });
  }

  /**
   * Index one settled turn of a main session.
   *
   * The session row supplies the Bot and the kind: a subagent, a side session,
   * and a soft-deleted session are not recallable.
   */
  async indexSettledTurn(input: {
    sessionId: string;
    turnId: string;
    turn: AgentTurn<AgentToolSet>;
    settledAt: number;
  }): Promise<void> {
    if (input.turn.status !== "done") {
      return;
    }
    if (input.turn.type !== "user" && input.turn.type !== "assistant") {
      return;
    }

    const botId = await this.#recallableSessionOf(input.sessionId);
    if (botId === undefined) {
      return;
    }

    await this.indexTurn({
      sessionId: input.sessionId,
      turnId: input.turnId,
      botId,
      role: input.turn.type,
      content: recallTextOf(input.turn),
      settledAt: input.settledAt,
    });
  }

  /** Search settled main-session turns scoped to a Bot or shared Project. */
  async search(input: TranscriptSearchInput): Promise<{
    hits: TranscriptSearchHit[];
    total: number;
  }> {
    const query = input.query.trim();
    if (query.length === 0 || input.limit <= 0) {
      return { hits: [], total: 0 };
    }

    const projectScope = input.scope === "project";
    const scopeTargetId = projectScope ? input.projectId : input.botId;
    if (scopeTargetId === undefined) {
      return { hits: [], total: 0 };
    }

    const filters: string[] = [
      ...(projectScope ? ["s.project_id = ?"] : ["tt.bot_id = ?"]),
      "s.kind = 'main'",
      "s.deleted_at is null",
      "s.id <> ?",
      // A fork copies an ancestor turn and its id, so one logical turn can sit
      // under two sessions. Keep the earliest session of the copies: a search
      // must not report the same words twice.
      `not exists (
        select 1
        from transcript_turn as other
        join session as other_session on other_session.id = other.session_id
        where ${projectScope ? "other_session.project_id = s.project_id" : "other.bot_id = tt.bot_id"}
          and other.turn_id = tt.turn_id
          and other_session.kind = 'main'
          and other_session.deleted_at is null
          and (
            other_session.created_at < s.created_at
            or (
              other_session.created_at = s.created_at
              and other_session.id < s.id
            )
          )
      )`,
    ];
    const args: (string | number)[] = [scopeTargetId, input.currentSessionId];

    if (input.from !== undefined) {
      filters.push("tt.settled_at >= ?");
      args.push(input.from);
    }
    if (input.to !== undefined) {
      filters.push("tt.settled_at <= ?");
      args.push(input.to);
    }
    if (!projectScope && input.projectId !== undefined) {
      filters.push("s.project_id = ?");
      args.push(input.projectId);
    }

    const where = filters.join(" and ");
    const match = supportsMatch(query);
    const whereWithMatch = match
      ? `transcript_fts match ? and ${where}`
      : `${where} and tt.text like ? escape '!'`;
    // The MATCH placeholder opens the condition; the LIKE pattern closes it.
    const queryArgs = match
      ? [matchExpression(query), ...args]
      : [...args, `%${escapeLike(query)}%`];
    const from = `from transcript_fts
      join transcript_turn as tt on tt.id = transcript_fts.rowid
      join session as s on s.id = tt.session_id`;

    // A full count costs one index lookup per matching row, so a common word
    // over a long history would pay for every hit. Count one row past the cap
    // and report the cap.
    const count = await this.#db.$client.execute({
      sql: `select count(*) as total
        from (select 1 ${from} where ${whereWithMatch} limit ${TRANSCRIPT_SEARCH_TOTAL_CAP + 1})`,
      args: queryArgs,
    });
    const found = numberCell(count.rows[0]?.total);
    const total = Math.min(found, TRANSCRIPT_SEARCH_TOTAL_CAP);

    const snippet = match
      ? "snippet(transcript_fts, 0, '[', ']', '…', 12)"
      : "substr(tt.text, 1, 160)";
    const rows = await this.#db.$client.execute({
      sql: `select
          tt.session_id as session_id,
          s.title as title,
          tt.settled_at as at,
          tt.role as role,
          ${snippet} as snippet
        ${from}
        where ${whereWithMatch}
        order by ${match ? "rank" : "tt.settled_at desc"}
        limit ?`,
      args: [...queryArgs, input.limit],
    });

    return {
      total,
      hits: rows.rows.map((row) => ({
        sessionId: textCell(row.session_id),
        title: textCell(row.title),
        at: numberCell(row.at),
        role: textCell(row.role),
        snippet: textCell(row.snippet),
      })),
    };
  }

  /** Read one page of one actionable session's indexed turns. */
  async read(input: {
    botId: string;
    projectId?: string;
    currentSessionId: string;
    sessionId: string;
    offset: number;
    limit: number;
  }): Promise<{
    title: string;
    turns: TranscriptReadRow[];
    total: number;
  } | null> {
    const [session] = await this.#db
      .select({
        id: session_table.id,
        title: session_table.title,
        botId: session_table.botId,
        projectId: session_table.projectId,
      })
      .from(session_table)
      .where(
        and(
          eq(session_table.id, input.sessionId),
          eq(session_table.kind, "main"),
          isNull(session_table.deletedAt)
        )
      )
      .limit(1);

    const sameBot = session?.botId === input.botId;
    const sameProject =
      input.projectId !== undefined && session?.projectId === input.projectId;
    if (
      session === undefined ||
      session.id === input.currentSessionId ||
      (!sameBot && !sameProject)
    ) {
      return null;
    }

    const count = await this.#db.$client.execute({
      sql: "select count(*) as total from transcript_turn where session_id = ?",
      args: [input.sessionId],
    });
    const total = numberCell(count.rows[0]?.total);

    const rows = await this.#db.$client.execute({
      // One turn keeps a bounded excerpt: a page of long turns must not flood
      // the context window of the model that asked for it.
      sql: `select turn_id, role, settled_at, substr(text, 1, ${TRANSCRIPT_TURN_MAX_CHARS}) as text
        from transcript_turn
        where session_id = ?
        order by settled_at asc, turn_id asc
        limit ? offset ?`,
      args: [input.sessionId, input.limit, input.offset],
    });

    return {
      title: session.title,
      total,
      turns: rows.rows.map((row) => ({
        turnId: textCell(row.turn_id),
        role: textCell(row.role),
        at: numberCell(row.settled_at),
        text: textCell(row.text),
      })),
    };
  }

  /** Whether one session already holds an indexed turn. */
  async hasSessionRows(sessionId: string): Promise<boolean> {
    const result = await this.#db.$client.execute({
      sql: "select 1 as found from transcript_turn where session_id = ? limit 1",
      args: [sessionId],
    });

    return result.rows.length > 0;
  }

  /** The sessions that already hold at least one index row. */
  async indexedSessionIds(): Promise<Set<string>> {
    const result = await this.#db.$client.execute({
      sql: "select distinct session_id from transcript_turn",
      args: [],
    });

    return new Set(result.rows.map((row) => textCell(row.session_id)));
  }

  /** Index every settled turn of one session, in one transaction. */
  async indexSessionTurns(
    sessionId: string,
    turns: readonly TurnRecord[]
  ): Promise<void> {
    const botId = await this.#recallableSessionOf(sessionId);
    if (botId === undefined) {
      return;
    }

    const rows = turns.flatMap((record): IndexedTurn[] => {
      const { type } = record.content;
      const content = boundedRecallText(recallTextOf(record.content).trim());
      if (record.content.status !== "done" || content.length === 0) {
        return [];
      }
      if (type !== "user" && type !== "assistant") {
        return [];
      }

      return [
        {
          sessionId,
          turnId: record.id,
          botId,
          role: type,
          content,
          settledAt: (record.completedAt ?? record.createdAt).getTime(),
        },
      ];
    });

    await this.#db.transaction(async (tx) => {
      for (const row of rows) {
        await this.#removeTurnIn(tx, row.sessionId, row.turnId);
        await this.#insertTurnIn(tx, row);
      }
    });
  }

  /** Remove every row of one session; a delete and a rebuild both start here. */
  async removeSession(sessionId: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const rows = await tx
        .select({
          id: transcript_turn_table.id,
          text: transcript_turn_table.text,
        })
        .from(transcript_turn_table)
        .where(eq(transcript_turn_table.sessionId, sessionId));

      for (const row of rows) {
        await this.#deleteFtsRowIn(tx, row.id, row.text);
      }

      await tx
        .delete(transcript_turn_table)
        .where(eq(transcript_turn_table.sessionId, sessionId));
    });
  }

  /** The Bot id of a main session that recall may read, or undefined. */
  async #recallableSessionOf(sessionId: string): Promise<string | undefined> {
    const [session] = await this.#db
      .select({
        botId: session_table.botId,
        kind: session_table.kind,
        deletedAt: session_table.deletedAt,
      })
      .from(session_table)
      .where(eq(session_table.id, sessionId))
      .limit(1);

    if (
      session === undefined ||
      session.kind !== "main" ||
      session.deletedAt !== null
    ) {
      return undefined;
    }

    return session.botId;
  }

  /** Delete one Turn's row and its index entry, if it holds one. */
  async #removeTurnIn(
    tx: Transaction,
    sessionId: string,
    turnId: string
  ): Promise<void> {
    const rows = await tx
      .select({
        id: transcript_turn_table.id,
        text: transcript_turn_table.text,
      })
      .from(transcript_turn_table)
      .where(
        and(
          eq(transcript_turn_table.sessionId, sessionId),
          eq(transcript_turn_table.turnId, turnId)
        )
      );

    for (const row of rows) {
      await this.#deleteFtsRowIn(tx, row.id, row.text);
    }

    await tx
      .delete(transcript_turn_table)
      .where(
        and(
          eq(transcript_turn_table.sessionId, sessionId),
          eq(transcript_turn_table.turnId, turnId)
        )
      );
  }

  /** Write one Turn and its index entry. */
  async #insertTurnIn(tx: Transaction, turn: IndexedTurn): Promise<void> {
    const [row] = await tx
      .insert(transcript_turn_table)
      .values({
        botId: turn.botId,
        sessionId: turn.sessionId,
        turnId: turn.turnId,
        role: turn.role,
        settledAt: new Date(turn.settledAt),
        text: turn.content,
      })
      .returning({ id: transcript_turn_table.id });

    if (row === undefined) {
      return;
    }

    await tx.run(
      sql`insert into transcript_fts (rowid, text) values (${row.id}, ${turn.content})`
    );
  }

  /** Remove one entry from the virtual table. */
  async #deleteFtsRowIn(
    tx: Transaction,
    id: number,
    text: string
  ): Promise<void> {
    await tx.run(
      sql`insert into transcript_fts (transcript_fts, rowid, text)
        values ('delete', ${id}, ${text})`
    );
  }
}

/** Escape a LIKE pattern so the text matches as it is written. */
function escapeLike(value: string): string {
  return value.replace(/[!%_]/gu, (character) => `!${character}`);
}
