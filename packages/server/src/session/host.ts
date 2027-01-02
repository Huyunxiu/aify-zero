import {
  acceptsInput,
  AgentRunnerError,
  inputKindOf,
  JobError,
  NothingToCompactError,
  SubagentApprovalNotFoundError,
  SubagentHostUnavailableError,
  SubagentNotFoundError,
  SubagentUnavailableError,
  TEXT_ONLY_INPUT_KINDS,
} from "@workspace/agent";
import type {
  AgentRunner,
  AgentToolSet,
  CreateSessionInput,
  EnqueueInput,
  InboxMode,
  ResumeInput,
  RunnerStartReport,
  RunStart,
  StopOptions,
  SubagentApprovalAnswer,
  SubagentApprovalOutcome,
} from "@workspace/agent";
import {
  DEFAULT_BOT_ID,
  dedupeAllowRules,
  findToolApprovalRequests,
  generateStepId,
  generateTurnId,
  LOCAL_COMPUTER_ID,
  readApprovalRequestDescriptor,
  resolveTargetComputerId,
} from "@workspace/agent-client";
import type {
  ActionPayload,
  AgentTurn,
  AgentUserPart,
  AgentUserTurn,
  AllowRule,
  AllowRuleScope,
  ApprovalPolicy,
  InboxItem,
  JobOutputStreamEvent,
  SessionBackgroundActivities,
  SessionCursor,
  SessionStatus,
  SessionStreamEvent,
  TextStreamToolApprovalResponseEvent,
} from "@workspace/agent-client";
import { ModelEffort } from "@workspace/shared/constants";
import { logger as defaultLogger } from "@workspace/shared/logger";
import { modelSupportsReasoning } from "@workspace/shared/model";
import type { ModelRef } from "@workspace/shared/model";

import { ApiError } from "../errors";
import type { NormalizedBot } from "../routers/bot/bot.service";
import type { ConfiguredModel } from "../routers/settings/settings.schema";

export interface SessionHostRunner {
  start(): Promise<RunnerStartReport>;
  shutdown(): Promise<void>;
  createSession(input: CreateSessionInput): Promise<void>;
  enqueue(input: EnqueueInput): Promise<InboxItem>;
  resume(input: ResumeInput): Promise<RunStart>;
  continueInterrupted(input: {
    sessionId: string;
    model?: ModelRef;
    effort?: ModelEffort;
  }): ReturnType<AgentRunner["continueInterrupted"]>;
  wakeAfterPause(sessionId: string): void;
  stop(sessionId: string, options?: StopOptions): Promise<{ aborted: boolean }>;
  fork(sessionId: string, turnId?: string): Promise<{ sessionId: string }>;
  createSideSession(hostSessionId: string): Promise<{ sessionId: string }>;
  promoteSideSession(sessionId: string): Promise<{ sessionId: string }>;
  compact(
    sessionId: string,
    input: { model: ModelRef; effort?: ModelEffort }
  ): Promise<{ activeStreamId: string }>;
  delete(
    sessionId: string
  ): Promise<{ removed: boolean; sessionIds: string[] }>;
  subscribe(
    sessionId: string,
    cursor?: SessionCursor
  ): ReadableStream<SessionStreamEvent<AgentToolSet>>;
  listBackgroundActivities(
    sessionId: string
  ): Promise<SessionBackgroundActivities>;
  stopSubagent(
    sessionId: string,
    subagentSessionId: string
  ): Promise<{ stopped: boolean }>;
  respondSubagentApproval(
    sessionId: string,
    subagentSessionId: string,
    approvals: readonly SubagentApprovalAnswer[]
  ): Promise<SubagentApprovalOutcome>;
  killJob(
    sessionId: string,
    jobId: string
  ): { outcome: "requested" | "already-finished" };
  streamJobOutput(
    sessionId: string,
    jobId: string,
    fromByte?: number
  ): ReadableStream<JobOutputStreamEvent>;
  cancelTimer(
    sessionId: string,
    timerId: string
  ): Promise<{ canceled: boolean }>;
  isSessionBusy(sessionId: string): boolean;
}

export interface SessionHostStore {
  getSessionById(sessionId: string): Promise<{
    botId: string;
    projectId: string | null;
    computerId?: string;
    approvalPolicy: ApprovalPolicy;
    activeStreamId: string | null;
    allowRules: AllowRule[];
    status: SessionStatus;
  } | null>;
  findSessionRow(sessionId: string): Promise<{ deletedAt: Date | null } | null>;
  listSideSessions(hostSessionId: string): Promise<
    {
      id: string;
      status: SessionStatus;
      activeStreamId: string | null;
    }[]
  >;
  updateSessionById(sessionId: string, title: string): Promise<number>;
  setSessionApprovalPolicy(
    sessionId: string,
    policy: ApprovalPolicy
  ): Promise<number>;
  setSessionAllowRules(
    sessionId: string,
    rules: readonly AllowRule[]
  ): Promise<number>;
  addSessionAllowRule(sessionId: string, rule: AllowRule): Promise<number>;
  getBranchTurns(
    sessionId: string,
    options?: { activeStreamId?: string }
  ): Promise<{ content: AgentTurn }[]>;
  markSessionRead(sessionId: string): Promise<number>;
  /** Record what a person did, so the session keeps the moment of the change. */
  appendAction(input: {
    sessionId: string;
    action: ActionPayload;
    at: number;
    turnId?: string;
    stepId?: string;
    runId?: string;
  }): Promise<number>;
}

export interface SessionSandboxPort {
  release(sessionId: string): Promise<void>;
  clear(): Promise<void>;
}

export interface SessionHostDependencies {
  runner: Pick<AgentRunner, keyof SessionHostRunner>;
  store: SessionHostStore;
  sandboxes: SessionSandboxPort;
  findConfiguredModel: (ref: ModelRef) => Promise<ConfiguredModel | undefined>;
  resolveBotForRun: (
    botId?: string
  ) => Promise<Pick<NormalizedBot, "id" | "defaultApprovalPolicy" | "sandbox">>;
  findProjectById: (
    id: string
  ) => Promise<{ id: string; computerId?: string } | null>;
  resolveComputerForRun?: (computerId?: string) => Promise<{ id: string }>;
  addProjectAllowRule?: (
    projectId: string,
    rule: AllowRule
  ) => Promise<unknown>;
  addBotAllowRule?: (botId: string, rule: AllowRule) => Promise<unknown>;
  /** Cleanup hook invoked for each removed session ID after soft delete commits. */
  onSessionDeleted?: (sessionId: string) => void;
  logger?: { warn(message: string, error?: unknown): void };
}

export interface CreateAndSendSessionInput {
  sessionId: string;
  turns: AgentTurn<AgentToolSet>[];
  approvals?: TextStreamToolApprovalResponseEvent[];
  model: ModelRef;
  modelEffort?: string;
  botId?: string;
  /** Attached Project id; omitted or `null` starts a project-less session. */
  projectId?: string | null;
  /** Explicit target Computer id for a project-less session; ignored when a Project is attached. */
  computerId?: string;
  inboxId?: string;
  /** Applied only when creating a new row; existing rows keep their own policy. */
  approvalPolicy?: ApprovalPolicy;
}

export interface EnqueueSessionInboxInput {
  sessionId: string;
  dedupeKey: string;
  mode: InboxMode;
  turn: AgentUserTurn;
  model: ModelRef;
  modelEffort?: string;
}

/** The file an initial Side Session prompt carries; the same shape a Composer sends. */
export interface SideSessionPromptFile {
  filename?: string;
  mediaType: string;
  url: string;
}

/** The first message of a Side Session, in the shape `/btw` submits. */
export interface CreateSideSessionInput {
  hostSessionId: string;
  prompt?: {
    text: string;
    files?: readonly SideSessionPromptFile[];
    model: ModelRef;
    modelEffort?: string;
  };
}

export interface SessionHost {
  start(): Promise<RunnerStartReport>;
  shutdown(): Promise<void>;
  createSession(input: CreateAndSendSessionInput): Promise<{ accepted: true }>;
  enqueueInboxItem(
    input: EnqueueSessionInboxInput
  ): Promise<{ item: InboxItem }>;
  resumeSession(sessionId: string): { accepted: true };
  continueSession(input: {
    sessionId: string;
    model?: ModelRef;
    modelEffort?: string;
  }): Promise<{ accepted: true }>;
  stopSession(
    sessionId: string,
    options?: { keepSubagents?: boolean }
  ): Promise<{ aborted: boolean }>;
  forkSession(
    sessionId: string,
    turnId?: string
  ): Promise<{ sessionId: string }>;
  /**
   * Create a Side Session under one host session, and queue its first prompt
   * when the request carries one.
   *
   * The row and the first item are one request: a prompt that the queue refuses
   * removes the new row again, so a failed `/btw` leaves nothing behind.
   */
  createSideSession(
    input: CreateSideSessionInput
  ): Promise<{ sessionId: string }>;
  /**
   * Detach a Side Session from its host and make it a top-level session.
   *
   * The row moves in place; no turn is copied. A session that is already top
   * level is the state the caller asked for.
   */
  promoteSideSession(sessionId: string): Promise<{ sessionId: string }>;
  compactSession(
    sessionId: string,
    model: ModelRef
  ): Promise<{ activeStreamId: string }>;
  deleteSession(sessionId: string): Promise<{
    sessionId: string;
    removed: boolean;
    sessionIds: string[];
  }>;
  /**
   * Delete several session roots through the same Delete Session lifecycle.
   *
   * Every root and its unpromoted Side Sessions are checked before the first
   * write, so a busy session refuses the whole call. Each removed root then
   * gets the subtree, task, Sandbox, and memory cleanup that deleteSession
   * gives a single session.
   */
  deleteSessions(sessionIds: readonly string[]): Promise<{
    removed: boolean;
    sessionIds: string[];
  }>;
  subscribeEvents(
    sessionId: string,
    since?: SessionCursor
  ): Promise<ReadableStream<SessionStreamEvent<AgentToolSet>>>;
  listBackgroundActivities(
    sessionId: string
  ): Promise<SessionBackgroundActivities>;
  stopSubagent(
    sessionId: string,
    subagentSessionId: string
  ): Promise<{ stopped: boolean }>;
  /**
   * Answer the held Tool calls of one parked Subagent.
   *
   * The Subagent continues once every call of its held Step is answered, so the
   * caller needs no model and no turns of its own.
   */
  respondSubagentApproval(
    sessionId: string,
    subagentSessionId: string,
    approvals: readonly SubagentApprovalAnswer[]
  ): Promise<SubagentApprovalOutcome>;
  killJob(
    sessionId: string,
    jobId: string
  ): Promise<{ outcome: "requested" | "already-finished" }>;
  streamJobOutput(
    sessionId: string,
    jobId: string,
    fromByte?: number
  ): Promise<ReadableStream<JobOutputStreamEvent>>;
  cancelTimer(
    sessionId: string,
    timerId: string
  ): Promise<{ canceled: boolean }>;
  renameSession(
    sessionId: string,
    title: string
  ): Promise<{ sessionId: string; title: string; updated: number }>;
  setApprovalPolicy(
    sessionId: string,
    approvalPolicy: ApprovalPolicy
  ): Promise<{ sessionId: string; approvalPolicy: ApprovalPolicy }>;
  setAllowRules(
    sessionId: string,
    allowRules: readonly AllowRule[]
  ): Promise<{ sessionId: string; allowRules: AllowRule[] }>;
  markSessionRead(
    sessionId: string
  ): Promise<{ sessionId: string; updated: number }>;
  isSessionBusy(sessionId: string): boolean;
}

/**
 * Reasoning effort accepted by a model.
 *
 * Only a model that declares reasoning takes an effort. A model without the
 * declaration drops the value instead of failing the turn: the client may carry
 * a prior selection.
 */
export function acceptedEffort(
  configured: ConfiguredModel,
  effort: ModelEffort | undefined
): ModelEffort | undefined {
  return modelSupportsReasoning(configured.model) ? effort : undefined;
}

/** Accept a client effort string only when it names a known effort tier. */
function requestedEffort(value: string | undefined): ModelEffort | undefined {
  return Object.values(ModelEffort).includes(value as ModelEffort)
    ? (value as ModelEffort)
    : undefined;
}

/** First Input Kind in a user turn that the selected model refuses to accept. */
function unsupportedInput(
  configured: ConfiguredModel,
  turn: AgentUserTurn
): string | undefined {
  const accepted = configured.model.modalities?.input ?? TEXT_ONLY_INPUT_KINDS;
  for (const step of turn.content) {
    for (const part of step.content) {
      if (part.type !== "file") {
        continue;
      }
      if (!acceptsInput(accepted, part.mediaType)) {
        return inputKindOf(part.mediaType);
      }
    }
  }
  return undefined;
}

/** Translate runner domain errors into transport ApiErrors; rethrow others untouched. */
function toApiError(error: unknown): never {
  if (error instanceof AgentRunnerError) {
    switch (error.code) {
      case "SESSION_NOT_FOUND": {
        throw new ApiError("SESSION_NOT_FOUND", {
          data: { sessionId: error.data?.sessionId ?? "" },
        });
      }
      case "SESSION_BUSY": {
        throw new ApiError("SESSION_BUSY", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            reason: error.data?.reason as
              | "running"
              | "wait_review"
              | "compacting"
              | undefined,
          },
        });
      }
      case "SESSION_NOT_RUNNABLE": {
        const kind = error.data?.kind;
        throw new ApiError("SESSION_NOT_RUNNABLE", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            kind:
              kind === "subagent" || kind === "side" ? kind : ("main" as const),
          },
        });
      }
      case "SESSION_NOT_SIDE": {
        const kind = error.data?.kind;
        throw new ApiError("SESSION_NOT_SIDE", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            kind:
              kind === "subagent" || kind === "side" ? kind : ("main" as const),
          },
        });
      }
      case "TURN_NOT_FOUND": {
        throw new ApiError("TURN_NOT_FOUND", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            ...(error.data?.turnId ? { turnId: error.data.turnId } : {}),
          },
        });
      }
      case "FORK_WOULD_CUT_PENDING_WORK": {
        throw new ApiError("FORK_WOULD_CUT_PENDING_WORK", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            turnId: error.data?.turnId ?? "",
          },
        });
      }
      case "TURN_NOT_FORKABLE": {
        throw new ApiError("TURN_NOT_FORKABLE", {
          data: {
            sessionId: error.data?.sessionId ?? "",
            turnId: error.data?.turnId ?? "",
          },
        });
      }
      case "NOTHING_TO_FORK": {
        throw new ApiError("NOTHING_TO_FORK");
      }
      default: {
        throw error;
      }
    }
  }

  if (error instanceof NothingToCompactError) {
    throw new ApiError("NOTHING_TO_COMPACT");
  }

  // The Bot a Delegated Bot ran is gone, so the child cannot continue. The row
  // and its history stay; only the next run is refused.
  if (error instanceof SubagentUnavailableError) {
    throw new ApiError("NOT_FOUND");
  }

  if (
    error instanceof SubagentNotFoundError ||
    error instanceof SubagentApprovalNotFoundError ||
    error instanceof SubagentHostUnavailableError ||
    (error instanceof JobError &&
      (error.code === "JOB_NOT_FOUND" || error.code === "JOB_FOREIGN_SESSION"))
  ) {
    throw new ApiError("NOT_FOUND");
  }

  throw error;
}

/**
 * Wrap the first Side Session prompt in the turn shape a Composer sends.
 *
 * A user turn holds exactly one user step, and the two levels have separate
 * ids. Files come first and the text follows, the same order the Composer
 * builds.
 */
function buildSideSessionTurn(
  prompt: NonNullable<CreateSideSessionInput["prompt"]>
): AgentUserTurn {
  const now = Date.now();
  const parts: AgentUserPart[] = [
    ...(prompt.files ?? []).map((file) => ({
      type: "file" as const,
      mediaType: file.mediaType,
      url: file.url,
      ...(file.filename === undefined ? {} : { filename: file.filename }),
    })),
    { type: "text", text: prompt.text, createdAt: now },
  ];

  return {
    id: generateTurnId(),
    type: "user",
    createdAt: now,
    status: "done",
    content: [
      {
        id: generateStepId(),
        type: "user",
        createdAt: now,
        status: "done",
        content: parts,
      },
    ],
  };
}

/**
 * Create the server-side Session Host between transport routers and `AgentRunner` + Sandbox registry.
 *
 * Centralizes Model Ref and Input Kind admission, runner error translation, subtree
 * Sandbox release on Delete Session, shutdown cleanup, and atomic deleted-session guards.
 */
export function createSessionHost(deps: SessionHostDependencies): SessionHost {
  const {
    runner,
    store,
    sandboxes,
    findConfiguredModel: lookupModel,
    resolveBotForRun: lookupBot,
    findProjectById: lookupProject,
    resolveComputerForRun: lookupComputer,
    addProjectAllowRule,
    addBotAllowRule,
    logger = defaultLogger,
  } = deps;

  /**
   * Persist Operator-selected Allow Rules derived strictly from server-computed
   * `ApprovalRequestDescriptor` suggestions before resuming the run.
   */
  const grantSuggestedAllowRules = async (input: {
    ownerSessionId: string;
    targetSessionId: string;
    answers: readonly {
      approvalId: string;
      approved: boolean;
      allowRuleScope?: AllowRuleScope;
    }[];
  }): Promise<void> => {
    const requested = input.answers.filter(
      (answer) => answer.approved && answer.allowRuleScope !== undefined
    );
    if (requested.length === 0) {
      return;
    }

    const ownerSession = await store.getSessionById(input.ownerSessionId);
    if (!ownerSession) {
      return;
    }

    const targetSession =
      input.targetSessionId === input.ownerSessionId
        ? ownerSession
        : await store.getSessionById(input.targetSessionId);
    if (!targetSession) {
      return;
    }

    const branchTurns = await store.getBranchTurns(
      input.targetSessionId,
      targetSession.activeStreamId
        ? { activeStreamId: targetSession.activeStreamId }
        : {}
    );
    const heldParts = findToolApprovalRequests(
      branchTurns.map((turn) => turn.content)
    );

    for (const answer of requested) {
      const part = heldParts.find(
        (candidate) => candidate.approval.id === answer.approvalId
      );
      const suggestion = part
        ? readApprovalRequestDescriptor(part.approval.descriptor)?.suggestion
        : undefined;
      if (!suggestion) {
        continue;
      }

      if (answer.allowRuleScope === "session") {
        await store.addSessionAllowRule(input.ownerSessionId, suggestion.rule);
      } else if (
        answer.allowRuleScope === "project" &&
        ownerSession.projectId &&
        suggestion.persistentScope === "project"
      ) {
        await addProjectAllowRule?.(ownerSession.projectId, suggestion.rule);
      } else if (
        answer.allowRuleScope === "bot" &&
        suggestion.persistentScope === "bot"
      ) {
        // The server computed this scope for the card. Bind command/path rules
        // to the session's locked Computer so approvals never cross Computers.
        const sessionComputerId = ownerSession.computerId ?? LOCAL_COMPUTER_ID;
        const ruleForBot =
          suggestion.rule.kind === "command" || suggestion.rule.kind === "path"
            ? {
                ...suggestion.rule,
                computerId: suggestion.rule.computerId ?? sessionComputerId,
              }
            : suggestion.rule;
        await addBotAllowRule?.(ownerSession.botId, ruleForBot);
      }
    }
  };

  async function resolveModel(
    model: ModelRef,
    modelEffort?: string
  ): Promise<{ configured: ConfiguredModel; effort: ModelEffort | undefined }> {
    const configured = await lookupModel(model);
    if (!configured) {
      throw new ApiError("MODEL_NOT_FOUND", { data: model });
    }
    return {
      configured,
      effort: acceptedEffort(configured, requestedEffort(modelEffort)),
    };
  }

  async function assertNotDeletedSession(sessionId: string): Promise<void> {
    const row = await store.findSessionRow(sessionId);
    if (row !== null && row.deletedAt !== null) {
      throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
    }
  }

  async function assertActiveSession(sessionId: string): Promise<void> {
    const row = await store.findSessionRow(sessionId);
    if (row === null || row.deletedAt !== null) {
      throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
    }
  }

  function assertSupportedInput(
    configured: ConfiguredModel,
    turn: AgentUserTurn
  ): void {
    const unsupported = unsupportedInput(configured, turn);
    if (unsupported) {
      throw new ApiError("MODEL_UNSUPPORTED_INPUT", {
        data: { kind: unsupported },
      });
    }
  }

  async function deleteOneSession(
    sessionId: string
  ): Promise<{ removed: boolean; sessionIds: string[] }> {
    let result: { removed: boolean; sessionIds: string[] };
    try {
      result = await runner.delete(sessionId);
    } catch (error) {
      toApiError(error);
    }

    if (result.removed) {
      for (const id of result.sessionIds) {
        // Only the host knows about sandbox handles; log release failures so committed deletion stays intact.
        await sandboxes.release(id).catch((error: unknown) => {
          logger.warn("[session] failed to release the sandbox", error);
        });
        deps.onSessionDeleted?.(id);
      }
    }

    return result;
  }

  // A multi-root delete must refuse before it removes the first root. The
  // runner's busy check runs per root, after earlier roots may be gone, so
  // this preflight repeats its rule for the whole set. A `wait_review` root
  // is not busy: ADR 0022 keeps its answer in the session record.
  async function assertSessionsIdle(
    sessionIds: readonly string[]
  ): Promise<void> {
    for (const sessionId of sessionIds) {
      const session = await store.getSessionById(sessionId);

      if (session === null) {
        continue;
      }

      if (
        runner.isSessionBusy(sessionId) ||
        session.activeStreamId !== null ||
        session.status === "running"
      ) {
        throw new ApiError("SESSION_BUSY", {
          data: { sessionId, reason: "running" },
        });
      }

      for (const side of await store.listSideSessions(sessionId)) {
        const busy =
          runner.isSessionBusy(side.id) ||
          side.activeStreamId !== null ||
          side.status === "running" ||
          side.status === "wait_review";

        if (busy) {
          throw new ApiError("SESSION_BUSY", {
            data: { sessionId: side.id, reason: "running" },
          });
        }
      }
    }
  }

  return {
    async start() {
      return await runner.start();
    },

    async shutdown() {
      // Drain active runs before clearing sandboxes so live turns finish cleanly.
      await runner.shutdown();
      await sandboxes.clear();
    },

    async createSession(input) {
      const {
        sessionId,
        turns,
        approvals,
        model,
        modelEffort,
        projectId,
        inboxId,
      } = input;

      const { configured, effort } = await resolveModel(model, modelEffort);

      // Approval resumption answers held tool calls without creating a new user turn.
      if (approvals?.length) {
        await grantSuggestedAllowRules({
          ownerSessionId: sessionId,
          targetSessionId: sessionId,
          answers: approvals,
        });
        try {
          await runner.resume({
            sessionId,
            approvals,
            model,
            ...(effort === undefined ? {} : { effort }),
          });
        } catch (error) {
          toApiError(error);
        }

        return { accepted: true };
      }

      const lastTurn = turns.at(-1);
      if (!lastTurn) {
        throw new Error("no message.");
      }

      assertSupportedInput(configured, lastTurn as AgentUserTurn);

      const existingRow = await store.getSessionById(sessionId);
      const hasActiveRow = existingRow !== null;
      const bot = await lookupBot(
        hasActiveRow ? existingRow.botId : (input.botId ?? DEFAULT_BOT_ID)
      );

      const effectiveProjectId = hasActiveRow
        ? (existingRow.projectId ?? undefined)
        : (projectId ?? undefined);
      let projectComputerId: string | undefined;
      if (!hasActiveRow && effectiveProjectId !== undefined) {
        const project = await lookupProject(effectiveProjectId);
        if (!project) {
          throw new ApiError("PROJECT_NOT_FOUND", {
            data: { projectId: effectiveProjectId },
          });
        }
        projectComputerId = project.computerId ?? LOCAL_COMPUTER_ID;
      }
      const effectiveComputerId = hasActiveRow
        ? (existingRow.computerId ?? LOCAL_COMPUTER_ID)
        : resolveTargetComputerId({
            projectComputerId,
            requestedComputerId: input.computerId,
            botDefaultComputerId: bot.sandbox.defaultComputerId,
          });
      if (!hasActiveRow && lookupComputer !== undefined) {
        await lookupComputer(effectiveComputerId);
      }
      const effectiveApprovalPolicy = hasActiveRow
        ? existingRow.approvalPolicy
        : (input.approvalPolicy ?? bot.defaultApprovalPolicy);

      // Persist the session row first (idempotent); soft-deleted rows still fail with SESSION_NOT_FOUND (ADR 0022).
      try {
        await runner.createSession({
          sessionId,
          botId: bot.id,
          ...(effectiveProjectId === undefined
            ? {}
            : { projectId: effectiveProjectId }),
          computerId: effectiveComputerId,
          approvalPolicy: effectiveApprovalPolicy,
        });
      } catch (error) {
        toApiError(error);
      }

      if (inboxId) {
        // The item was already written to the inbox; only clear pause and wake the queue.
        runner.wakeAfterPause(sessionId);
      } else {
        try {
          await runner.enqueue({
            sessionId,
            // Client-generated turn id acts as dedupeKey so retries do not duplicate.
            dedupeKey: lastTurn.id,
            turn: lastTurn as AgentUserTurn,
            model,
            ...(effort === undefined ? {} : { effort }),
            ...(effectiveProjectId === undefined
              ? {}
              : { projectId: effectiveProjectId }),
            mode: "followup",
          });
        } catch (error) {
          toApiError(error);
        }
      }

      return { accepted: true };
    },

    async enqueueInboxItem(input) {
      const { configured, effort } = await resolveModel(
        input.model,
        input.modelEffort
      );
      assertSupportedInput(configured, input.turn);

      const session = await store.getSessionById(input.sessionId);
      if (!session) {
        throw new ApiError("SESSION_NOT_FOUND", {
          data: { sessionId: input.sessionId },
        });
      }

      // Existing sessions keep their own project binding rather than re-attaching from input (ADR 0032).
      const projectId = session.projectId ?? undefined;

      try {
        const item = await runner.enqueue({
          sessionId: input.sessionId,
          dedupeKey: input.dedupeKey,
          turn: input.turn,
          model: input.model,
          ...(effort === undefined ? {} : { effort }),
          mode: input.mode,
          ...(projectId === undefined ? {} : { projectId }),
        });

        return { item };
      } catch (error) {
        toApiError(error);
      }
    },

    resumeSession(sessionId) {
      runner.wakeAfterPause(sessionId);
      return { accepted: true };
    },

    async continueSession(input) {
      try {
        const resolved =
          input.model === undefined
            ? undefined
            : await resolveModel(input.model, input.modelEffort);
        await runner.continueInterrupted({
          sessionId: input.sessionId,
          ...(resolved === undefined
            ? {}
            : {
                model: resolved.configured.ref,
                ...(resolved.effort === undefined
                  ? {}
                  : { effort: resolved.effort }),
              }),
        });
        return { accepted: true };
      } catch (error) {
        toApiError(error);
      }
    },

    async stopSession(sessionId, options) {
      const before = await store.getSessionById(sessionId);
      const result = await runner.stop(sessionId, {
        subagents: options?.keepSubagents === true ? "keep" : "stop",
      });

      // A stop names the run it stopped. A click with no run names nothing and
      // wrote nothing, so there is no fact to keep.
      if (before?.activeStreamId) {
        await store.appendAction({
          sessionId,
          action: { kind: "stop", runId: before.activeStreamId },
          at: Date.now(),
          runId: before.activeStreamId,
        });
      }

      return result;
    },

    async forkSession(sessionId, turnId) {
      try {
        return await runner.fork(sessionId, turnId);
      } catch (error) {
        toApiError(error);
      }
    },

    async createSideSession({ hostSessionId, prompt }) {
      // The model and the input kind are checked before the row exists, so a
      // refused prompt does not leave an empty Side Session behind.
      let prepared:
        | { effort: ModelEffort | undefined; turn: AgentUserTurn }
        | undefined;
      if (prompt) {
        const { configured, effort } = await resolveModel(
          prompt.model,
          prompt.modelEffort
        );
        const turn = buildSideSessionTurn(prompt);
        assertSupportedInput(configured, turn);
        prepared = { effort, turn };
      }

      let sessionId: string;
      try {
        ({ sessionId } = await runner.createSideSession(hostSessionId));
      } catch (error) {
        toApiError(error);
      }

      if (!prompt || prepared === undefined) {
        return { sessionId };
      }

      const created = await store.getSessionById(sessionId);
      try {
        await runner.enqueue({
          sessionId,
          dedupeKey: prepared.turn.id,
          turn: prepared.turn,
          model: prompt.model,
          ...(prepared.effort === undefined ? {} : { effort: prepared.effort }),
          mode: "followup",
          ...(created?.projectId === null || created?.projectId === undefined
            ? {}
            : { projectId: created.projectId }),
        });
      } catch (error) {
        // The request asked for a row and a prompt as one thing. A prompt that
        // the queue refuses takes the new row with it, so the caller can retry
        // from a clean state.
        try {
          await runner.delete(sessionId);
        } catch {
          // The cause is the refused prompt, which the next line reports.
        }
        toApiError(error);
      }

      return { sessionId };
    },

    async promoteSideSession(sessionId) {
      try {
        return await runner.promoteSideSession(sessionId);
      } catch (error) {
        toApiError(error);
      }
    },

    async compactSession(sessionId, model) {
      // Check model and key availability upfront before `runner.compact` opens a stream.
      await resolveModel(model);

      try {
        return await runner.compact(sessionId, { model });
      } catch (error) {
        toApiError(error);
      }
    },

    async deleteSession(sessionId) {
      const result = await deleteOneSession(sessionId);

      return {
        sessionId,
        removed: result.removed,
        sessionIds: result.sessionIds,
      };
    },

    async deleteSessions(sessionIds) {
      await assertSessionsIdle(sessionIds);

      const removedSessionIds = new Set<string>();

      for (const sessionId of sessionIds) {
        if (removedSessionIds.has(sessionId)) {
          continue;
        }

        const result = await deleteOneSession(sessionId);

        for (const id of result.sessionIds) {
          removedSessionIds.add(id);
        }
      }

      return {
        removed: removedSessionIds.size > 0,
        sessionIds: [...removedSessionIds],
      };
    },

    async subscribeEvents(sessionId, since) {
      // Soft-deleted sessions must not open an idle event stream; brand-new unpersisted sessions may subscribe first (ADR 0022).
      await assertNotDeletedSession(sessionId);

      return runner.subscribe(sessionId, since);
    },

    async listBackgroundActivities(sessionId) {
      await assertNotDeletedSession(sessionId);
      return await runner.listBackgroundActivities(sessionId);
    },

    async stopSubagent(sessionId, subagentSessionId) {
      await assertActiveSession(sessionId);
      try {
        return await runner.stopSubagent(sessionId, subagentSessionId);
      } catch (error) {
        toApiError(error);
      }
    },

    async respondSubagentApproval(sessionId, subagentSessionId, approvals) {
      await assertActiveSession(sessionId);
      await grantSuggestedAllowRules({
        ownerSessionId: sessionId,
        targetSessionId: subagentSessionId,
        answers: approvals,
      });
      try {
        return await runner.respondSubagentApproval(
          sessionId,
          subagentSessionId,
          approvals
        );
      } catch (error) {
        toApiError(error);
      }
    },

    async killJob(sessionId, jobId) {
      await assertActiveSession(sessionId);
      try {
        return runner.killJob(sessionId, jobId);
      } catch (error) {
        toApiError(error);
      }
    },

    async streamJobOutput(sessionId, jobId, fromByte) {
      await assertActiveSession(sessionId);
      try {
        return runner.streamJobOutput(sessionId, jobId, fromByte);
      } catch (error) {
        toApiError(error);
      }
    },

    async cancelTimer(sessionId, timerId) {
      await assertActiveSession(sessionId);
      return await runner.cancelTimer(sessionId, timerId);
    },

    async renameSession(sessionId, title) {
      const updated = await store.updateSessionById(sessionId, title);
      if (updated === 0) {
        throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
      }

      return { sessionId, title, updated };
    },

    async setApprovalPolicy(sessionId, approvalPolicy) {
      const before = await store.getSessionById(sessionId);
      const updated = await store.setSessionApprovalPolicy(
        sessionId,
        approvalPolicy
      );
      if (updated === 0) {
        throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
      }

      // Record the moment of the change, even when the value did not change:
      // "I changed it and it still asked me" is what this fact explains.
      await store.appendAction({
        sessionId,
        action: {
          kind: "setting",
          key: "approvalPolicy",
          previous: before?.approvalPolicy ?? null,
          next: approvalPolicy,
        },
        at: Date.now(),
      });

      return { sessionId, approvalPolicy };
    },

    async setAllowRules(sessionId, allowRules) {
      const normalized = dedupeAllowRules(allowRules);
      const updated = await store.setSessionAllowRules(sessionId, normalized);
      if (updated === 0) {
        throw new ApiError("SESSION_NOT_FOUND", { data: { sessionId } });
      }
      return { sessionId, allowRules: normalized };
    },

    async markSessionRead(sessionId) {
      const updated = await store.markSessionRead(sessionId);
      return { sessionId, updated };
    },

    isSessionBusy(sessionId) {
      return runner.isSessionBusy(sessionId);
    },
  };
}
