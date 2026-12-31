import type {
  AgentTurn,
  AgentTurnStatus,
  ApprovalPolicy,
  TurnMetrics,
} from "@workspace/agent-client";
import { turnMetricsOf } from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { APICallError } from "ai";

import type { AgentContext } from "../agent-context";
import type { AgentSession } from "../agent-session";
import type { HookContext, HooksManager } from "../hooks-manager";
import type { AgentStore } from "../storage";
import { usageFromLanguageModel } from "../trace";
import type { ActiveSpanHandle } from "../trace";
import type { AgentToolSet } from "../types";
import { convertStepToModelMessages } from "../utils/convert-to-model-message";
import { generateStepId, generateTurnId } from "../utils/id-util";
import type { CompactionController } from "./compaction-controller";
import {
  delayForRetry,
  MAX_RETRIES_PER_TURN,
  retryReason,
  shouldRetry,
} from "./retry-policy";
import type { RunGuard } from "./run-guard";
import type { StepRetryInput, StepRunner } from "./step-runner";
import type { TranscriptJournal } from "./transcript-journal";
import {
  applyUserPromptHook,
  writeDeniedAssistantStep,
} from "./user-prompt-hook";

export type TurnInput = {
  readonly turnType: AgentTurn<AgentToolSet>["type"];
  readonly turnId: string;
  readonly parentId?: string;
  /** 这一轮是否追加了新的 user turn；只有这种情况下才做回合前压缩。 */
  readonly startedFromUserTurn: boolean;
  /** Called when a steering `UserPromptSubmit` hook blocks the turn before a model call. */
  readonly onPromptDenied?: () => void;
};

export interface TurnRunnerDeps {
  session: AgentSession;
  context: AgentContext;
  store: AgentStore;
  sessionId: string;
  stepRunner: StepRunner;
  compaction: CompactionController;
  journal: TranscriptJournal;
  hooks: HooksManager;
  extensionApi: HookContext;
  /** 当前运行的 id；steering step 需要它。 */
  streamId(): string | undefined;
  /** Active Approval Policy for UserPromptSubmit steering hooks. */
  approvalPolicy(): ApprovalPolicy;
  /** Create the per-Run guard instance evaluated on every completed step. */
  createRunGuard(): RunGuard;
}

/**
 * Drives one assistant turn: repeated steps until the model stops asking for
 * tools, the step budget runs out, or a step is aborted or fails.
 *
 * 它不创建流、不关流；RunController 负责一次运行的生命周期，这里只负责
 * turn 内部的循环、压缩时机和 steering。
 */
export class TurnRunner {
  readonly #deps: TurnRunnerDeps;

  constructor(deps: TurnRunnerDeps) {
    this.#deps = deps;
  }

  async run(input: TurnInput): Promise<AgentTurn<AgentToolSet> | undefined> {
    const { session, compaction, journal, stepRunner } = this.#deps;

    compaction.resetTurn();

    // 在 assistant turn 打开之前执行，让标记落在上一条回复末尾：新的用户消息
    // 保持原文。
    if (input.startedFromUserTurn) {
      await compaction.maybeCompact({
        trigger: "pressure",
        mode: "before-turn",
      });
    }

    let currentTurnId = input.turnId;
    let currentParentId = input.parentId;
    const settledTurnIds = new Set<string>();
    const { trace } = this.#deps.context;
    let turnSpan: ActiveSpanHandle | undefined;

    const openTurnSpan = (turnId: string): void => {
      if (!trace) {
        return;
      }
      trace.turnId = turnId;
      turnSpan = trace.startSpan({
        parentSpanId: trace.runSpanId,
        turnId,
        stepId: null,
        kind: "turn",
        name: "assistant-turn",
        entityKind: "turn",
        entityId: turnId,
      });
      trace.turnSpanId = turnSpan.spanId;
    };

    const closeTurnSpan = async (
      turnStatus: AgentTurnStatus,
      turnId: string
    ): Promise<void> => {
      if (!turnSpan) {
        return;
      }
      const turn = session.turns.find((candidate) => candidate.id === turnId);
      const metrics = turn ? turnMetricsOf(turn) : undefined;
      const mappedStatus =
        turnStatus.status === "error"
          ? "error"
          : turnStatus.status === "aborted"
            ? "canceled"
            : turnStatus.status === "interrupted"
              ? "interrupted"
              : "done";
      await turnSpan.end({
        status: mappedStatus,
        ...(metrics?.performance?.waitTimeMs
          ? { waitMs: metrics.performance.waitTimeMs }
          : {}),
        ...(metrics?.usage
          ? { usage: usageFromLanguageModel(metrics.usage) }
          : {}),
        ...(metrics?.contextTokens === undefined
          ? {}
          : { contextTokens: metrics.contextTokens }),
        ...(turnStatus.status === "error"
          ? { errorText: getErrorMessage(turnStatus.error) }
          : {}),
      });
      turnSpan = undefined;
      if (trace) {
        trace.turnSpanId = null;
      }
    };

    await this.#openAssistantTurn({
      turnId: currentTurnId,
      type: input.turnType,
      parentId: currentParentId,
    });
    openTurnSpan(currentTurnId);

    let status: AgentTurnStatus = { status: "done" };
    let ending: AgentTurnStatus | undefined;
    // Whether the previous step left a complete history that can accept steering.
    let steeringAllowed = false;
    let firstStep = true;
    /** Retries used in the current assistant turn; resets after a steering split. */
    let retriesUsed = 0;
    /** Backoff info when the next step is a retry. */
    let retry: StepRetryInput | undefined;
    const runGuard = this.#deps.createRunGuard();
    try {
      while (true) {
        // A retry re-sends the exact same request: never compact or claim steering before it.
        if (!firstStep && !retry) {
          await compaction.maybeCompact({
            trigger: "pressure",
            mode: "end",
            turnId: currentTurnId,
          });
        }

        if (!firstStep && !retry && steeringAllowed) {
          const next = await this.#applySteering(currentTurnId, settledTurnIds);
          if (next) {
            await closeTurnSpan({ status: "done" }, currentTurnId);
            currentTurnId = next.nextTurnId;
            currentParentId = next.nextParentId;
            openTurnSpan(currentTurnId);
            ending = undefined;
            steeringAllowed = false;
            retriesUsed = 0;
            compaction.resetTurn();
            if (next.deniedReason !== undefined) {
              input.onPromptDenied?.();
              const { controller } = this.#deps.context;
              if (controller) {
                await writeDeniedAssistantStep({
                  turnId: currentTurnId,
                  reason: next.deniedReason,
                  model: this.#deps.context.model,
                  approvalPolicy: this.#deps.approvalPolicy(),
                  write: (event) => controller.write(event),
                });
              }
              status = { status: "done" };
              break;
            }
          } else if (ending) {
            status = ending;
            break;
          }
        } else if (ending) {
          status = ending;
          break;
        }

        firstStep = false;

        const stepId = generateStepId();
        const pendingRetry = retry;
        retry = undefined;

        const outcome = await stepRunner.run({
          turnId: currentTurnId,
          stepId,
          stepType: "assistant",
          ...(pendingRetry ? { retry: pendingRetry } : {}),
          runGuard,
        });

        if (!outcome.ok) {
          if (outcome.reason === "aborted") {
            status = { status: "aborted" };
            break;
          }

          // Check retry budget before failing the turn.
          if (
            shouldRetry({
              error: outcome.error,
              overflowRecovered: outcome.overflowRecovered,
              retriesUsed,
            })
          ) {
            // Settle the failed step's open parts in place so it does not stay streaming.
            session.assembler?.settleStep(currentTurnId, stepId);

            retriesUsed += 1;
            retry = {
              index: retriesUsed,
              maxRetries: MAX_RETRIES_PER_TURN,
              reason: retryReason(outcome.error),
              delayMs: delayForRetry(retriesUsed, outcome.error),
            };
            continue;
          }

          status = { status: "error", error: outcome.error };
          status.error =
            status.error instanceof APICallError
              ? status.error.responseBody
              : getErrorMessage(status.error);
          break;
        }

        session.finishStep(outcome.result);

        // The step asked the user for something, so the turn stops here rather
        // than with it: a step is what the loop continues from, and it cannot
        // continue past a call nobody has answered yet.
        if (outcome.result.awaitingApproval) {
          ending = { status: "wait_review" };
          steeringAllowed = false;
          continue;
        }

        if (outcome.result.interrupted) {
          ending = {
            status: "interrupted",
            interruptReason: outcome.result.interrupted.reason,
            interruptDetail: outcome.result.interrupted.detail,
          };
          steeringAllowed = false;
          continue;
        }

        // Incomplete tool call history cannot be followed by a user message.
        if (outcome.result.unresolvedToolCalls) {
          ending = { status: "done" };
          steeringAllowed = false;
          continue;
        }

        // All tool calls resolved; check steering at the next step boundary.
        if (outcome.result.toolCallsResolved) {
          steeringAllowed = true;
          continue;
        }

        // Text-only step finishes unless a steering item opens the next turn.
        ending = { status: "done" };
        steeringAllowed = true;
      }

      await this.#finishTurn(currentTurnId, status, Date.now());
      await closeTurnSpan(status, currentTurnId);
    } catch (error) {
      await closeTurnSpan(
        { status: "error", error: getErrorMessage(error) },
        currentTurnId
      );
      throw error;
    }

    // Settle the final assistant turn header and return it as the run's outcome turn.
    return await journal.settleTurn({
      turnId: currentTurnId,
      status,
      parentId: currentParentId,
      settledTurnIds,
    });
  }

  /**
   * Put a turn's settled numbers on its header.
   *
   * The numbers come from the steps the turn holds now, not from a counter that
   * only remembers the last one: a turn of five calls reports five, and a turn
   * resumed after an answered call reports the calls on both sides of the wait.
   * @param turnId - the turn that is ending.
   * @param at - the moment it ended.
   * @returns the facts it landed on, or none when the turn is not in memory.
   */
  #stampHeader(turnId: string, at: number): TurnMetrics {
    const turn = this.#deps.session.turns.find(
      (candidate) => candidate.id === turnId
    );
    if (turn === undefined) {
      return {};
    }

    turn.completedAt = at;
    const metrics = turnMetricsOf(turn);
    turn.usage = metrics.usage;
    turn.performance = metrics.performance;
    turn.contextTokens = metrics.contextTokens;

    return metrics;
  }

  /**
   * Write a turn's ending with the numbers it settled on.
   *
   * The same facts go to the record at `turn.settle`, so a reader that watched
   * the run and one that reloads the transcript draw the same numbers.
   * @param turnId - the turn that is ending.
   * @param status - how it ended.
   * @param at - the moment it ended.
   */
  async #finishTurn(
    turnId: string,
    status: AgentTurnStatus,
    at: number
  ): Promise<void> {
    const metrics = this.#stampHeader(turnId, at);

    await this.#deps.context.controller?.write({
      turnId,
      type: "turn.finish",
      createdAt: at,
      ...metrics,
      ...status,
    });
  }

  /** Persist a streaming turn row, emit `turn.start`, and fire `turn_created`. */
  async #openAssistantTurn({
    turnId,
    type,
    parentId,
  }: {
    turnId: string;
    type: AgentTurn<AgentToolSet>["type"];
    parentId?: string;
  }): Promise<void> {
    const { context, journal } = this.#deps;
    const startedAt = Date.now();

    // Write the streaming turn row before `turn.start` so the crash marker exists first.
    await journal.beginTurn({
      turnId,
      type,
      parentId,
      startedAt,
    });

    await context.controller?.write({
      type: "turn.start",
      turnId,
      turnType: "assistant",
      createdAt: startedAt,
    });

    await this.#deps.hooks.emit(
      "turn_created",
      { sessionId: this.#deps.sessionId, turnId, model: context.model },
      this.#deps.extensionApi
    );
  }

  /**
   * Claim step-boundary inbox items, settle the current assistant turn, write
   * new user turns, and open the next assistant turn in the same run.
   *
   * @returns Next turn coordinates when at least one item was claimed.
   */
  async #applySteering(
    turnId: string,
    settledTurnIds: Set<string>
  ): Promise<
    | { nextTurnId: string; nextParentId: string; deniedReason?: string }
    | undefined
  > {
    const { session, context, store, sessionId } = this.#deps;
    if (context.abortSignal?.aborted) {
      return undefined;
    }

    const streamId = this.#deps.streamId();
    if (!streamId) {
      return undefined;
    }

    const pending = await store.listInboxItems(sessionId, {
      deliverAt: "step-boundary",
    });
    if (pending.length === 0) {
      return undefined;
    }

    const currentTurn = session.turns.find(
      (candidate) => candidate.id === turnId
    );
    if (!currentTurn) {
      return undefined;
    }

    const settledAt = Date.now();
    // The numbers are computed on a copy: the claim may find nothing, and a turn
    // that stays open must not wear the ending of one that did not.
    const settlement: AgentTurn<AgentToolSet> = {
      ...currentTurn,
      completedAt: settledAt,
    };
    const metrics = turnMetricsOf(settlement);

    // Claim atomically: if all pending rows were canceled or claimed elsewhere,
    // `claimed` is empty and the current assistant turn stays open.
    const claimed = await store.claimSteeringTurns({
      sessionId,
      assistantTurn: { ...settlement, ...metrics },
      streamId,
      messageIds: pending.map((message) => message.id),
      settledAt,
    });
    if (claimed.length === 0) {
      return undefined;
    }

    settledTurnIds.add(turnId);

    await this.#finishTurn(turnId, { status: "done" }, settledAt);

    let deniedReason: string | undefined;
    for (const { inboxItemId, turn } of claimed) {
      if (deniedReason === undefined) {
        const promptOutcome = await applyUserPromptHook({
          hooks: this.#deps.hooks,
          extensionApi: this.#deps.extensionApi,
          store,
          sessionId,
          context,
          approvalPolicy: this.#deps.approvalPolicy(),
          userTurn: turn,
          persistTurn: true,
        });
        if (promptOutcome.deniedReason !== undefined) {
          ({ deniedReason } = promptOutcome);
        }
      }

      await context.controller?.write({
        type: "turn.steer",
        turnId: turn.id,
        inboxItemId,
        turn,
        createdAt: turn.createdAt,
      });

      for (const step of turn.content) {
        session.modelMessages.push(...(await convertStepToModelMessages(step)));
      }
    }

    const nextParentId = claimed.at(-1)!.turn.id;
    const nextTurnId = generateTurnId();
    await this.#openAssistantTurn({
      turnId: nextTurnId,
      type: "assistant",
      parentId: nextParentId,
    });

    return {
      nextTurnId,
      nextParentId,
      ...(deniedReason === undefined ? {} : { deniedReason }),
    };
  }
}
