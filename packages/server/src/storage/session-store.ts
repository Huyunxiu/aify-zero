import {
  appendAllowRule,
  dedupeAllowRules,
  DEFAULT_BOT_ID,
  parseAllowRules,
} from "@workspace/agent-client";
import type {
  AllowRule,
  ApprovalPolicy,
  InboxPayload,
} from "@workspace/agent-client";
import type {
  AgentStore,
  SessionEndStatus,
  SessionStatus,
  StreamActivityOption,
} from "@workspace/agent/store";
import {
  automation_table,
  inbox_item_table,
  outbox_item_table,
  session_table,
  timer_table,
} from "@workspace/db";
import type { Database, SessionInsertModel, SessionModel } from "@workspace/db";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
} from "drizzle-orm";

import { parseSessionCursor } from "./session-cursor";
import type { Selector } from "./types";

export type StoredSessionModel = Omit<SessionModel, "allowRules"> & {
  allowRules: AllowRule[];
};

function normalizeSessionRow(row: SessionModel): StoredSessionModel {
  return {
    ...row,
    allowRules: parseAllowRules(row.allowRules),
  };
}

/** The default page size of the session list. The route and the store use one number. */
export const DEFAULT_SESSION_PAGE_SIZE = 20;

/**
 * All child session ids that one session derives, plus the session itself.
 *
 * A child session is not visible, and only its parent finds it. A deleted parent
 * makes it an orphan, so it goes with the parent. `seen` stops a cycle: good data
 * holds no cycle, but one bad row must not stop a delete.
 */
async function collectSessionSubtree(
  handle: Selector,
  rootId: string
): Promise<string[]> {
  const ids = [rootId];
  const seen = new Set(ids);
  let frontier = [rootId];

  while (frontier.length > 0) {
    const children = await handle
      .select({ id: session_table.id })
      .from(session_table)
      .where(inArray(session_table.parentSessionId, frontier));

    frontier = children.map((child) => child.id).filter((id) => !seen.has(id));

    for (const id of frontier) {
      seen.add(id);
      ids.push(id);
    }
  }

  return ids;
}

export class SessionStore implements Pick<
  AgentStore,
  | "listSessions"
  | "findSessionByParentToolCall"
  | "findSessionBySubagentName"
  | "listChildSessions"
  | "saveSession"
  | "getSessionById"
  | "updateSessionById"
  | "setSessionApprovalPolicy"
  | "findSessionRow"
  | "deleteSession"
  | "listSessionSubtreeIds"
  | "setActiveStream"
  | "setLastPayload"
  | "clearActiveStream"
  | "markSessionRead"
> {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
  }

  async listSessions({
    cursor,
    limit,
    direction,
    kind,
    projectId,
    botId,
  }: {
    cursor?: string;
    limit?: number;
    direction?: "asc" | "desc";
    kind: SessionModel["kind"];
    projectId?: string;
    botId?: string;
  }): Promise<StoredSessionModel[]> {
    const isDesc = direction === "desc";
    const keyset =
      cursor === undefined ? undefined : parseSessionCursor(cursor);
    // The kind is a permanent condition and the cursor is an addition. Without the
    // kind, rows of a subagent enter the page, and a page turn shows them. A deleted
    // session is always excluded too: it does not exist, it is not a list state.
    const conditions = [
      eq(session_table.kind, kind),
      isNull(session_table.deletedAt),
      ...(projectId ? [eq(session_table.projectId, projectId)] : []),
      ...(botId ? [eq(session_table.botId, botId)] : []),
      ...(keyset
        ? [
            // A two-column keyset: compare updatedAt first, then cut the equal batch
            // by id.
            or(
              isDesc
                ? lt(session_table.updatedAt, keyset.updatedAt)
                : gt(session_table.updatedAt, keyset.updatedAt),
              and(
                eq(session_table.updatedAt, keyset.updatedAt),
                isDesc
                  ? lt(session_table.id, keyset.id)
                  : gt(session_table.id, keyset.id)
              )
            ),
          ]
        : []),
    ];

    const sessions = await this.#db
      .select()
      .from(session_table)
      .where(and(...conditions))
      .orderBy(
        isDesc ? desc(session_table.updatedAt) : asc(session_table.updatedAt),
        isDesc ? desc(session_table.id) : asc(session_table.id)
      )
      .limit(limit ?? DEFAULT_SESSION_PAGE_SIZE);

    return sessions.map(normalizeSessionRow);
  }
  async findSessionByParentToolCall({
    parentSessionId,
    toolCallId,
  }: {
    parentSessionId: string;
    toolCallId: string;
  }): Promise<StoredSessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(
        and(
          eq(session_table.parentSessionId, parentSessionId),
          eq(session_table.parentToolCallId, toolCallId)
        )
      )
      .limit(1);

    return session ? normalizeSessionRow(session) : null;
  }
  async findSessionBySubagentName({
    parentSessionId,
    name,
  }: {
    parentSessionId: string;
    name: string;
  }): Promise<StoredSessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(
        and(
          eq(session_table.parentSessionId, parentSessionId),
          eq(session_table.subagentName, name)
        )
      )
      .limit(1);

    return session ? normalizeSessionRow(session) : null;
  }
  async listChildSessions(
    parentSessionId: string
  ): Promise<StoredSessionModel[]> {
    const sessions = await this.#db
      .select()
      .from(session_table)
      .where(eq(session_table.parentSessionId, parentSessionId));

    return sessions.map(normalizeSessionRow);
  }
  /**
   * The Side Sessions of one host session, newest activity first.
   *
   * The order is the one the switcher draws, so the index on the three columns
   * answers it: a side session sorts by the same last-activity value as a main one.
   */
  async listSideSessions(hostSessionId: string): Promise<StoredSessionModel[]> {
    const rows = await this.#db
      .select()
      .from(session_table)
      .where(
        and(
          eq(session_table.parentSessionId, hostSessionId),
          eq(session_table.kind, "side"),
          isNull(session_table.deletedAt)
        )
      )
      .orderBy(desc(session_table.updatedAt), desc(session_table.id));
    return rows.map(normalizeSessionRow);
  }
  /**
   * Promote a Side Session to a top-level session.
   *
   * The row keeps its head, the session it forked from, and its last-activity
   * time: the inherited transcript stays readable and the list order does not
   * jump. The claim writes only a row that is still an undeleted side session.
   */
  async promoteSession(sessionId: string): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({ kind: "main", parentSessionId: null })
      .where(
        and(
          eq(session_table.id, sessionId),
          eq(session_table.kind, "side"),
          isNull(session_table.deletedAt)
        )
      );

    return result.rowsAffected;
  }
  /** For startup recovery: every session that still holds a stream marker, subagents too. */
  async listInterruptedSessions(): Promise<StoredSessionModel[]> {
    const rows = await this.#db
      .select()
      .from(session_table)
      .where(isNotNull(session_table.activeStreamId));
    return rows.map(normalizeSessionRow);
  }
  /**
   * Startup recovery: the sessions that may still hold an answer nobody has run.
   *
   * Both conditions are facts of the row: no stream marker, and a status of
   * `wait_review` — or an `error` that a run wrote while the head turn kept the
   * answer. Whether the head turn really holds one is a fact of the turn, so this
   * layer only takes the candidates.
   */
  async listSessionsHoldingAnAnswer(): Promise<StoredSessionModel[]> {
    const rows = await this.#db
      .select()
      .from(session_table)
      .where(
        and(
          inArray(session_table.status, ["wait_review", "error"]),
          isNull(session_table.activeStreamId),
          isNull(session_table.deletedAt)
        )
      );
    return rows.map(normalizeSessionRow);
  }
  async saveSession(session: SessionInsertModel): Promise<boolean> {
    const result = await this.#db.insert(session_table).values({
      ...session,
      botId: session.botId ?? DEFAULT_BOT_ID,
    });
    return result.rowsAffected > 0;
  }
  /** Return all non-deleted sessions (main and subagent) belonging to a Bot. */
  async listSessionsByBotId(botId: string): Promise<StoredSessionModel[]> {
    const rows = await this.#db
      .select()
      .from(session_table)
      .where(
        and(eq(session_table.botId, botId), isNull(session_table.deletedAt))
      );
    return rows.map(normalizeSessionRow);
  }
  /**
   * Return every non-deleted session that names a Bot as owner or as delegated target.
   *
   * Deleting a Bot must stop on a child session that is still running it, and
   * must not touch the finished ones: those child rows belong to the parent
   * session's Bot, and their history stays.
   */
  async listSessionsByBotOrDelegateBotId(
    botId: string
  ): Promise<StoredSessionModel[]> {
    const rows = await this.#db
      .select()
      .from(session_table)
      .where(
        and(
          or(
            eq(session_table.botId, botId),
            eq(session_table.delegateBotId, botId)
          ),
          isNull(session_table.deletedAt)
        )
      );
    return rows.map(normalizeSessionRow);
  }

  /**
   * The Session that blocks a Memory Consolidation pass, if one exists.
   *
   * A live run, a Side Session, or a Delegated Bot run all use the memory
   * tools, so any of them keeps the pass out. The answer is one indexed row,
   * not a list of every Session the Bot ever had.
   */
  async liveSessionIdOf(botId: string): Promise<string | null> {
    const [session] = await this.#db
      .select({ id: session_table.id })
      .from(session_table)
      .where(
        and(
          eq(session_table.botId, botId),
          isNull(session_table.deletedAt),
          or(
            isNotNull(session_table.activeStreamId),
            inArray(session_table.status, ["running", "wait_review"])
          )
        )
      )
      .limit(1);

    return session?.id ?? null;
  }

  /**
   * The main Sessions of one Bot with activity in `(after, cutoff]`.
   *
   * The watermark makes this a range read, so a pass never loads the Bot's
   * whole history to find the few Sessions it may read.
   */
  async listSessionsForConsolidation(input: {
    botId: string;
    after: number | null;
    cutoff: number;
  }): Promise<StoredSessionModel[]> {
    const conditions = [
      eq(session_table.botId, input.botId),
      eq(session_table.kind, "main"),
      isNull(session_table.deletedAt),
      lte(session_table.updatedAt, new Date(input.cutoff)),
    ];
    if (input.after !== null) {
      conditions.push(gt(session_table.updatedAt, new Date(input.after)));
    }

    const rows = await this.#db
      .select()
      .from(session_table)
      .where(and(...conditions))
      .orderBy(asc(session_table.updatedAt));
    return rows.map(normalizeSessionRow);
  }
  async getSessionById(sessionId: string): Promise<StoredSessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      )
      .limit(1);
    if (!session) {
      return null;
    }

    return normalizeSessionRow(session);
  }
  async findSessionRow(sessionId: string): Promise<StoredSessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(eq(session_table.id, sessionId))
      .limit(1);

    return session ? normalizeSessionRow(session) : null;
  }
  async setLastPayload(
    sessionId: string,
    payload: InboxPayload
  ): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({ lastPayload: payload })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );

    return result.rowsAffected;
  }
  async listSessionSubtreeIds(sessionId: string): Promise<string[]> {
    return await collectSessionSubtree(this.#db, sessionId);
  }
  /**
   * A soft delete: write `deletedAt` and clear the events that are still to come.
   *
   * Claim first, then sweep. The match of `UPDATE … WHERE deleted_at IS NULL` says
   * whether this call removed the session; when two windows delete at one time, one
   * side gets the rows. The sweep uses the ids of the subtree, so the child sessions
   * of the parent go with it.
   */
  async deleteSession(
    sessionId: string,
    deletedAt: Date
  ): Promise<{ removed: boolean; sessionIds: string[] }> {
    return await this.#db.transaction(async (tx) => {
      const sessionIds = await collectSessionSubtree(tx, sessionId);

      const claimed = await tx
        .update(session_table)
        .set({ deletedAt })
        .where(
          and(
            inArray(session_table.id, sessionIds),
            isNull(session_table.deletedAt)
          )
        )
        .returning({ id: session_table.id });

      if (claimed.length === 0) {
        return { removed: false, sessionIds: [] };
      }

      // Delete only the events that are still to come: outbox items, inbox items, and
      // timers. The turns and the steps stay, because they are the session record that
      // the trash restores (ADR 0022).
      await tx
        .delete(outbox_item_table)
        .where(inArray(outbox_item_table.sessionId, sessionIds));
      await tx
        .delete(inbox_item_table)
        .where(inArray(inbox_item_table.sessionId, sessionIds));
      await tx
        .delete(timer_table)
        .where(inArray(timer_table.sessionId, sessionIds));
      // A deleted run is no longer a merged target. The Automation keeps its
      // configuration and names a new one on the next firing.
      await tx
        .update(automation_table)
        .set({ mergedSessionId: null })
        .where(inArray(automation_table.mergedSessionId, sessionIds));

      return { removed: true, sessionIds };
    });
  }
  async updateSessionById(sessionId: string, title: string): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({ title })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );
    return result.rowsAffected;
  }
  async setSessionApprovalPolicy(
    sessionId: string,
    policy: ApprovalPolicy
  ): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({ approvalPolicy: policy })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );
    return result.rowsAffected;
  }
  async setSessionAllowRules(
    sessionId: string,
    rules: readonly AllowRule[]
  ): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({ allowRules: dedupeAllowRules(rules) })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );
    return result.rowsAffected;
  }
  async addSessionAllowRule(
    sessionId: string,
    rule: AllowRule
  ): Promise<number> {
    const existing = await this.getSessionById(sessionId);
    if (!existing) {
      return 0;
    }
    return await this.setSessionAllowRules(
      sessionId,
      appendAllowRule(existing.allowRules, rule)
    );
  }
  async setActiveStream(
    sessionId: string,
    streamId: string,
    { recordActivity }: StreamActivityOption
  ): Promise<number> {
    const result = await this.#db
      .update(session_table)
      .set({
        activeStreamId: streamId,
        status: "running",
        ...(recordActivity ? { updatedAt: new Date() } : {}),
      })
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      );
    return result.rowsAffected;
  }
  async clearActiveStream(
    sessionId: string,
    streamId: string,
    status: SessionEndStatus,
    { recordActivity }: StreamActivityOption
  ): Promise<number> {
    // Compare-and-clear: a stream that has already been superseded leaves the
    // newer stream's marker alone.
    const result = await this.#db
      .update(session_table)
      .set({
        activeStreamId: null,
        status,
        ...(recordActivity ? { updatedAt: new Date() } : {}),
      })
      .where(
        and(
          eq(session_table.id, sessionId),
          eq(session_table.activeStreamId, streamId)
        )
      );
    return result.rowsAffected;
  }
  async markSessionRead(sessionId: string): Promise<number> {
    return await this.#db.transaction(async (tx) => {
      // Only `done` counts. A session that already started a new turn, or that sits
      // in `canceled`/`error`, must not go back to `idle` because of one read.
      const result = await tx
        .update(session_table)
        .set({ status: "idle" })
        .where(
          and(
            eq(session_table.id, sessionId),
            eq(session_table.status, "done"),
            isNull(session_table.deletedAt)
          )
        );

      // No change of status means nothing happened. A session that runs or that
      // already failed keeps its pending rows, even when the page calls this.
      if (result.rowsAffected === 0) {
        return 0;
      }

      // A read mark also counts as reading the system notices of this session: their
      // rows point at turns of the session record. If they stay, a later run that
      // writes `done` again shows the old rows together with the new ones.
      await tx
        .update(outbox_item_table)
        .set({ expiredAt: new Date() })
        .where(
          and(
            eq(outbox_item_table.sessionId, sessionId),
            isNull(outbox_item_table.deliveredAt),
            isNull(outbox_item_table.expiredAt)
          )
        );

      return result.rowsAffected;
    });
  }

  /** Batch-read `status` values for a list of session ids (e.g. child subagents). */
  async listSessionStatuses(
    ids: readonly string[]
  ): Promise<Record<string, SessionStatus>> {
    if (ids.length === 0) {
      return {};
    }

    const rows = await this.#db
      .select({ id: session_table.id, status: session_table.status })
      .from(session_table)
      .where(inArray(session_table.id, [...ids]));

    const statuses: Record<string, SessionStatus> = {};
    for (const row of rows) {
      statuses[row.id] = row.status;
    }
    return statuses;
  }
}
