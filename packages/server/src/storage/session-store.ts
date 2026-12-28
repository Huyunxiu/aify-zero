import { DEFAULT_BOT_ID } from "@workspace/agent-client";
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
  session_memory_state_table,
  session_table,
  timer_table,
} from "@workspace/db";
import type { Database, SessionInsertModel, SessionModel } from "@workspace/db";
import { isOutboxDeliveryKind } from "@workspace/shared/ws-protocol";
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
  or,
} from "drizzle-orm";

import { createAllowRuleRepository } from "./allow-rule.repository";
import type { AllowRuleRepository } from "./allow-rule.repository";
import { parseSessionCursor } from "./session-cursor";
import type { Selector } from "./types";

export type StoredSessionModel = SessionModel & {
  allowRules: AllowRule[];
};

export type SaveSessionInput = SessionInsertModel & {
  allowRules?: readonly AllowRule[];
};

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
  readonly #allowRules: AllowRuleRepository;

  constructor(
    db: Database,
    allowRules: AllowRuleRepository = createAllowRuleRepository(db)
  ) {
    this.#db = db;
    this.#allowRules = allowRules;
  }

  async #hydrateOne(
    row: SessionModel | undefined
  ): Promise<StoredSessionModel | null> {
    if (!row) {
      return null;
    }
    const rules = await this.#allowRules.listForScope("session", row.id);
    return { ...row, allowRules: rules };
  }

  async #hydrateMany(rows: SessionModel[]): Promise<StoredSessionModel[]> {
    if (rows.length === 0) {
      return [];
    }
    const bySession = await this.#allowRules.listByScopeIds(
      "session",
      rows.map((row) => row.id)
    );
    return rows.map((row) => ({
      ...row,
      allowRules: bySession.get(row.id) ?? [],
    }));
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

    return await this.#hydrateMany(sessions);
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

    return await this.#hydrateOne(session);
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

    return await this.#hydrateOne(session);
  }
  async listChildSessions(
    parentSessionId: string
  ): Promise<StoredSessionModel[]> {
    const sessions = await this.#db
      .select()
      .from(session_table)
      .where(eq(session_table.parentSessionId, parentSessionId));

    return await this.#hydrateMany(sessions);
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
    return await this.#hydrateMany(rows);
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
    return await this.#hydrateMany(rows);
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
    return await this.#hydrateMany(rows);
  }
  async saveSession(session: SaveSessionInput): Promise<boolean> {
    const { allowRules: initialRules, ...row } = session;
    const [created] = await this.#db
      .insert(session_table)
      .values({
        ...row,
        botId: row.botId ?? DEFAULT_BOT_ID,
      })
      .returning({ id: session_table.id });
    if (!created) {
      return false;
    }
    if (initialRules !== undefined && initialRules.length > 0) {
      await this.#allowRules.replaceForScope(
        "session",
        created.id,
        initialRules
      );
    }
    return true;
  }
  /** Return all non-deleted sessions (main and subagent) belonging to a Bot. */
  async listSessionsByBotId(botId: string): Promise<StoredSessionModel[]> {
    const rows = await this.#db
      .select()
      .from(session_table)
      .where(
        and(eq(session_table.botId, botId), isNull(session_table.deletedAt))
      );
    return await this.#hydrateMany(rows);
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
    return await this.#hydrateMany(rows);
  }

  /**
   * Every session row's stream marker, for the idle compression pass.
   *
   * A soft-deleted session is included on purpose: its log still takes disk
   * space, and no reader waits for it.
   */
  async listSessionStreamStates(): Promise<
    { id: string; activeStreamId: string | null }[]
  > {
    return await this.#db
      .select({
        id: session_table.id,
        activeStreamId: session_table.activeStreamId,
      })
      .from(session_table);
  }

  /** Non-deleted main session ids, for the recall index backfill. */
  async listMainSessionIds(): Promise<string[]> {
    const rows = await this.#db
      .select({ id: session_table.id })
      .from(session_table)
      .where(
        and(eq(session_table.kind, "main"), isNull(session_table.deletedAt))
      );
    return rows.map((row) => row.id);
  }

  async getSessionById(sessionId: string): Promise<StoredSessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      )
      .limit(1);
    return await this.#hydrateOne(session);
  }
  async findSessionRow(sessionId: string): Promise<StoredSessionModel | null> {
    const [session] = await this.#db
      .select()
      .from(session_table)
      .where(eq(session_table.id, sessionId))
      .limit(1);

    return await this.#hydrateOne(session);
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
   * Walk ancestor session ids upward (`forkedFromSessionId ?? parentSessionId`),
   * ordered immediate parent -> root, excluding `sessionId`.
   *
   * Reads raw rows without a soft-delete filter so deleted ancestors do not
   * break Fork history chains, and guards against cycles.
   */
  async listAncestorSessionIds(sessionId: string): Promise<string[]> {
    const ancestors: string[] = [];
    const visited = new Set<string>([sessionId]);
    let currentId: string | null = sessionId;

    while (currentId !== null && ancestors.length < 64) {
      const row = await this.findSessionRow(currentId);
      if (!row) {
        break;
      }
      const nextId = row.forkedFromSessionId ?? row.parentSessionId ?? null;
      if (nextId === null || visited.has(nextId)) {
        break;
      }
      visited.add(nextId);
      ancestors.push(nextId);
      currentId = nextId;
    }

    return ancestors;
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
      await tx
        .delete(session_memory_state_table)
        .where(inArray(session_memory_state_table.sessionId, sessionIds));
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
    const [existing] = await this.#db
      .select({ id: session_table.id })
      .from(session_table)
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      )
      .limit(1);
    if (!existing) {
      return 0;
    }
    await this.#allowRules.replaceForScope("session", sessionId, rules);
    return 1;
  }
  async addSessionAllowRule(
    sessionId: string,
    rule: AllowRule
  ): Promise<number> {
    const [existing] = await this.#db
      .select({ id: session_table.id })
      .from(session_table)
      .where(
        and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
      )
      .limit(1);
    if (!existing) {
      return 0;
    }
    await this.#allowRules.addForScope("session", sessionId, rule);
    return 1;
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
  /**
   * Mark a visible session's settled delivery as read (ADR-0020, ADR-0094).
   *
   * Flips only `done` to `idle`, expires pending Outbox items for all four
   * delivery kinds, and leaves `running`, `idle`, and `canceled` untouched.
   */
  async markSessionRead(sessionId: string): Promise<number> {
    return await this.#db.transaction(async (tx) => {
      const [current] = await tx
        .select({ status: session_table.status })
        .from(session_table)
        .where(
          and(eq(session_table.id, sessionId), isNull(session_table.deletedAt))
        )
        .limit(1);

      if (!current || !isOutboxDeliveryKind(current.status)) {
        return 0;
      }

      let changed = 0;

      if (current.status === "done") {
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
        changed = result.rowsAffected;
      }

      const expired = await tx
        .update(outbox_item_table)
        .set({ expiredAt: new Date() })
        .where(
          and(
            eq(outbox_item_table.sessionId, sessionId),
            isNull(outbox_item_table.deliveredAt),
            isNull(outbox_item_table.expiredAt)
          )
        );

      return current.status === "done" ? changed : expired.rowsAffected;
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
