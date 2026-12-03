import type {
  AgentTurn,
  BackgroundSubagentItem,
  SessionStatus,
} from "@workspace/agent-client";
import { USER_MESSAGE_INBOX_KIND } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { logger } from "@workspace/shared/logger";

import { AgentSession } from "../agent-session";
import type { Agent } from "../agents";
import { Capabilities } from "../extensions/capabilities";
import type {
  SubagentCreateRequest,
  SubagentCreated,
  SubagentHandoff,
  SubagentListResult,
  SubagentStopped,
  SubagentSummary,
  Subagents,
} from "../extensions/capabilities";
import { resolveDeliverAt } from "../inbox/delivery";
import type { NoticeWriter } from "../inbox/notice-writer";
import type { RunHandle, SessionEventRegistry } from "../session-events";
import type { AgentStore } from "../storage";
import type { SessionEndStatus, SessionRecord } from "../storage/types";
import type { AgentToolSet } from "../types";
import {
  buildPromptTurn,
  buildSubagent,
  readSubagentResult,
  resolveSubagentSession,
  subagentTypeOf,
} from "./create";
import type { SubagentHost } from "./create";
import { DEFAULT_SUBAGENT_TYPE, getSubagentDefinition } from "./definitions";
import type { SubagentDefinition } from "./definitions";
import { normalizeSubagentName } from "./names";
import { settledStatus, subagentNoticeRequest } from "./notice";

export interface SubagentSupervisorOptions {
  store: AgentStore;
  /** The runner's session event registry; child sessions register in it like any other. */
  registry: SessionEventRegistry<AgentToolSet>;
  /** Notice writer used for settlement and recovery notices. */
  notices?: NoticeWriter;
  /** How many subagents one parent session may run at once. */
  limit?: number;
  /** The wall clock a single child run may take, in milliseconds. Zero disables it. */
  timeoutMs?: number;
  /** The clock, so tests can advance or fix run age without waiting. */
  now?: () => number;
  /** Warning sink; defaults to the shared logger. */
  warn?: (message: string, error?: unknown) => void;
}

const DEFAULT_LIMIT = 8;
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;

/** Refused before it started: the parent already runs its limit of subagents. */
export class SubagentLimitReachedError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(
      `subagent limit reached (${limit} running); wait for one to finish or stop one`
    );
    this.name = "SubagentLimitReachedError";
    this.limit = limit;
  }
}

/** The caller named a subagent this session does not hold. */
export class SubagentNotFoundError extends Error {
  constructor(name: string) {
    super(`No subagent named "${name}".`);
    this.name = "SubagentNotFoundError";
  }
}

/** The definition a child was started as; a row written before types reads as general. */
const definitionOf = (child: SessionRecord): SubagentDefinition =>
  getSubagentDefinition(subagentTypeOf(child.metadata)) ??
  getSubagentDefinition(DEFAULT_SUBAGENT_TYPE)!;

/** The three things every decision about one child needs. */
type ChildRun = {
  sessionId: string;
  name: string | null;
  definition: SubagentDefinition;
};

/**
 * Instance-scoped supervisor of subagent lifecycles for one runner.
 *
 * Owns the per-parent decision locks, child start timestamps, and silence marks
 * for children taken down with their parent, so two runner instances never share
 * state or bypass each other's lock.
 */
export class SubagentSupervisor {
  readonly #store: AgentStore;
  readonly #registry: SessionEventRegistry<AgentToolSet>;
  readonly #notices: NoticeWriter | undefined;
  readonly #limit: number;
  readonly #timeoutMs: number;
  readonly #now: () => number;
  readonly #warn: (message: string, error?: unknown) => void;

  /** When each live child run started, so `list-agents` can report its age. */
  readonly #started = new Map<string, number>();

  /**
   * The one decision at a time about a session's subagents, per parent session.
   *
   * Keyed by the parent session and not by the parent `Agent` or capability
   * instance, because a child outlives the parent run that started it and its
   * settlement arrives later under the same supervisor.
   */
  readonly #locks = new Map<string, Promise<void>>();

  /**
   * Children being stopped because their parent stopped or was deleted.
   *
   * A child taken down with its parent writes no completion notice on
   * cancellation: the user asked for the stop, and the parent's next turn should
   * not open with news of it.
   */
  readonly #silenced = new Set<string>();

  constructor(options: SubagentSupervisorOptions) {
    this.#store = options.store;
    this.#registry = options.registry;
    this.#notices = options.notices;
    this.#limit = options.limit ?? DEFAULT_LIMIT;
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#now = options.now ?? Date.now;
    this.#warn =
      options.warn ??
      ((message, error) => {
        logger.warn(message, error);
      });
  }

  /**
   * Bind this supervisor to one parent agent as its `subagents` capability.
   *
   * A child run starts and returns immediately: the delegation answers once the
   * stream registers, and the settlement arrives later as a completion notice.
   */
  forParent(agent: Agent): Subagents {
    const parentSessionId = agent.sessionId;

    return {
      create: async (
        request: SubagentCreateRequest
      ): Promise<SubagentCreated> =>
        await this.#withLock(parentSessionId, async () => {
          const existing = await this.#store.findSessionByParentToolCall({
            parentSessionId,
            toolCallId: request.toolCallId,
          });
          const replaysRunningChild =
            existing !== null && this.#liveRun(existing.id) !== undefined;

          if (!replaysRunningChild) {
            await this.#assertCapacity(parentSessionId);
          }

          const { sessionId, name, turns } = await resolveSubagentSession(
            this.#store,
            {
              parentSessionId,
              toolCallId: request.toolCallId,
              description: request.description,
              prompt: request.prompt,
              botId: agent.context.botId,
              projectId: agent.context.projectId,
              approvalPolicy: agent.approvalPolicy,
              subagentType: request.definition.name,
            }
          );

          if (replaysRunningChild) {
            const row = await this.#store.getSessionById(sessionId);
            if (row !== null) {
              await this.#hold(agent, {
                child: row,
                definition: request.definition,
                text: request.prompt,
                dedupeKey: `create:${request.toolCallId}`,
              });
            }

            return { name, sessionId };
          }

          await this.#runChild(agent, {
            child: {
              sessionId,
              name,
              definition: request.definition,
            },
            turns,
          });

          return { name, sessionId };
        }),

      list: async (): Promise<SubagentListResult> => {
        const rows = await this.#childrenOf(parentSessionId);
        const named = rows.filter((child) => child.subagentName !== null);

        const subagents = named.map((child): SubagentSummary => {
          const { status, runningSince } = this.#activityStatus(child);

          return {
            name: child.subagentName!,
            sessionId: child.id,
            kind: "subagent",
            subagentType: subagentTypeOf(child.metadata),
            status,
            ...(runningSince !== undefined
              ? { runningMs: Math.max(0, this.#now() - runningSince) }
              : {}),
          };
        });

        return {
          running: subagents.filter((child) => child.status === "running")
            .length,
          limit: this.#limit,
          subagents,
        };
      },

      handoff: async ({
        name,
        text,
        dedupeKey,
      }: {
        name: string;
        text: string;
        dedupeKey: string;
      }): Promise<SubagentHandoff> => {
        const child = await this.#resolveByName(parentSessionId, name);
        const definition = definitionOf(child);

        return await this.#withLock(parentSessionId, async () => {
          const live = this.#liveRun(child.id) !== undefined;

          if (!live) {
            await this.#assertCapacity(parentSessionId);
          }

          await this.#hold(agent, { child, definition, text, dedupeKey });

          if (live) {
            return "queued";
          }

          await this.#runChild(agent, {
            child: {
              sessionId: child.id,
              name: child.subagentName,
              definition,
            },
          });

          return "started";
        });
      },

      stop: async ({ name }: { name: string }): Promise<SubagentStopped> => {
        const child = await this.#resolveByName(parentSessionId, name);

        return await this.#withLock(parentSessionId, async () => {
          const dropped = await this.#store.deleteInboxItems(child.id);
          const run = this.#liveRun(child.id);

          if (run !== undefined) {
            run.agent.abort();
            return { stopped: true, dropped };
          }

          const latest = (await this.#store.getSessionById(child.id)) ?? child;
          if (latest.activeStreamId !== null) {
            await this.#clearStaleStream(latest.id, latest.activeStreamId);

            void this.#notices?.write(
              subagentNoticeRequest({
                parentSessionId,
                sessionId: latest.id,
                name: latest.subagentName ?? latest.id,
                subagentType: definitionOf(latest).name,
                status: "canceled",
                report: "",
                dropped,
                runKey: latest.activeStreamId,
              })
            );
          }

          return { stopped: false, dropped };
        });
      },
    };
  }

  /**
   * List every non-deleted child subagent owned by one session, active first.
   *
   * Strictly follows `parentSessionId` so forked sessions never surface the
   * source session's subagents.
   */
  async listForSession(
    parentSessionId: string
  ): Promise<BackgroundSubagentItem[]> {
    const rows = await this.#childrenOf(parentSessionId);
    const items = rows
      .filter((child) => child.deletedAt === null)
      .map((child) => this.#toActivityItem(child));

    return items.toSorted((left, right) => {
      const leftActive = isActiveSubagentStatus(left.status) ? 0 : 1;
      const rightActive = isActiveSubagentStatus(right.status) ? 0 : 1;
      if (leftActive !== rightActive) {
        return leftActive - rightActive;
      }
      if (left.updatedAt !== right.updatedAt) {
        return right.updatedAt - left.updatedAt;
      }
      if (left.createdAt !== right.createdAt) {
        return right.createdAt - left.createdAt;
      }
      return left.sessionId.localeCompare(right.sessionId);
    });
  }

  /**
   * Silently stop one running child subagent when requested by a person.
   *
   * Silences completion notice delivery and clears unread child inbox items so
   * an explicit user stop never wakes the parent session unexpectedly.
   */
  async stopOneByUser(
    parentSessionId: string,
    subagentId: string
  ): Promise<{ stopped: boolean }> {
    const child = await this.#store.getSessionById(subagentId);
    if (
      child === null ||
      child.kind !== "subagent" ||
      child.parentSessionId !== parentSessionId ||
      child.deletedAt !== null
    ) {
      throw new SubagentNotFoundError(subagentId);
    }

    let live: RunHandle | undefined;
    let hadStaleStream = false;

    try {
      await this.#withLock(parentSessionId, async () => {
        await this.#store.deleteInboxItems(child.id);
        this.#silenced.add(child.id);
        live = this.#liveRun(child.id);
        if (live !== undefined) {
          live.agent.abort();
        }
      });

      if (live !== undefined) {
        await live.whenFinished();
      }
    } finally {
      await this.#withLock(parentSessionId, async () => {
        if (this.#liveRun(child.id) === undefined) {
          this.#silenced.delete(child.id);
          this.#started.delete(child.id);
        }

        const latest = await this.#store.getSessionById(child.id);
        if (
          latest !== null &&
          latest.activeStreamId !== null &&
          this.#liveRun(child.id) === undefined
        ) {
          await this.#clearStaleStream(latest.id, latest.activeStreamId);
          hadStaleStream = true;
        }

        const settledRow = await this.#store.getSessionById(child.id);
        if (settledRow !== null && settledRow.deletedAt === null) {
          this.#broadcastActivity(parentSessionId, settledRow);
        }
      });
    }

    return { stopped: live !== undefined || hadStaleStream };
  }

  /**
   * Stop every child subagent of a parent session and clear stale child stream
   * markers using a deadlock-free 3-phase protocol:
   * (a) under the per-parent lock, discard unread child inbox items, silence
   * children, and call `abort()` on live entries;
   * (b) outside the lock, await `whenFinished()` on all aborted entries so their
   * settlement handlers can acquire the lock without deadlocking;
   * (c) in `finally` under the lock, clear leftover silence marks and clear any
   * remaining stale `activeStreamId` rows whose entries are no longer live.
   */
  async stopChildren(parentSessionId: string): Promise<void> {
    const childIds: string[] = [];
    const liveRuns: RunHandle[] = [];

    try {
      await this.#withLock(parentSessionId, async () => {
        const children = await this.#store.listChildSessions(parentSessionId);

        // Discard unread items before silencing and aborting so a child that
        // finishes cleanly right at stop time cannot start a follow-up run.
        // Intentionally overrides the earlier ADR-0042 sentence per AIFY0-148.
        for (const child of children) {
          await this.#store.deleteInboxItems(child.id);
        }

        for (const child of children) {
          this.#silenced.add(child.id);
          childIds.push(child.id);

          const run = this.#liveRun(child.id);
          if (run !== undefined) {
            liveRuns.push(run);
            run.agent.abort();
          }
        }
      });

      if (childIds.length === 0) {
        return;
      }

      await Promise.all(liveRuns.map((run) => run.whenFinished()));
    } finally {
      if (childIds.length > 0) {
        await this.#withLock(parentSessionId, async () => {
          for (const childId of childIds) {
            if (this.#liveRun(childId) === undefined) {
              this.#silenced.delete(childId);
              this.#started.delete(childId);
            }
          }

          const children = await this.#store.listChildSessions(parentSessionId);
          for (const child of children) {
            if (child.activeStreamId && this.#liveRun(child.id) === undefined) {
              await this.#clearStaleStream(child.id, child.activeStreamId);
              const updated = await this.#store.getSessionById(child.id);
              if (updated !== null && updated.deletedAt === null) {
                this.#broadcastActivity(parentSessionId, updated);
              }
            }
          }
        });
      }
    }
  }

  /**
   * Announce the subagent runs a previous process left behind.
   *
   * Must run after stale notices from the prior process are dropped, so the
   * recovery notices written here survive and wake the parent using its stored
   * `lastPayload`.
   */
  async reportRecovered(
    recovered: readonly { sessionId: string }[]
  ): Promise<void> {
    if (this.#notices === undefined) {
      return;
    }

    for (const outcome of recovered) {
      const row = await this.#store.getSessionById(outcome.sessionId);

      if (
        row === null ||
        row.kind !== "subagent" ||
        row.parentSessionId === null
      ) {
        continue;
      }

      const parent = await this.#store.getSessionById(row.parentSessionId);
      if (parent === null || parent.lastPayload === null) {
        this.#warn(
          `[subagent] ${row.parentSessionId} has no model to wake with; its notice is skipped`
        );
        continue;
      }

      const turns = AgentSession.toAgentTurns(
        await this.#store.getBranchTurns(row.id)
      );
      const { report, status } = readSubagentResult(turns);

      await this.#notices.write({
        ...subagentNoticeRequest({
          parentSessionId: row.parentSessionId,
          sessionId: row.id,
          name: row.subagentName ?? row.id,
          subagentType: subagentTypeOf(row.metadata),
          // A crash does not make every run a failure: one that had answered
          // and only failed to clear its marker reads as `done`. An empty
          // answer still settles as an error, matching live settlement.
          status: settledStatus(status, report),
          report,
          dropped: 0,
        }),
        payload: parent.lastPayload,
      });
    }
  }

  // Read the parent's approval pattern at child start time because the
  // composition root registers it after `Agent` constructs `subagents`.
  #hostOf(agent: Agent): SubagentHost {
    return {
      context: agent.context,
      tools: agent.tools,
      toolExposure: agent.toolExposure,
      toolRoute: agent.toolRoute,
      resolveModel: agent.resolveModel,
      sessionId: agent.sessionId,
      toolApprovalPattern: agent.toolApprovalPattern,
      compaction: agent.extensions.capability(Capabilities.compaction),
      approvalPolicy: agent.approvalPolicy,
    };
  }

  async #childrenOf(parentSessionId: string): Promise<SessionRecord[]> {
    const rows = await this.#store.listChildSessions(parentSessionId);
    return rows.filter((child) => child.kind === "subagent");
  }

  async #assertCapacity(parentSessionId: string): Promise<void> {
    const rows = await this.#childrenOf(parentSessionId);
    const running = rows.filter(
      (child) => this.#liveRun(child.id) !== undefined
    ).length;

    if (running >= this.#limit) {
      throw new SubagentLimitReachedError(this.#limit);
    }
  }

  async #resolveByName(
    parentSessionId: string,
    name: string
  ): Promise<SessionRecord> {
    const row = await this.#store.findSessionBySubagentName({
      parentSessionId,
      name: normalizeSubagentName(name),
    });

    if (row === null) {
      throw new SubagentNotFoundError(name);
    }

    return row;
  }

  async #baseTurns(childSessionId: string) {
    const row = await this.#store.getSessionById(childSessionId);

    return AgentSession.toAgentTurns(
      await this.#store.getBranchTurns(childSessionId, {
        activeStreamId: row?.activeStreamId ?? undefined,
      })
    );
  }

  #hold(
    parentAgent: Agent,
    input: {
      child: SessionRecord;
      definition: SubagentDefinition;
      text: string;
      dedupeKey: string;
    }
  ) {
    const run = this.#liveRun(input.child.id);

    return this.#store.insertInboxItem({
      sessionId: input.child.id,
      kind: USER_MESSAGE_INBOX_KIND,
      dedupeKey: input.dedupeKey,
      deliverAt: resolveDeliverAt({
        mode: "steering",
        running: run !== undefined,
        streamKind: run?.agent.streamKind,
      }),
      content: buildPromptTurn(input.text),
      payload: {
        model: input.definition.model ?? parentAgent.context.model,
      },
    });
  }

  async #settleRun(
    parentAgent: Agent,
    child: ChildRun,
    childAgent: Agent,
    status: SessionEndStatus,
    timer: ReturnType<typeof setTimeout> | undefined
  ): Promise<void> {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    this.#started.delete(child.sessionId);

    const parentSessionId = parentAgent.sessionId;
    const { report } = readSubagentResult(childAgent.session.turns);
    const settled = settledStatus(status, report) as SessionEndStatus;

    // Settling and deciding who reads what next are one locked step so a
    // concurrent delegation does not count an evicted slot before the next
    // turn opens.
    await this.#withLock(parentSessionId, async () => {
      try {
        const run = this.#registry.run(child.sessionId);
        if (run !== undefined) {
          await this.#registry.finishRun(run);
        }
        try {
          await this.#store.endRun({
            sessionId: child.sessionId,
            runId: child.sessionId,
            outcome:
              status === "error"
                ? "failed"
                : status === "canceled" || status === "timed-out"
                  ? "canceled"
                  : "done",
            at: Date.now(),
          });
        } catch (error) {
          this.#warn("[subagent] failed to record the run end", error);
        }
        await this.#store.clearActiveStream(
          child.sessionId,
          child.sessionId,
          status,
          { recordActivity: true }
        );
      } catch (error) {
        this.#warn("[subagent] failed to settle the child row", error);
      }

      // A stopped or failed run drops unread items and reports how many went;
      // `wait_review` is parked rather than finished, and `done` opens the next
      // turn for them below.
      const dropped =
        status === "done" || status === "wait_review"
          ? 0
          : await this.#store.deleteInboxItems(child.sessionId);

      // Consume the silence mark regardless of status; a run that still finished
      // cleanly before abort took effect still reports to its parent.
      const silent =
        this.#silenced.delete(child.sessionId) && status !== "done";

      if (!silent) {
        void this.#notices?.write(
          subagentNoticeRequest({
            parentSessionId,
            sessionId: child.sessionId,
            name: child.name ?? child.sessionId,
            subagentType: child.definition.name,
            status: settled,
            report,
            dropped,
            runKey: childAgent.session.turns.at(-1)?.id,
          })
        );
      }

      const settledRow = await this.#store.getSessionById(child.sessionId);
      if (settledRow !== null && settledRow.deletedAt === null) {
        this.#broadcastActivity(parentSessionId, settledRow);
      }

      if (status !== "done") {
        return;
      }

      const stillWaiting = await this.#store.listInboxItems(child.sessionId);
      if (stillWaiting.length === 0) {
        return;
      }

      try {
        await this.#runChild(parentAgent, { child });
      } catch (error) {
        this.#warn(
          "[subagent] failed to start the run behind a waiting item",
          error
        );
      }
    });
  }

  async #runChild(
    parentAgent: Agent,
    input: {
      child: ChildRun;
      turns?: AgentTurn<AgentToolSet>[];
    }
  ): Promise<void> {
    const { sessionId, name, definition } = input.child;
    const base = input.turns ?? (await this.#baseTurns(sessionId));
    const items = await this.#store.listInboxItems(sessionId);
    const claims = items.map((item) => ({
      inboxId: item.id,
      turn: item.content,
    }));

    if (base.length === 0 && claims.length === 0) {
      return;
    }

    const childAgent = buildSubagent(this.#hostOf(parentAgent), {
      definition,
      sessionId,
      turns: base,
      store: this.#store,
      isCurrentRun: (streamId) => {
        const live = this.#registry.liveRun(sessionId);
        return live === undefined || live.streamId === streamId;
      },
    });

    // Record activeStreamId before starting the stream so a fast completion
    // can find and clear its own marker on finish.
    await this.#store.startRun({
      sessionId,
      runId: sessionId,
      trigger: "subagent",
      at: Date.now(),
    });
    await this.#store.setActiveStream(sessionId, sessionId, {
      recordActivity: true,
    });

    let timedOut = false;
    const timer =
      this.#timeoutMs > 0
        ? setTimeout(() => {
            this.#warn(`[subagent] ${name ?? sessionId} hit its time limit`);
            timedOut = true;
            childAgent.abort();
          }, this.#timeoutMs)
        : undefined;

    try {
      const stream = await childAgent.stream({
        turns: base,
        ...(claims.length === 0 ? {} : { claims }),
        model: childAgent.context.model,
        streamId: sessionId,
        signal: { type: "turn" },
        onFinish: async (status) =>
          await this.#settleRun(
            parentAgent,
            input.child,
            childAgent,
            timedOut && status === "canceled" ? "timed-out" : status,
            timer
          ),
      });

      this.#registry.registerRun(sessionId, childAgent, stream);
      this.#started.set(sessionId, this.#now());
      const activeRow = await this.#store.getSessionById(sessionId);
      if (activeRow !== null && activeRow.deletedAt === null) {
        this.#broadcastActivity(parentAgent.sessionId, activeRow);
      }
    } catch (error) {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      await childAgent.dispose();

      try {
        await this.#store.endRun({
          sessionId,
          runId: sessionId,
          outcome: "failed",
          at: Date.now(),
          failure: getErrorMessage(error),
        });
        await this.#store.clearActiveStream(sessionId, sessionId, "error", {
          recordActivity: true,
        });
        const failedRow = await this.#store.getSessionById(sessionId);
        if (failedRow !== null && failedRow.deletedAt === null) {
          this.#broadcastActivity(parentAgent.sessionId, failedRow);
        }
      } catch (clearError) {
        this.#warn("[subagent] failed to clear the active stream", clearError);
      }

      throw error;
    }
  }

  #clearStaleStream(sessionId: string, streamId: string): Promise<number> {
    return this.#store.clearActiveStream(sessionId, streamId, "canceled", {
      recordActivity: false,
    });
  }

  #liveRun(childSessionId: string): RunHandle | undefined {
    return this.#registry.liveRun(childSessionId);
  }

  async #withLock<T>(
    parentSessionId: string,
    work: () => Promise<T>
  ): Promise<T> {
    const previous = this.#locks.get(parentSessionId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ours = previous.then(() => gate);
    this.#locks.set(parentSessionId, ours);

    await previous;
    try {
      return await work();
    } finally {
      release();
      // Drop the chain once nobody else is queued behind us.
      if (this.#locks.get(parentSessionId) === ours) {
        this.#locks.delete(parentSessionId);
      }
    }
  }

  #activityStatus(child: SessionRecord): {
    status: SessionStatus;
    runningSince?: number;
  } {
    const live = this.#liveRun(child.id) !== undefined;
    const started = this.#started.get(child.id);
    const status: SessionStatus = live
      ? "running"
      : child.status === "running"
        ? "idle"
        : child.status;

    return {
      status,
      ...(live && started !== undefined ? { runningSince: started } : {}),
    };
  }

  #toActivityItem(child: SessionRecord): BackgroundSubagentItem {
    const { status, runningSince } = this.#activityStatus(child);
    return {
      sessionId: child.id,
      name: child.subagentName ?? child.id,
      subagentType: subagentTypeOf(child.metadata),
      status,
      createdAt: child.createdAt.getTime(),
      updatedAt: child.updatedAt.getTime(),
      ...(runningSince === undefined ? {} : { runningSince }),
    };
  }

  #broadcastActivity(parentSessionId: string, child: SessionRecord): void {
    this.#registry.broadcastActivity(parentSessionId, {
      kind: "subagent",
      action: "upsert",
      item: this.#toActivityItem(child),
    });
  }
}

const isActiveSubagentStatus = (status: SessionStatus): boolean =>
  status === "running" || status === "wait_review";
