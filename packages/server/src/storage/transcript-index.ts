/**
 * The full-text index over settled main-session Turns.
 *
 * SQLite FTS5 with the `trigram` tokenizer serves Chinese and English substring
 * queries without an external tokenizer. The table stores the metadata a query
 * filters on as UNINDEXED columns, and the query joins `session` so the Bot,
 * the kind, and the soft delete are enforced in one place.
 *
 * The index is a derived read model. The Session Event Log is the source of
 * truth, so a lost row is rebuilt from it and never the other way around.
 *
 * @module
 */

import { TRANSCRIPT_TURN_MAX_CHARS } from "@workspace/agent-client";
import type { AgentToolSet, AgentTurn } from "@workspace/agent-client";
import type { TurnRecord } from "@workspace/agent/store";
import type { Database } from "@workspace/db";
import { session_table } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";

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

/**
 * Extract the text a Turn contributes to recall.
 *
 * Only user text and assistant text enter the index. Tool inputs and outputs
 * are large, they repeat what the transcript already holds, and one command
 * output could outweigh the whole conversation.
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

  return parts.join("\n\n").trim();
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

/** Split text into user-perceived characters, so a code point is one unit. */
const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

/** The number of characters the trigram tokenizer sees. */
function characterCount(text: string): number {
  let count = 0;
  for (const _segment of graphemeSegmenter.segment(text)) {
    count += 1;
  }

  return count;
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

/** One FTS row's cell as text. */
function textCell(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  return typeof value === "number" ? String(value) : "";
}

/** One FTS row's cell as a number. */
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
    const content = turn.content.trim();
    if (content.length === 0) {
      await this.#db.$client.execute({
        sql: "delete from transcript_fts where session_id = ? and turn_id = ?",
        args: [turn.sessionId, turn.turnId],
      });
      return;
    }

    await this.#db.$client.execute({
      sql: "delete from transcript_fts where session_id = ? and turn_id = ?",
      args: [turn.sessionId, turn.turnId],
    });
    await this.#db.$client.execute({
      sql: `insert into transcript_fts
        (content, session_id, turn_id, bot_id, role, settled_at)
        values (?, ?, ?, ?, ?, ?)`,
      args: [
        content,
        turn.sessionId,
        turn.turnId,
        turn.botId,
        turn.role,
        turn.settledAt,
      ],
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

    const [session] = await this.#db
      .select({
        botId: session_table.botId,
        kind: session_table.kind,
        deletedAt: session_table.deletedAt,
      })
      .from(session_table)
      .where(eq(session_table.id, input.sessionId))
      .limit(1);

    if (
      session === undefined ||
      session.kind !== "main" ||
      session.deletedAt !== null
    ) {
      return;
    }

    await this.indexTurn({
      sessionId: input.sessionId,
      turnId: input.turnId,
      botId: session.botId,
      role: input.turn.type,
      content: recallTextOf(input.turn),
      settledAt: input.settledAt,
    });
  }

  /** Search one Bot's settled main-session turns. */
  async search(input: TranscriptSearchInput): Promise<{
    hits: TranscriptSearchHit[];
    total: number;
  }> {
    const query = input.query.trim();
    if (query.length === 0 || input.limit <= 0) {
      return { hits: [], total: 0 };
    }

    const filters: string[] = [
      "transcript_fts.bot_id = ?",
      "session.kind = 'main'",
      "session.deleted_at is null",
      "session.id <> ?",
      // A fork copies an ancestor turn and its id, so one logical turn can sit
      // under two sessions. Keep the earliest session of the copies: a search
      // must not report the same words twice.
      `not exists (
        select 1
        from transcript_fts as other
        join session as other_session on other_session.id = other.session_id
        where other.turn_id = transcript_fts.turn_id
          and other.bot_id = transcript_fts.bot_id
          and other_session.kind = 'main'
          and other_session.deleted_at is null
          and (
            other_session.created_at < session.created_at
            or (
              other_session.created_at = session.created_at
              and other_session.id < session.id
            )
          )
      )`,
    ];
    const args: (string | number)[] = [input.botId, input.currentSessionId];

    if (input.from !== undefined) {
      filters.push("transcript_fts.settled_at >= ?");
      args.push(input.from);
    }
    if (input.to !== undefined) {
      filters.push("transcript_fts.settled_at <= ?");
      args.push(input.to);
    }
    if (input.projectId !== undefined) {
      filters.push("session.project_id = ?");
      args.push(input.projectId);
    }

    const where = filters.join(" and ");
    const match = supportsMatch(query);
    const whereWithMatch = match
      ? `transcript_fts match ? and ${where}`
      : `${where} and transcript_fts.content like ? escape '!'`;
    // The MATCH placeholder opens the condition; the LIKE pattern closes it.
    const queryArgs = match
      ? [matchExpression(query), ...args]
      : [...args, `%${escapeLike(query)}%`];

    const count = await this.#db.$client.execute({
      sql: `select count(*) as total
        from transcript_fts
        join session on session.id = transcript_fts.session_id
        where ${whereWithMatch}`,
      args: queryArgs,
    });
    const total = numberCell(count.rows[0]?.total);

    const snippet = match
      ? "snippet(transcript_fts, 0, '[', ']', '…', 12)"
      : "substr(transcript_fts.content, 1, 160)";
    const rows = await this.#db.$client.execute({
      sql: `select
          transcript_fts.session_id as session_id,
          session.title as title,
          transcript_fts.settled_at as at,
          transcript_fts.role as role,
          ${snippet} as snippet
        from transcript_fts
        join session on session.id = transcript_fts.session_id
        where ${whereWithMatch}
        order by ${match ? "rank" : "transcript_fts.settled_at desc"}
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
      .select({ id: session_table.id, title: session_table.title })
      .from(session_table)
      .where(
        and(
          eq(session_table.id, input.sessionId),
          eq(session_table.kind, "main"),
          eq(session_table.botId, input.botId),
          isNull(session_table.deletedAt)
        )
      )
      .limit(1);

    if (session === undefined || session.id === input.currentSessionId) {
      return null;
    }

    const count = await this.#db.$client.execute({
      sql: "select count(*) as total from transcript_fts where session_id = ?",
      args: [input.sessionId],
    });
    const total = numberCell(count.rows[0]?.total);

    const rows = await this.#db.$client.execute({
      // One turn keeps a bounded excerpt: a page of long turns must not flood
      // the context window of the model that asked for it.
      sql: `select turn_id, role, settled_at, substr(content, 1, ${TRANSCRIPT_TURN_MAX_CHARS}) as content
        from transcript_fts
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
        text: textCell(row.content),
      })),
    };
  }

  /** Whether one session already holds an indexed turn. */
  async hasSessionRows(sessionId: string): Promise<boolean> {
    const result = await this.#db.$client.execute({
      sql: "select 1 as found from transcript_fts where session_id = ? limit 1",
      args: [sessionId],
    });

    return result.rows.length > 0;
  }

  /** Index every settled turn of one session. */
  async indexSessionTurns(
    sessionId: string,
    turns: readonly TurnRecord[]
  ): Promise<void> {
    for (const record of turns) {
      await this.indexSettledTurn({
        sessionId,
        turnId: record.id,
        turn: record.content,
        settledAt: (record.completedAt ?? record.createdAt).getTime(),
      });
    }
  }

  /** Remove every row of one session; a delete and a rebuild both start here. */
  async removeSession(sessionId: string): Promise<void> {
    await this.#db.$client.execute({
      sql: "delete from transcript_fts where session_id = ?",
      args: [sessionId],
    });
  }
}

/** Escape a LIKE pattern so the text matches as it is written. */
function escapeLike(value: string): string {
  return value.replace(/[!%_]/gu, (character) => `!${character}`);
}
