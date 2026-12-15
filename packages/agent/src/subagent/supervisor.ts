import type {
  AgentTurn,
  ApprovalPolicy,
  BackgroundSubagentItem,
  SessionStatus,
  SubagentApprovalAnswer,
  SubagentApprovalOutcome,
  SubagentDelegateBot,
  TextStreamToolApprovalResponseEvent,
} from "@workspace/agent-client";
import {
  addToolApprovalResponse,
  findPendingApprovals,
  findToolApprovalRequests,
  generateSessionId,
  heldApprovalTurn,
  USER_MESSAGE_INBOX_KIND,
} from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import { getErrorMessage } from "@workspace/shared/errors";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";

import { AgentSession } from "../agent-session";
import type { Agent } from "../agents";
import type { ArtifactStorePort } from "../artifacts";
import type {
  SubagentCreateRequest,
  SubagentCreated,
  SubagentHandoff,
  SubagentListResult,
  SubagentStopped,
  SubagentSummary,
  Subagents,
} from "../extensions/capabilities";
import { retainAgentLease } from "../extensions/lifecycle";
import { resolveDeliverAt } from "../inbox/delivery";
import type { NoticeWriter } from "../inbox/notice-writer";
import type { SteeringSignal } from "../inbox/steering";
import type { JobRegistry } from "../jobs/registry";
import { AgentRunnerError } from "../runtime/errors";
import type { RunHandle, SessionEventRegistry } from "../session-events";
import type { AgentStore, TurnBranchRead } from "../storage";
import type { SessionEndStatus, SessionRecord } from "../storage/types";
import type { AgentToolSet } from "../types";
import {
  buildPromptTurn,
  buildSubagent,
  readSubagentResult,
  resolveSubagentSession,
  subagentHostOf,
  subagentTypeOf,
} from "./create";
import type { SubagentHost } from "./create";
import { DEFAULT_SUBAGENT_TYPE, getSubagentDefinition } from "./definitions";
import type { SubagentDefinition } from "./definitions";
import { DELEGATED_BOT_SUBAGENT_TYPE } from "./delegation";
import type {
  DelegatedAgentBuilder,
  SubagentHostRequest,
  SubagentHostResolution,
} from "./delegation";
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
  /**
   * Resolves a fresh host for a queued continuation.
   *
   * A child can settle after the run that started it ended. The runner then
   * assembles the parent session again from its latest configuration, keeps one
   * hold on that assembly, and hands the child the host plus the release. When
   * the resolver is absent, the supervisor keeps its own hold on the still-live
   * parent generation instead.
   */
  resolveContinuationHost?: (input: {
    parentSessionId: string;
    childSessionId: string;
  }) => Promise<ContinuationHost | undefined>;
  /**
   * Resolve a custom Bot into everything a Delegated Bot run needs.
   *
   * The agent package cannot read Bot rows or acquire sandboxes, so the host
   * supplies this. Without it no Delegated Bot can start; the built-in
   * Subagents keep working.
   */
  resolveSubagentHost?: (
    request: SubagentHostRequest
  ) => Promise<SubagentHostResolution>;
  /** Build a Delegated Bot through the single composition root. */
  createDelegatedAgent?: DelegatedAgentBuilder;
  /** Read a Bot's display name and avatar; absent leaves the row unnamed. */
  resolveDelegatedBotLabel?: (
    botId: string
  ) => Promise<{ name: string; avatarPath: string | null } | null>;
  /** Process-wide job registry, so a Delegated Bot's job tools work. */
  jobs?: JobRegistry;
  /** The steering signal a Delegated Bot's waits listen to. */
  steering?: (sessionId: string) => SteeringSignal;
  /** Artifact store port used to attach structured deliverables to settlement notices. */
  artifacts?: ArtifactStorePort;
}

/** A host a continuation run uses, and the hold that keeps it alive. */
export type ContinuationHost = {
  readonly host: SubagentHost;
  readonly release: () => Promise<void>;
};

const DEFAULT_LIMIT = 8;
const DEFAULT_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * How many of a child's newest Turns a snapshot reads.
 *
 * The open calls live in the head assistant Turn, and a stop rewrites that Turn
 * in place, so the window only has to survive a Turn written after it. The store
 * bounds the read to these Turns, so a child that has run for days costs what a
 * child that just started costs.
 */
const HEAD_TURN_WINDOW = 4;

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

/** The caller named a subagent name or child session that this session does not hold. */
export class SubagentNotFoundError extends Error {
  constructor(target: string, parentSessionId?: string) {
    super(
      parentSessionId === undefined
        ? `No subagent named "${target}".`
        : `No subagent session "${target}" in session "${parentSessionId}".`
    );
    this.name = "SubagentNotFoundError";
  }
}

/** The caller named a custom Bot that this session may not start any more.
 *
 * A Bot is revoked when a person removes it from the policy or deletes it. A
 * finished transcript keeps its rows; only the next message is refused.
 */
export class SubagentUnavailableError extends Error {
  constructor(botId: string) {
    super(
      `The custom Bot "${botId}" is not available to this session: it was deleted, or the Bot's delegation policy no longer allows it.`
    );
    this.name = "SubagentUnavailableError";
  }
}

/** The caller named a held call that this child no longer waits on. */
export class SubagentApprovalNotFoundError extends Error {
  constructor(approvalId: string, childSessionId: string) {
    super(
      `No held call "${approvalId}" waits in subagent session "${childSessionId}".`
    );
    this.name = "SubagentApprovalNotFoundError";
  }
}

/**
 * A child run cannot continue because its parent session gives no host.
 *
 * A child that outlives its parent run is assembled again from the parent
 * session's latest configuration. A host that never ran a turn has nothing to
 * assemble, and its children cannot be continued at all.
 */
export class SubagentHostUnavailableError extends Error {
  constructor(parentSessionId: string) {
    super(
      `Session "${parentSessionId}" holds no host configuration to continue its subagent.`
    );
    this.name = "SubagentHostUnavailableError";
  }
}

export type { SubagentApprovalAnswer, SubagentApprovalOutcome };

/** Whether a child waits for a person's decision rather than work. */
const isParked = (status: SessionStatus): boolean => status === "wait_review";

/** The definition a child was started as; a row written before types reads as general. */
const definitionOf = (child: SessionRecord): SubagentDefinition =>
  getSubagentDefinition(subagentTypeOf(child.metadata)) ??
  getSubagentDefinition(DEFAULT_SUBAGENT_TYPE)!;

/** One child row in the shape a run needs. */
const childRunOf = (row: SessionRecord): ChildRun => ({
  sessionId: row.id,
  name: row.subagentName,
  definition: definitionOf(row),
  delegateBotId: row.delegateBotId,
});

/** What every decision about one child needs. */
type ChildRun = {
  sessionId: string;
  name: string | null;
  definition: SubagentDefinition;
  /** The custom Bot it runs as; null for a built-in Subagent. */
  delegateBotId: string | null;
};

/**
 * The parent facts one child run reads.
 *
 * A child outlives the parent run that started it, so a run that a person
 * resumes has no live parent `Agent`. These are the facts that case still
 * needs, and the live parent supplies the same ones.
 */
type ChildRunOwner = {
  readonly parentSessionId: string;
  /** The model an inbox hold names, and a Delegated Bot's fallback model. */
  readonly model: ModelRef;
  readonly modelEffort?: ModelEffort;
  readonly botId?: string;
  readonly projectId?: string;
  readonly approvalPolicy: ApprovalPolicy;
};

/**
 * The parent facts one child run reads.
 *
 * The live parent `Agent` and a resumed `SubagentHost` both carry a context and
 * an Approval Policy, so one builder answers for the two.
 */
const ownerOf = (input: {
  parentSessionId: string;
  context: {
    readonly model: ModelRef;
    readonly modelEffort?: ModelEffort;
    readonly botId?: string;
    readonly projectId?: string;
  };
  approvalPolicy: ApprovalPolicy;
}): ChildRunOwner => ({
  parentSessionId: input.parentSessionId,
  model: input.context.model,
  ...(input.context.modelEffort === undefined
    ? {}
    : { modelEffort: input.context.modelEffort }),
  ...(input.context.botId === undefined ? {} : { botId: input.context.botId }),
  ...(input.context.projectId === undefined
    ? {}
    : { projectId: input.context.projectId }),
  approvalPolicy: input.approvalPolicy,
});

const ownerOfAgent = (agent: Agent): ChildRunOwner =>
  ownerOf({
    approvalPolicy: agent.approvalPolicy,
    context: agent.context,
    parentSessionId: agent.sessionId,
  });

const ownerOfHost = (
  parentSessionId: string,
  host: SubagentHost
): ChildRunOwner =>
  ownerOf({
    approvalPolicy: host.approvalPolicy,
    context: host.context,
    parentSessionId,
  });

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
  readonly #resolveContinuationHost:
    | SubagentSupervisorOptions["resolveContinuationHost"]
    | undefined;
  readonly #resolveSubagentHost:
    | ((request: SubagentHostRequest) => Promise<SubagentHostResolution>)
    | undefined;
  readonly #createDelegatedAgent: DelegatedAgentBuilder | undefined;
  readonly #resolveDelegatedBotLabel:
    | ((botId: string) => Promise<{
        name: string;
        avatarPath: string | null;
      } | null>)
    | undefined;
  readonly #jobs: JobRegistry | undefined;
  readonly #steering: ((sessionId: string) => SteeringSignal) | undefined;
  readonly #artifacts: ArtifactStorePort | undefined;

  /** When each live child run started, so `list-agents` can report its age. */
  readonly #started = new Map<string, number>();

  /**
   * Child runs in flight, with the hold each one keeps on its host assembly.
   *
   * The hold lives from the start of a run to its settlement, so the parent
   * assembly stays alive for a child that outlives the parent run.
   */
  readonly #active = new Map<
    string,
    {
      parentSessionId: string;
      release: () => Promise<void>;
      /** Stops the run, including a run whose stream is still starting. */
      abort: () => void;
      /** Resolves when the run, or the start that failed, is over. */
      settled: Promise<void>;
      resolveSettled: () => void;
    }
  >();

  /**
   * Whether the supervisor is draining for a shutdown.
   *
   * A child that settles while it drains must not open its next turn: nothing
   * would wait for that run, and it would write after the caller closes its
   * store.
   */
  #stopping = false;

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
    this.#resolveContinuationHost = options.resolveContinuationHost;
    this.#warn =
      options.warn ??
      ((message, error) => {
        logger.warn(message, error);
      });
    this.#resolveSubagentHost = options.resolveSubagentHost;
    this.#createDelegatedAgent = options.createDelegatedAgent;
    this.#resolveDelegatedBotLabel = options.resolveDelegatedBotLabel;
    this.#jobs = options.jobs;
    this.#steering = options.steering;
    this.#artifacts = options.artifacts;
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
          const definition =
            request.definition ?? getSubagentDefinition(DEFAULT_SUBAGENT_TYPE)!;
          const delegateBotId = request.botId ?? null;
          if (delegateBotId !== null) {
            this.#assertDelegatable(agent, delegateBotId);
          }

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
              delegateBotId,
              projectId: agent.context.projectId,
              approvalPolicy: agent.approvalPolicy,
              subagentType:
                delegateBotId === null
                  ? definition.name
                  : DELEGATED_BOT_SUBAGENT_TYPE,
            }
          );
          const delegateBot =
            delegateBotId === null
              ? undefined
              : await this.#delegateBotOf(delegateBotId);

          if (replaysRunningChild) {
            const row = await this.#store.getSessionById(sessionId);
            if (row !== null) {
              await this.#hold(ownerOfAgent(agent), {
                child: row,
                definition,
                text: request.prompt,
                dedupeKey: `create:${request.toolCallId}`,
              });
            }

            return {
              name,
              sessionId,
              ...(delegateBot === undefined ? {} : { delegateBot }),
            };
          }

          await this.#runChild({
            child: { sessionId, name, definition, delegateBotId },
            owner: ownerOfAgent(agent),
            parentAgent: agent,
            turns,
          });

          return {
            name,
            sessionId,
            ...(delegateBot === undefined ? {} : { delegateBot }),
          };
        }),

      list: async (): Promise<SubagentListResult> => {
        const rows = await this.#childrenOf(parentSessionId);
        const named = rows.filter((child) => child.subagentName !== null);

        const subagents = await Promise.all(
          named.map(async (child): Promise<SubagentSummary> => {
            const { status, runningSince } = this.#activityStatus(child);
            const delegateBot =
              child.delegateBotId === null
                ? undefined
                : await this.#delegateBotOf(child.delegateBotId);

            return {
              name: child.subagentName!,
              sessionId: child.id,
              kind: "subagent",
              subagentType: subagentTypeOf(child.metadata),
              status,
              ...(runningSince !== undefined
                ? { runningMs: Math.max(0, this.#now() - runningSince) }
                : {}),
              ...(delegateBot === undefined ? {} : { delegateBot }),
            };
          })
        );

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
        // A finished transcript keeps its rows when its Bot is deleted or
        // revoked; the next sentence to it is what the policy refuses.
        if (child.delegateBotId !== null) {
          this.#assertDelegatable(agent, child.delegateBotId);
        }

        return await this.#withLock(parentSessionId, async () => {
          const live = this.#liveRun(child.id) !== undefined;
          // A parked child waits on a decision, so a message cannot start a run:
          // it queues, and the run that the answer starts reads it afterwards.
          const parked = !live && isParked(child.status);

          if (!live && !parked) {
            await this.#assertCapacity(parentSessionId);
          }

          await this.#hold(ownerOfAgent(agent), {
            child,
            definition,
            text,
            dedupeKey,
          });

          if (live || parked) {
            return "queued";
          }

          await this.#runChild({
            child: {
              sessionId: child.id,
              name: child.subagentName,
              definition,
              delegateBotId: child.delegateBotId,
            },
            owner: ownerOfAgent(agent),
            parentAgent: agent,
          });

          return "started";
        });
      },

      stop: async ({ name }: { name: string }): Promise<SubagentStopped> => {
        const child = await this.#resolveByName(parentSessionId, name);

        return await this.#withLock(parentSessionId, async () => {
          const dropped = await this.#store.deleteInboxItems(child.id);
          const run = this.#liveRun(child.id);
          let stopped = false;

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
                subagentType: subagentTypeOf(latest.metadata),
                status: "canceled",
                report: "",
                dropped,
                runKey: latest.activeStreamId,
                ...(await this.#settlementOf(latest.delegateBotId)),
              })
            );
          } else if (isParked(latest.status)) {
            // The parent model asked for this stop, so it hears the answer: a
            // parked child that is taken down is over, not still waiting. It
            // reports `stopped`, because the request changed its state.
            await this.#cancelParkedChild(latest.id);
            stopped = true;

            void this.#notices?.write(
              subagentNoticeRequest({
                parentSessionId,
                sessionId: latest.id,
                name: latest.subagentName ?? latest.id,
                subagentType: subagentTypeOf(latest.metadata),
                status: "canceled",
                report: "",
                dropped,
                ...(await this.#settlementOf(latest.delegateBotId)),
              })
            );
          }

          return { stopped, dropped };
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
    const items = await Promise.all(
      rows
        .filter((child) => child.deletedAt === null)
        .map((child) => this.#toActivityItem(child))
    );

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
   * Answer the held Tool calls of one parked child, and continue it when its
   * Step has no open question left.
   *
   * A person may answer one call of a multi-call Step: the child stays parked
   * until every call of that Step is answered. The answer reaches the child's
   * Transcript before any run starts, so a crash between the two is recoverable
   * at the next boot.
   */
  async respondApproval(
    parentSessionId: string,
    subagentSessionId: string,
    answers: readonly SubagentApprovalAnswer[]
  ): Promise<SubagentApprovalOutcome> {
    return await this.#withLock(parentSessionId, async () => {
      const child = await this.#ownedChild(parentSessionId, subagentSessionId);

      if (this.#liveRun(child.id) !== undefined) {
        throw new AgentRunnerError("SESSION_BUSY", {
          reason: "running",
          sessionId: child.id,
        });
      }

      const turns = await this.#baseTurns(child.id);
      const pending = new Map(
        findPendingApprovals(turns).map((item) => [item.approvalId, item])
      );
      const answeredAt = Date.now();
      const events: TextStreamToolApprovalResponseEvent[] = [];

      for (const answer of answers) {
        const target = pending.get(answer.approvalId);
        if (target === undefined) {
          continue;
        }

        events.push({
          approvalId: answer.approvalId,
          approved: answer.approved,
          createdAt: answeredAt,
          id: target.toolCallId,
          stepId: target.stepId,
          turnId: target.turnId,
          type: "tool.approval-response",
          ...(answer.reason === undefined ? {} : { reason: answer.reason }),
          ...(answer.allowRuleScope === undefined
            ? {}
            : { allowRuleScope: answer.allowRuleScope }),
          ...(answer.data === undefined ? {} : { data: answer.data }),
        });
      }

      if (events.length === 0) {
        // The child exists; the call the caller named does not wait on it.
        throw new SubagentApprovalNotFoundError(
          answers[0]?.approvalId ?? "",
          child.id
        );
      }

      // The answers land on the turns in memory first, so the decision whether
      // this request completes the Step reads the rows the write will hold.
      const changed = addToolApprovalResponse(turns, events);
      const open = findToolApprovalRequests(turns);
      const resumed =
        open.length === 0 ? await this.#resumeRun(child) : undefined;

      const stepIds = new Set(events.map((event) => event.stepId));
      try {
        for (const turn of changed) {
          await this.#store.updateTurn(child.id, turn.id, turn, { stepIds });
        }

        const [first] = events;
        await this.#store.appendAction({
          action: {
            kind: "approve",
            decisions: events.map((event) => ({
              callId: event.id,
              decision: event.approved
                ? ("approved" as const)
                : ("denied" as const),
            })),
          },
          at: answeredAt,
          sessionId: child.id,
          ...(first === undefined
            ? {}
            : { turnId: first.turnId, stepId: first.stepId }),
        });
      } catch (error) {
        await resumed?.continuation?.release();
        throw error;
      }

      if (open.length > 0) {
        await this.#broadcastIfPresent(parentSessionId, child.id);
        return { status: "held", awaitingToolApprovals: open.length };
      }

      // No capacity check: a person's answer must never fail on a limit. The run
      // claims no queued item, so the answered Step runs first; once it settles
      // as `done`, settlement drains whatever waited in the Inbox.
      await this.#runChild({
        child: childRunOf(child),
        claimInbox: false,
        continuation: resumed?.continuation,
        owner: resumed!.owner,
        trigger: "approval",
      });

      return { status: "resumed" };
    });
  }

  /**
   * Continue one parked child whose answer a prior process left unrun.
   *
   * Boot is the only remaining surface after a restart: the row holds the
   * answers and no run will take them up. A child that is still unanswered stays
   * parked.
   */
  async resumeAnsweredChild(subagentSessionId: string): Promise<void> {
    const row = await this.#store.getSessionById(subagentSessionId);
    if (
      row === null ||
      row.kind !== "subagent" ||
      row.parentSessionId === null ||
      row.deletedAt !== null
    ) {
      return;
    }

    const { parentSessionId } = row;

    await this.#withLock(parentSessionId, async () => {
      if (this.#liveRun(subagentSessionId) !== undefined) {
        return;
      }

      const turns = await this.#baseTurns(subagentSessionId);
      if (!heldApprovalTurn(turns)) {
        return;
      }

      const resumed = await this.#resumeRun(row);
      await this.#runChild({
        child: childRunOf(row),
        claimInbox: false,
        continuation: resumed.continuation,
        owner: resumed.owner,
        // The check above already read the child: hand the same rows to the run,
        // so a boot that finds a waited-on answer reads each child once.
        turns,
        trigger: "approval",
      });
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
    subagentSessionId: string
  ): Promise<{ stopped: boolean }> {
    const child = await this.#store.getSessionById(subagentSessionId);
    if (
      child === null ||
      child.kind !== "subagent" ||
      child.parentSessionId !== parentSessionId ||
      child.deletedAt !== null
    ) {
      throw new SubagentNotFoundError(subagentSessionId, parentSessionId);
    }

    let live: RunHandle | undefined;
    let hadStaleStream = false;
    let canceledParked = false;

    try {
      await this.#withLock(parentSessionId, async () => {
        await this.#store.deleteInboxItems(child.id);
        this.#silenced.add(child.id);
        live = this.#liveRun(child.id);
        if (live !== undefined) {
          live.agent.abort();
        } else if (isParked(child.status)) {
          // A parked child holds no stream the stop can abort, and its held turn
          // must not stay waiting for a decision nobody will give.
          await this.#cancelParkedChild(child.id);
          canceledParked = true;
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
          await this.#broadcastIfPresent(parentSessionId, child.id);
        } else if (canceledParked) {
          await this.#broadcastIfPresent(parentSessionId, child.id);
        }
      });
    }

    return { stopped: live !== undefined || hadStaleStream || canceledParked };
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
    const parkedIds: string[] = [];
    const liveRuns: RunHandle[] = [];

    try {
      await this.#withLock(parentSessionId, async () => {
        // A host session also owns Side Sessions, and those are not children of
        // this supervisor: a stop of the host must leave a running Side Session
        // and its queued items alone (ADR 0059).
        const children = await this.#childrenOf(parentSessionId);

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
          } else if (isParked(child.status)) {
            // A parked child has no run to abort, so its held turn is closed here.
            await this.#cancelParkedChild(child.id);
            parkedIds.push(child.id);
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

          for (const childId of parkedIds) {
            await this.#broadcastIfPresent(parentSessionId, childId);
          }

          const children = await this.#childrenOf(parentSessionId);
          for (const child of children) {
            if (child.activeStreamId && this.#liveRun(child.id) === undefined) {
              await this.#clearStaleStream(child.id, child.activeStreamId);
              await this.#broadcastIfPresent(parentSessionId, child.id);
            }
          }
        });
      }
    }
  }

  /**
   * Stop every live child run of every parent, and wait for each to settle.
   *
   * The runner calls this during shutdown: a child outlives its parent run, so
   * draining the main loops alone would leave it writing rows after the process
   * closes its store.
   */
  async stopAll(): Promise<void> {
    this.#stopping = true;

    // A child can appear while this drains: one settles and would open its next
    // turn. `#stopping` refuses that turn, so the loop ends.
    while (this.#active.size > 0) {
      const entries = [...this.#active.values()];
      for (const entry of entries) {
        entry.abort();
      }
      await Promise.all(entries.map((entry) => entry.settled));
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

      // A row that recovery settled as `wait_review` is parked on a decision, not
      // crashed: the person still has not answered, or the answer waits for the
      // boot resume. A crash notice would tell the parent it finished.
      if (isParked(row.status)) {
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
          ...(await this.#settlementOf(row.delegateBotId)),
        }),
        payload: parent.lastPayload,
      });
    }
  }

  async #childrenOf(parentSessionId: string): Promise<SessionRecord[]> {
    const rows = await this.#store.listChildSessions(parentSessionId);
    return rows.filter((child) => child.kind === "subagent");
  }

  /**
   * One live child of the named parent session.
   *
   * A session may answer only its own children: a child of another session is
   * reported as missing, so a caller cannot learn which ids exist elsewhere.
   */
  async #ownedChild(
    parentSessionId: string,
    subagentSessionId: string
  ): Promise<SessionRecord> {
    const child = await this.#store.getSessionById(subagentSessionId);
    if (
      child === null ||
      child.kind !== "subagent" ||
      child.parentSessionId !== parentSessionId ||
      child.deletedAt !== null
    ) {
      throw new SubagentNotFoundError(subagentSessionId, parentSessionId);
    }

    return child;
  }

  /**
   * The parent facts and the host one resumed child run needs.
   *
   * A built-in Subagent runs on the parent session's latest configuration, so
   * the runner assembles that host. A Delegated Bot keeps its own: the target
   * Bot's tools and MCP servers, under the parent's policy floor.
   */
  async #resumeRun(child: SessionRecord): Promise<{
    owner: ChildRunOwner;
    continuation?: ContinuationHost;
  }> {
    const { parentSessionId } = child;
    if (parentSessionId === null) {
      throw new SubagentHostUnavailableError(child.id);
    }

    if (child.delegateBotId !== null) {
      // The Bot is read before anything is written: a Bot that a person deleted
      // must leave the question answerable, not persist an answer that no run
      // can take up.
      await this.#assertBotAvailable(child.delegateBotId);

      const owner = await this.#resumedOwner(parentSessionId);
      if (owner === undefined) {
        throw new SubagentHostUnavailableError(parentSessionId);
      }

      return { owner };
    }

    const continuation = await this.#continuationFor(
      undefined,
      parentSessionId,
      child.id
    );
    if (continuation === undefined) {
      throw new SubagentHostUnavailableError(parentSessionId);
    }

    return {
      continuation,
      owner: ownerOfHost(parentSessionId, continuation.host),
    };
  }

  /**
   * The parent facts a Delegated Bot run reads after its parent run is over.
   *
   * The payload the parent session last ran with is the only model record a
   * restarted process holds, so the same rule the boot recovery uses applies.
   */
  async #resumedOwner(
    parentSessionId: string
  ): Promise<ChildRunOwner | undefined> {
    const parent = await this.#store.getSessionById(parentSessionId);
    const payload = parent?.lastPayload;
    if (parent === null || payload === undefined || payload === null) {
      return undefined;
    }

    const projectId = payload.projectId ?? parent.projectId ?? undefined;

    return {
      approvalPolicy: parent.approvalPolicy,
      botId: parent.botId,
      model: payload.model,
      parentSessionId,
      ...(payload.modelEffort === undefined
        ? {}
        : { modelEffort: payload.modelEffort as ModelEffort }),
      ...(projectId === undefined ? {} : { projectId }),
    };
  }

  /**
   * Close a parked child that a person stopped.
   *
   * A parked child holds no stream marker, and the store settles a row only
   * through the pair that names a live run. One marker written and cleared in
   * the same locked step leaves the row `canceled` with no half state outside
   * the lock.
   */
  async #cancelParkedChild(childSessionId: string): Promise<void> {
    const turns = await this.#baseTurns(childSessionId);
    const head = turns.at(-1);

    if (head?.type === "assistant" && head.status !== "aborted") {
      await this.#store.updateTurn(childSessionId, head.id, {
        ...head,
        status: "aborted",
        completedAt: Date.now(),
      } as AgentTurn<AgentToolSet>);
    }

    const marker = generateSessionId();
    await this.#store.setActiveStream(childSessionId, marker, {
      recordActivity: false,
    });
    await this.#store.clearActiveStream(childSessionId, marker, "canceled", {
      recordActivity: true,
    });
  }

  /**
   * The calls a parked child waits on, read from its head Turn.
   *
   * The activity snapshot asks this for every read of a session, so the read
   * covers the newest Turns only: a child that has run for days costs the same
   * as one that just started.
   */
  async #pendingApprovalsOf(childSessionId: string) {
    try {
      return findPendingApprovals(await this.#headTurns(childSessionId));
    } catch (error) {
      this.#warn(
        "[subagent] failed to read the approvals a child waits on",
        error
      );
      return [];
    }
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

  /**
   * A child's Turns: the whole branch for a run, or the newest few.
   *
   * `tailTurns` is what a snapshot asks for. The store reads the newest rows of
   * each segment and their step chains only, so the read is the same size after
   * a thousand Turns as after five.
   */
  async #baseTurns(childSessionId: string, options?: TurnBranchRead) {
    const row = await this.#store.getSessionById(childSessionId);

    return AgentSession.toAgentTurns(
      await this.#store.getBranchTurns(childSessionId, {
        activeStreamId: row?.activeStreamId ?? undefined,
        ...options,
      })
    );
  }

  /**
   * The newest Turns of a child, enough to hold the one that waits on a person.
   *
   * The open calls live in the head assistant Turn. A stop and an answer rewrite
   * that Turn in place, so the window only has to survive a Turn written after
   * it; four covers that and keeps the snapshot the same size for a child that
   * has run for days.
   */
  async #headTurns(childSessionId: string) {
    return await this.#baseTurns(childSessionId, {
      tailTurns: HEAD_TURN_WINDOW,
    });
  }

  #hold(
    owner: ChildRunOwner,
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
        model: input.definition.model ?? owner.model,
      },
    });
  }

  /**
   * Settle one child run, and open the next turn when the child asked for one.
   *
   * A run that ends in `wait_review` is parked, not finished: it keeps its turn
   * and its queued items, writes no Completion Notice, and waits for a person.
   * The lease on the parent assembly goes back in `finally`, so a parked child
   * holds no model connection and no runtime memory.
   */
  async #settleRun(input: {
    owner: ChildRunOwner;
    child: ChildRun;
    childAgent: Agent;
    runId: string;
    status: SessionEndStatus;
    timer: ReturnType<typeof setTimeout> | undefined;
    /** The live parent agent, when this run has one; a resumed run does not. */
    parentAgent?: Agent;
  }): Promise<void> {
    const { owner, child, childAgent, runId, status, timer } = input;
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    this.#started.delete(child.sessionId);

    const { parentSessionId } = owner;
    const { report } = readSubagentResult(childAgent.session.turns);
    const settled = settledStatus(status, report) as SessionEndStatus;
    const held = this.#active.get(child.sessionId);
    const parked = isParked(status);

    try {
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
              runId,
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
          await this.#store.clearActiveStream(child.sessionId, runId, status, {
            recordActivity: true,
          });
        } catch (error) {
          this.#warn("[subagent] failed to settle the child row", error);
        }

        // A stopped or failed run drops unread items and reports how many went;
        // `wait_review` is parked rather than finished, and `done` opens the next
        // turn for them below.
        const dropped =
          status === "done" || parked
            ? 0
            : await this.#store.deleteInboxItems(child.sessionId);

        // Consume the silence mark regardless of status; a run that still finished
        // cleanly before abort took effect still reports to its parent.
        const silent =
          this.#silenced.delete(child.sessionId) && status !== "done";

        // A parked child has not finished its work: a notice now would wake the
        // parent and say the opposite of what happened.
        if (!silent && !parked) {
          const artifacts = this.#artifacts
            ? await this.#artifacts
                .listSubagentArtifacts(child.sessionId)
                .catch(() => [])
            : [];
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
              ...(artifacts.length > 0 ? { artifacts } : {}),
              ...(await this.#settlementOf(child.delegateBotId)),
            })
          );
        }

        await this.#broadcastIfPresent(parentSessionId, child.sessionId);

        if (status !== "done") {
          return;
        }

        if (this.#stopping) {
          return;
        }

        const stillWaiting = await this.#store.listInboxItems(child.sessionId);
        if (stillWaiting.length === 0) {
          return;
        }

        try {
          const continuation = await this.#continuationFor(
            input.parentAgent,
            parentSessionId,
            child.sessionId
          );
          if (continuation === undefined) {
            return;
          }
          // A shutdown that started while the host was assembled wins: the
          // lease goes back and no run opens.
          if (this.#stopping) {
            await continuation.release();
            return;
          }
          await this.#runChild({
            child,
            continuation,
            owner,
          });
        } catch (error) {
          this.#warn(
            "[subagent] failed to start the run behind a waiting item",
            error
          );
        }
      });
    } finally {
      if (this.#active.get(child.sessionId) === held) {
        this.#active.delete(child.sessionId);
      }
      await held?.release();
      held?.resolveSettled();
    }
  }

  /**
   * The host a queued continuation runs on.
   *
   * With a runner-supplied resolver the child moves to the parent session's
   * latest configuration. Without one, the parent generation is still alive,
   * because the caller has not released this run's lease yet, so the child
   * keeps it.
   */
  async #continuationFor(
    parentAgent: Agent | undefined,
    parentSessionId: string,
    childSessionId: string
  ): Promise<ContinuationHost | undefined> {
    if (this.#resolveContinuationHost !== undefined) {
      return await this.#resolveContinuationHost({
        parentSessionId,
        childSessionId,
      });
    }

    if (parentAgent === undefined) {
      return undefined;
    }

    const lease = retainAgentLease(parentAgent);
    return {
      host: subagentHostOf(parentAgent),
      release: async () => {
        await lease.release();
      },
    };
  }

  /**
   * Start one run of a child session.
   *
   * Each run gets its own id, so `run.start`, `run.end`, the stream marker, and
   * the recovery record stay unambiguous across pause-and-resume cycles.
   */
  async #runChild(input: {
    child: ChildRun;
    /** The parent facts this run reads; see {@link ChildRunOwner}. */
    owner: ChildRunOwner;
    turns?: AgentTurn<AgentToolSet>[];
    /** A host and its hold, already resolved for a continuation. */
    continuation?: ContinuationHost;
    /** The live parent agent; a child it starts keeps a hold on it. */
    parentAgent?: Agent;
    /** What opened this run; a run behind an answer opens as `approval`. */
    trigger?: "subagent" | "approval";
    /**
     * Whether this run reads the queued items of the child.
     *
     * The run behind an answer reads none: its answered Step runs first, and the
     * items that wait are read by the run that settlement opens after it.
     */
    claimInbox?: boolean;
  }): Promise<void> {
    const { child, owner, parentAgent, continuation } = input;
    const { sessionId, name, definition, delegateBotId } = child;

    const base = input.turns ?? (await this.#baseTurns(sessionId));
    const items =
      input.claimInbox === false
        ? []
        : await this.#store.listInboxItems(sessionId);
    const claims = items.map((item) => ({
      inboxId: item.id,
      turn: item.content,
    }));

    if (base.length === 0 && claims.length === 0) {
      // A continuation host holds a lease; nothing runs, so drop it.
      await input.continuation?.release();
      return;
    }

    const lease =
      continuation === undefined && parentAgent !== undefined
        ? retainAgentLease(parentAgent)
        : undefined;
    const releaseLease =
      continuation?.release ??
      (async () => {
        await lease?.release();
      });

    const isCurrentRun = (streamId: string): boolean => {
      const live = this.#registry.liveRun(sessionId);
      return live === undefined || live.streamId === streamId;
    };

    let childAgent: Agent;
    try {
      if (delegateBotId === null) {
        const host =
          continuation?.host ??
          (parentAgent === undefined ? undefined : subagentHostOf(parentAgent));
        if (host === undefined) {
          throw new SubagentHostUnavailableError(owner.parentSessionId);
        }
        childAgent = buildSubagent(host, {
          definition,
          sessionId,
          turns: base,
          store: this.#store,
          isCurrentRun,
        });
      } else {
        childAgent = await this.#buildDelegatedBot(owner, {
          child,
          turns: base,
          isCurrentRun,
        });
      }
    } catch (error) {
      await releaseLease();
      throw error;
    }

    let resolveSettled!: () => void;
    const settled = new Promise<void>((resolve) => {
      resolveSettled = resolve;
    });
    const active = {
      parentSessionId: owner.parentSessionId,
      release: releaseLease,
      abort: () => {
        childAgent.abort();
      },
      settled,
      resolveSettled,
    };
    this.#active.set(sessionId, active);

    let timedOut = false;
    const timer =
      this.#timeoutMs > 0
        ? setTimeout(() => {
            this.#warn(`[subagent] ${name ?? sessionId} hit its time limit`);
            timedOut = true;
            childAgent.abort();
          }, this.#timeoutMs)
        : undefined;

    const runId = generateSessionId();

    try {
      // Record activeStreamId before starting the stream so a fast completion
      // can find and clear its own marker on finish.
      await this.#store.startRun({
        sessionId,
        runId,
        trigger: input.trigger ?? "subagent",
        at: Date.now(),
      });
      await this.#store.setActiveStream(sessionId, runId, {
        recordActivity: true,
      });

      const stream = await childAgent.stream({
        turns: base,
        ...(claims.length === 0 ? {} : { claims }),
        model: childAgent.context.model,
        streamId: runId,
        signal: { type: "turn" },
        onFinish: async (status) =>
          await this.#settleRun({
            owner,
            child,
            childAgent,
            runId,
            status: timedOut && status === "canceled" ? "timed-out" : status,
            timer,
            ...(parentAgent === undefined ? {} : { parentAgent }),
          }),
      });

      this.#registry.registerRun(runId, childAgent, stream);
      this.#started.set(sessionId, this.#now());
      await this.#broadcastIfPresent(owner.parentSessionId, sessionId);
    } catch (error) {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (this.#active.get(sessionId) === active) {
        this.#active.delete(sessionId);
      }
      await childAgent.dispose();
      await releaseLease();
      active.resolveSettled();

      try {
        await this.#store.endRun({
          sessionId,
          runId,
          outcome: "failed",
          at: Date.now(),
          failure: getErrorMessage(error),
        });
        await this.#store.clearActiveStream(sessionId, runId, "error", {
          recordActivity: true,
        });
        await this.#broadcastIfPresent(owner.parentSessionId, sessionId);
      } catch (clearError) {
        this.#warn("[subagent] failed to clear the active stream", clearError);
      }

      throw error;
    }
  }

  /**
   * Build the runnable Agent of one Delegated Bot child.
   *
   * It assembles through the same composition root as a main session, in the
   * `subagent` role: the target Bot's instructions, model, skills, MCP servers,
   * tool groups, environment, and workspace, under the parent's safety floors.
   */
  async #buildDelegatedBot(
    owner: ChildRunOwner,
    input: {
      child: ChildRun;
      turns: AgentTurn<AgentToolSet>[];
      isCurrentRun: (streamId: string) => boolean;
    }
  ): Promise<Agent> {
    const { child, turns } = input;
    if (
      this.#resolveSubagentHost === undefined ||
      this.#createDelegatedAgent === undefined ||
      child.delegateBotId === null
    ) {
      throw new SubagentUnavailableError(
        child.delegateBotId ?? child.sessionId
      );
    }

    await this.#assertBotAvailable(child.delegateBotId);

    const resolution = await this.#resolveSubagentHost({
      childSessionId: child.sessionId,
      parentSessionId: owner.parentSessionId,
      botId: child.delegateBotId,
      fallbackModel: owner.model,
      ...(owner.modelEffort === undefined
        ? {}
        : { fallbackEffort: owner.modelEffort }),
      ...(owner.botId === undefined ? {} : { parentBotId: owner.botId }),
      ...(owner.projectId === undefined ? {} : { projectId: owner.projectId }),
      parentApprovalPolicy: owner.approvalPolicy,
    });

    return await this.#createDelegatedAgent({
      host: resolution.host,
      model: resolution.model,
      approvalPolicy: resolution.approvalPolicy,
      sessionId: child.sessionId,
      name: `delegated-bot:${child.name ?? child.sessionId}`,
      turns,
      store: this.#store,
      isCurrentRun: input.isCurrentRun,
      ...(this.#jobs === undefined ? {} : { jobs: this.#jobs }),
      ...(this.#steering === undefined
        ? {}
        : { steering: this.#steering(child.sessionId) }),
      ...(this.#notices === undefined ? {} : { notices: this.#notices }),
    });
  }

  /** The Bot a Delegated Bot row ran, in the shape one activity row shows. */
  async #delegateBotOf(
    botId: string
  ): Promise<SubagentDelegateBot | undefined> {
    const label = await this.#resolveDelegatedBotLabel?.(botId);
    if (label === null || label === undefined) {
      return undefined;
    }

    return { id: botId, name: label.name, avatarPath: label.avatarPath };
  }

  /**
   * The Bot field a row or a notice carries, or nothing for a built-in helper.
   *
   * One helper, because a delegated row names its Bot in nine places and each
   * one must fall back to the id when the Bot is gone.
   */
  async #settlementOf(
    delegateBotId: string | null
  ): Promise<{ delegateBot?: { id: string; name: string } }> {
    if (delegateBotId === null) {
      return {};
    }

    const bot = await this.#delegateBotOf(delegateBotId);
    return {
      delegateBot: { id: delegateBotId, name: bot?.name ?? delegateBotId },
    };
  }

  /**
   * Refuse a Delegated Bot child whose Bot a person deleted.
   *
   * The label is the fact that the Bot row still exists: the host resolver would
   * fail with a host-level error instead. Without a label reader this runner
   * cannot tell, so it leaves the decision to the host.
   */
  async #assertBotAvailable(botId: string): Promise<void> {
    if (this.#resolveDelegatedBotLabel === undefined) {
      return;
    }

    const label = await this.#resolveDelegatedBotLabel(botId);
    if (label === null) {
      throw new SubagentUnavailableError(botId);
    }
  }

  /** Refuse a Bot that this session's policy does not allow. */
  #assertDelegatable(agent: Agent, botId: string): void {
    if (!agent.context.delegatableBots.some((bot) => bot.id === botId)) {
      throw new SubagentUnavailableError(botId);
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

  async #toActivityItem(child: SessionRecord): Promise<BackgroundSubagentItem> {
    const { status, runningSince } = this.#activityStatus(child);
    const delegateBot =
      child.delegateBotId === null
        ? undefined
        : await this.#delegateBotOf(child.delegateBotId);
    // Only a parked child holds questions, so no other row reads a transcript
    // here: the list stays one read per child.
    const pendingApprovals = isParked(status)
      ? await this.#pendingApprovalsOf(child.id)
      : undefined;

    return {
      sessionId: child.id,
      name: child.subagentName ?? child.id,
      subagentType: subagentTypeOf(child.metadata),
      description: child.title,
      status,
      createdAt: child.createdAt.getTime(),
      updatedAt: child.updatedAt.getTime(),
      ...(runningSince === undefined ? {} : { runningSince }),
      ...(delegateBot === undefined ? {} : { delegateBot }),
      ...(pendingApprovals === undefined || pendingApprovals.length === 0
        ? {}
        : { pendingApprovals }),
    };
  }

  async #broadcastActivity(
    parentSessionId: string,
    child: SessionRecord
  ): Promise<void> {
    this.#registry.broadcastActivity(parentSessionId, {
      kind: "subagent",
      action: "upsert",
      item: await this.#toActivityItem(child),
    });
  }

  async #broadcastIfPresent(
    parentSessionId: string,
    childSessionId: string
  ): Promise<void> {
    const row = await this.#store.getSessionById(childSessionId);
    if (row !== null && row.deletedAt === null) {
      await this.#broadcastActivity(parentSessionId, row);
    }
  }
}

const isActiveSubagentStatus = (status: SessionStatus): boolean =>
  status === "running" || status === "wait_review";
