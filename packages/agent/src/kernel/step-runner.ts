import {
  actionCategoryOfTool,
  findToolPartByToolCallId,
  getToolName,
  isAgentToolPart,
  totalTokensOf,
} from "@workspace/agent-client";
import type {
  AgentRetryAttempt,
  AgentStep,
  AgentStreamEvent,
  AgentTurn,
  ApprovalPolicy,
  InterruptReason,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { APICallError } from "ai";
import type {
  FinishReason,
  LanguageModelUsage,
  ModelMessage,
  StepResultPerformance,
  TextStreamPart,
  ToolContent,
  ToolSet,
} from "ai";
import { collectToolApprovals } from "ai/internal";

import type { AgentContext } from "../agent-context";
import type { AgentSession } from "../agent-session";
import type { ToolRegistrationMeta } from "../extensions/manager";
import type { InstructionsSection } from "../extensions/types";
import type {
  HookContext,
  HooksManager,
  RuntimeSettings,
  StepStartEvent,
  ToolCallHookEvent,
  ToolStartDecision,
} from "../hooks-manager";
import {
  applyRuntimeSettingsPatches,
  TOOL_DENIED_TEXT,
} from "../hooks-manager";
import { hideUnsupportedMedia } from "../model/input-kinds";
import type { ModelRoute } from "../model/route";
import { liftToolResultFiles } from "../model/tool-result-media";
import { buildStepRequest } from "../requests/store";
import type { CallTargetResolver } from "../tools/execution";
import { declaredTools, executeToolCalls } from "../tools/execution";
import {
  byteSizeOf,
  summarizeToolInput,
  usageFromLanguageModel,
} from "../trace";
import type { AgentToolSet, ToolExposure } from "../types";
import { appendModelContextToToolOutput } from "../utils/convert-to-model-message";
import { toAgentEvent } from "../utils/to-agent-stream-event";
import { waitFor } from "../utils/wait-for";
import type { ModelGateway, StreamStepResult } from "./model-gateway";
import type { RunGuard, RunGuardToolObservation } from "./run-guard";
import type { TranscriptJournal } from "./transcript-journal";
import { ZERO_USAGE } from "./usage";

type DeniedApprovalCall = {
  readonly callId: string;
  readonly toolName: string;
  readonly input: unknown;
  readonly reason: string | undefined;
  readonly createdAt: number | undefined;
  readonly approvedAt: number;
  readonly turnId: string;
  readonly stepId: string;
};

/**
 * Find locally denied approvals that no step has recorded yet.
 *
 * A denied approval stays `approval-responded` in the transcript. The answer
 * arrived after the last settled step, except the step that is running now.
 * A newer settled step means a later run already recorded the denial.
 */
function collectDeniedApprovalCalls(
  turns: readonly AgentTurn<AgentToolSet>[],
  currentStepId: string
): DeniedApprovalCall[] {
  let newestSettledStepCreatedAt = Number.NEGATIVE_INFINITY;
  for (const turn of turns) {
    for (const step of turn.content) {
      if (step.id === currentStepId) {
        continue;
      }
      newestSettledStepCreatedAt = Math.max(
        newestSettledStepCreatedAt,
        step.createdAt ?? Number.NEGATIVE_INFINITY
      );
    }
  }

  const denied: DeniedApprovalCall[] = [];
  for (const turn of turns) {
    for (const step of turn.content) {
      for (const part of step.content) {
        if (
          !isAgentToolPart(part) ||
          part.state !== "approval-responded" ||
          part.approval?.approved
        ) {
          continue;
        }
        const { approvedAt } = part.approval;
        if (
          typeof approvedAt !== "number" ||
          approvedAt < newestSettledStepCreatedAt
        ) {
          continue;
        }
        denied.push({
          callId: part.toolCallId,
          toolName: getToolName(part),
          input: part.input,
          reason: part.approval.reason,
          createdAt: part.approval.createdAt,
          approvedAt,
          turnId: turn.id,
          stepId: step.id,
        });
      }
    }
  }
  return denied;
}

/** What one completed step of the model loop reported back. */
export type AgentStepResult = {
  /** The step's history, including its own assistant and tool messages. */
  readonly messages: ModelMessage[];
  /** This step's usage alone; the turn loop totals it across steps. */
  readonly usage: LanguageModelUsage;
  readonly finishReason: FinishReason;
  readonly rawFinishReason: string | undefined;
  /**
   * Whether every client tool call this step issued came back with a result —
   * the loop's continuation rule.
   */
  readonly toolCallsResolved: boolean;
  /** 这一步是否发起了 client 工具调用。 */
  readonly hadClientToolCalls: boolean;
  /**
   * 是否有非法或没有返回结果的 client 工具调用。
   *
   * 这类 step 的历史不完整，不能在上面追加引导消息；回合在这里结束，残留的
   * next-step 消息由收尾逻辑提升为 next-turn。
   */
  readonly unresolvedToolCalls: boolean;
  /**
   * Whether the step's calls were held for the user to approve. The turn ends
   * on this rather than continuing: there is nothing for the model to read
   * until the user answers, and the answers arrive on the next stream.
   */
  readonly awaitingApproval: boolean;
  /**
   * Set when Run Guard stops the loop after this step's tool calls finish.
   * The turn settles as `interrupted` without dropping this step's work.
   */
  readonly interrupted?: {
    readonly reason: InterruptReason;
    readonly detail: string;
  };
};

/** What one call of {@link StepRunner.run} reported back to the turn loop. */
export type StepOutcome =
  | { readonly ok: true; readonly result: AgentStepResult }
  /** The turn was aborted: nothing failed, the caller stopped it. */
  | { readonly ok: false; readonly reason: "aborted" }
  /**
   * The model call failed, or the model ended the step with an error.
   *
   * `overflowRecovered` 说明这次失败是上下文溢出、压缩已经把它修好了。循环
   * 读这个字段决定要不要重试，而不是读错误文案。
   */
  | {
      readonly ok: false;
      readonly reason: "error";
      readonly error: unknown;
      readonly overflowRecovered?: boolean;
    };

/**
 * 这一步带着的退避信息。
 *
 * 计数与原因随事件进记录；`delayMs` 只留在这里：它描述这一次等待，不是记录
 * 的一部分。
 */
export type StepRetryInput = AgentRetryAttempt & {
  /** 发出这次请求之前要等多久。 */
  readonly delayMs: number;
};

export type StepInput = {
  readonly turnId: string;
  readonly stepId: string;
  readonly stepType: AgentStep<AgentToolSet>["type"];
  /** 这一步是重试时才存在。 */
  readonly retry?: StepRetryInput;
  /** Per-Run guard evaluated once the step's tool calls finish. */
  readonly runGuard: RunGuard;
};

export interface StepRunnerDeps {
  gateway: ModelGateway;
  tools: ToolSet;
  /** 工具名到暴露方式；`deferred` 的工具不进声明集，但仍可执行。 */
  toolExposure: ReadonlyMap<string, ToolExposure>;
  session: AgentSession;
  context: AgentContext;
  hooks: HooksManager;
  extensionApi: HookContext;
  sessionId: string;
  journal: TranscriptJournal;
  /** turn / step 的默认运行时设置。 */
  runtimeSettings(): RuntimeSettings;
  /** 求这次调用的审批决策；由 Agent 注册的函数提供。 */
  decideToolApproval(
    request: ToolCallHookEvent
  ): Promise<ToolStartDecision | undefined>;
  /** 模型报告上下文溢出时，交给压缩策略处理；返回是否已恢复。 */
  handleOverflow(error: unknown, turnId: string): Promise<boolean>;
  /** The Approval Policy in force for this step. It is read here, at the step. */
  approvalPolicy(): ApprovalPolicy;
  /** The prompt sections registered at assembly, in render order. */
  sections(): readonly InstructionsSection[];
  /**
   * 把一次调用解析成真正要跑的那次；没有转调入口时返回 undefined。
   *
   * 每次执行现读：扩展可能在会话装配之后才注册，构造 StepRunner 时它还不存在。
   */
  resolveCallTarget: CallTargetResolver;
  /** Tool registration metadata (`dynamic`, `pluginId`) stamped onto `tool.input-start`. */
  toolMeta?: ReadonlyMap<string, ToolRegistrationMeta>;
  /**
   * The route the call goes to: the media its model reads, and the shapes its
   * protocol accepts. Read per step, because a patch can move the session.
   */
  route(): ModelRoute;
}

/**
 * Runs one model step.
 *
 * It does three things only: starts one streamed step, maps the stream to
 * protocol events, and runs this step's tool calls. The turn loop, the end
 * rules, and the compaction policy stay outside it.
 */
function errorCodeOf(err: unknown): string | undefined {
  if (err instanceof APICallError && err.statusCode !== undefined) {
    return String(err.statusCode);
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
  ) {
    return (err as { code: string }).code;
  }
  return undefined;
}

export class StepRunner {
  readonly #deps: StepRunnerDeps;

  constructor(deps: StepRunnerDeps) {
    this.#deps = deps;
  }

  /**
   * Runs one step and brackets it with the step hooks.
   *
   * `step_start` fires before the step streams; `step_end` fires once the step
   * has ended — finished, failed or aborted — so every start has its end and a
   * hook never has to infer from the turn's ending whether a step was cut
   * short.
   */
  async run(input: StepInput): Promise<StepOutcome> {
    const { sessionId, context, hooks, extensionApi } = this.#deps;
    const event: StepStartEvent = {
      sessionId,
      turnId: input.turnId,
      stepId: input.stepId,
      stepType: input.stepType,
      model: context.model,
      ...(input.retry ? { retryIndex: input.retry.index } : {}),
    };

    // 补丁只作用于这一步：模型和系统提示都不写回 context 与 turn 的默认值，
    // 下一步仍然从默认值开始。
    const runtime: RuntimeSettings = applyRuntimeSettingsPatches(
      this.#deps.runtimeSettings(),
      await hooks.emitAsyncHooks("step_start", event, extensionApi)
    );

    const outcome = await this.#runStepCall(input, runtime);

    await hooks.emit(
      "step_end",
      {
        ...event,
        model: runtime.model,
        status: outcome.ok ? "done" : outcome.reason,
        ...(outcome.ok
          ? {
              usage: outcome.result.usage,
              finishReason: outcome.result.finishReason,
            }
          : {}),
      },
      extensionApi
    );

    return outcome;
  }

  /**
   * Issues a single streamed step through the model gateway, pipes its chunks
   * into the open UI message, and folds the step's assistant and tool messages
   * back into the history so the next step sees them.
   *
   * Reports how the step ended rather than failing the stream: an aborted or
   * failed step is an ending the turn has to record, not a reason for the reader
   * to be left without one.
   */
  async #runStepCall(
    input: StepInput,
    runtime: RuntimeSettings
  ): Promise<StepOutcome> {
    const {
      gateway,
      tools,
      toolExposure,
      session,
      context,
      hooks,
      extensionApi,
      sessionId,
      journal,
    } = this.#deps;
    const { turnId, stepId } = input;
    const messages = session.modelMessages;
    const declared = declaredTools(tools, toolExposure);
    // The input facts land with the step, before the model is asked anything:
    // a crash during the call must still leave what the call was given.
    const stepRequest = await buildStepRequest({
      sessionDir: context.sessionDir,
      model: runtime.model,
      ...(context.modelEffort === undefined
        ? {}
        : { effort: context.modelEffort }),
      approvalPolicy: this.#deps.approvalPolicy(),
      instructions: runtime.instructions,
      sections: this.#deps.sections(),
      tools: declared,
    });

    await context.controller?.write({
      type: "step.start",
      stepType: "assistant",
      request: stepRequest,
      turnId,
      stepId,
      createdAt: Date.now(),
    });

    // 重试记录先落在这一步上，然后才等：等待期间屏幕上就要有这一行，否则
    // 那几秒只是一段没有任何解释的空白。
    if (input.retry) {
      await context.controller?.write({
        type: "step.retry",
        turnId,
        stepId,
        index: input.retry.index,
        maxRetries: input.retry.maxRetries,
        reason: input.retry.reason,
        createdAt: Date.now(),
      });

      await waitFor(input.retry.delayMs, context.abortSignal);

      // 等待被停掉和等待走完走同一条路：这里再查一次，停了就当作这一步没有
      // 发生，回合照常收尾。
      if (context.abortSignal?.aborted) {
        return { ok: false, reason: "aborted" };
      }
    }

    // 处理工具调用
    // A stream that carries approvals is a resumption: a previous turn's step
    // stopped with calls the user has now answered, and those calls run here,
    // before the model is asked anything, so the history the model is about to
    // read has their results in it.
    //
    // `pre_tool_call` had its say when the calls were held — the answers are
    // what decides them now, which is why the approved ids are handed over
    // rather than the hooks being asked the same question twice.
    // Local denials never enter `collectToolApprovals`: the model sees them as
    // synthetic `execution-denied` tool results. Record their spans here, on the
    // first step after the answer, so the Trace still shows the wait and refusal.
    const deniedApprovalCalls = collectDeniedApprovalCalls(
      session.turns,
      stepId
    );
    if (context.trace && deniedApprovalCalls.length > 0) {
      for (const denied of deniedApprovalCalls) {
        const { callId } = denied;
        context.trace.endLiveApprovalWait(callId);
        const startedAt = denied.createdAt ?? denied.approvedAt;
        const endedAt = Math.max(startedAt, denied.approvedAt);
        if (denied.createdAt !== undefined) {
          await context.trace.recordCompletedSpan({
            spanId: context.trace.approvalWaitSpanId(callId),
            parentSpanId: context.trace.toolCallSpanId(callId),
            turnId: denied.turnId,
            stepId: denied.stepId,
            kind: "approval.wait",
            name: denied.toolName,
            entityKind: "tool_call",
            entityId: callId,
            status: "denied",
            startedAt,
            endedAt,
            waitMs: endedAt - startedAt,
            summary: denied.reason ?? "Denied by Operator",
          });
        }
        await context.trace.recordCompletedSpan({
          spanId: context.trace.toolCallSpanId(callId),
          parentSpanId: context.trace.turnSpanId,
          turnId: denied.turnId,
          stepId: denied.stepId,
          kind: "tool",
          name: denied.toolName,
          actionCategory: actionCategoryOfTool(denied.toolName),
          entityKind: "tool_call",
          entityId: callId,
          status: "denied",
          startedAt,
          endedAt,
          waitMs: denied.createdAt === undefined ? 0 : endedAt - startedAt,
          inputBytes: byteSizeOf(denied.input),
          summary: summarizeToolInput(denied.input),
          errorText: denied.reason ?? TOOL_DENIED_TEXT,
        });
      }
    }

    const { approvedToolApprovals, deniedToolApprovals } =
      collectToolApprovals<AgentToolSet>({ messages });

    if (approvedToolApprovals.length > 0 || deniedToolApprovals.length > 0) {
      const toolCallId =
        approvedToolApprovals[0]?.toolCall.toolCallId ||
        deniedToolApprovals[0]?.toolCall.toolCallId;
      const result = findToolPartByToolCallId(session.turns, toolCallId);
      const askedTurnId = result?.turn.id ?? turnId;
      const askedStepId = result?.step.id ?? stepId;

      const localDeniedToolApprovals = deniedToolApprovals.filter(
        (toolApproval) => toolApproval.toolCall.providerExecuted !== true
      );
      const localDeniedToolApprovalsWithoutResults =
        localDeniedToolApprovals.filter(
          (toolApproval) => toolApproval.existingToolResult === undefined
        );
      const deniedProviderExecutedToolApprovals = deniedToolApprovals.filter(
        (toolApproval) => toolApproval.toolCall.providerExecuted === true
      );

      for (const toolApproval of [
        ...localDeniedToolApprovals,
        ...deniedProviderExecutedToolApprovals,
      ]) {
        const callId = toolApproval.toolCall.toolCallId;
        const foundPart = findToolPartByToolCallId(session.turns, callId);
        const nowMs = Date.now();
        if (context.trace) {
          const toolSpanId = context.trace.toolCallSpanId(callId);
          context.trace.endLiveApprovalWait(callId);
          const createdAt = foundPart?.part.approval?.createdAt;
          const approvedAt = foundPart?.part.approval?.approvedAt ?? nowMs;
          if (typeof createdAt === "number" && approvedAt >= createdAt) {
            await context.trace.recordCompletedSpan({
              spanId: context.trace.approvalWaitSpanId(callId),
              parentSpanId: toolSpanId,
              turnId: askedTurnId,
              stepId: askedStepId,
              kind: "approval.wait",
              name: toolApproval.toolCall.toolName,
              entityKind: "tool_call",
              entityId: callId,
              status: "denied",
              startedAt: createdAt,
              endedAt: approvedAt,
              waitMs: approvedAt - createdAt,
              summary:
                toolApproval.approvalResponse.reason ?? "Denied by Operator",
            });
          }
          await context.trace.recordCompletedSpan({
            spanId: toolSpanId,
            parentSpanId: context.trace.turnSpanId,
            turnId: askedTurnId,
            stepId: askedStepId,
            kind: "tool",
            name: toolApproval.toolCall.toolName,
            actionCategory: actionCategoryOfTool(
              toolApproval.toolCall.toolName
            ),
            entityKind: "tool_call",
            entityId: callId,
            status: "denied",
            startedAt: createdAt ?? nowMs,
            endedAt: nowMs,
            waitMs:
              typeof createdAt === "number" && approvedAt >= createdAt
                ? approvedAt - createdAt
                : 0,
            inputBytes: byteSizeOf(toolApproval.toolCall.input),
            summary: summarizeToolInput(toolApproval.toolCall.input),
            errorText:
              toolApproval.approvalResponse.reason ?? "Denied by Operator",
          });
        }
        await context.controller?.write({
          type: "tool.output-denied",
          turnId: askedTurnId,
          stepId: askedStepId,
          createdAt: nowMs,
          toolCallId: callId,
          toolName: toolApproval.toolCall.toolName,
          providerExecuted: false,
          errorText: toolApproval.approvalResponse.reason,
        } as AgentStreamEvent<AgentToolSet>);
      }

      const localApprovedToolApprovals = approvedToolApprovals.filter(
        (toolApproval) => toolApproval.toolCall.providerExecuted !== true
      );
      const localToolContent: ToolContent = [];
      let approvalInterrupted:
        | { readonly reason: InterruptReason; readonly detail: string }
        | undefined;

      if (localApprovedToolApprovals.length > 0) {
        const initialModelContextByCallId = new Map<string, string>();
        for (const approval of localApprovedToolApprovals) {
          const callId = approval.toolCall.toolCallId;
          const found = findToolPartByToolCallId(session.turns, callId);
          if (found?.part.modelContext) {
            initialModelContextByCallId.set(callId, found.part.modelContext);
          }
          if (context.trace) {
            const toolSpanId = context.trace.toolCallSpanId(callId);
            context.trace.endLiveApprovalWait(callId);
            const createdAt = found?.part.approval?.createdAt;
            const approvedAt = found?.part.approval?.approvedAt ?? Date.now();
            if (typeof createdAt === "number" && approvedAt >= createdAt) {
              await context.trace.recordCompletedSpan({
                spanId: context.trace.approvalWaitSpanId(callId),
                parentSpanId: toolSpanId,
                turnId: askedTurnId,
                stepId: askedStepId,
                kind: "approval.wait",
                name: approval.toolCall.toolName,
                entityKind: "tool_call",
                entityId: callId,
                status: "done",
                startedAt: createdAt,
                endedAt: approvedAt,
                waitMs: approvedAt - createdAt,
                summary: `Approved: ${approval.toolCall.toolName}`,
              });
            }
          }
        }
        const execution = await executeToolCalls({
          tools,
          toolCalls: localApprovedToolApprovals.map(
            (toolApproval) => toolApproval.toolCall
          ),
          sessionId,
          turnId: askedTurnId,
          stepId: askedStepId,
          messages,
          context,
          hooks,
          extensionApi,
          abortSignal: context.abortSignal,
          approvalPolicy: this.#deps.approvalPolicy(),
          write: (event) =>
            context.controller?.write(event) ?? Promise.resolve(),
          skipApproval: true,
          ...(initialModelContextByCallId.size > 0
            ? { initialModelContextByCallId }
            : {}),
          resolveCallTarget: this.#deps.resolveCallTarget,
        });

        for (const message of execution.toolMessages) {
          if (message.role === "tool") {
            localToolContent.push(...message.content);
          }
        }
        approvalInterrupted = execution.outcomes.find(
          (outcome) => outcome.interrupt !== undefined
        )?.interrupt;

        const previousPerformance = result?.step.metadata?.performance;
        if (result && previousPerformance !== undefined) {
          const batchWallTimeMs = execution.toolWallTimeMs ?? 0;
          const performance = {
            ...previousPerformance,
            toolExecutionMs: {
              ...previousPerformance.toolExecutionMs,
              ...execution.toolExecutionMs,
            },
            ...(batchWallTimeMs > 0
              ? {
                  toolWallTimeMs:
                    (previousPerformance.toolWallTimeMs ?? 0) + batchWallTimeMs,
                }
              : {}),
          };

          await context.controller?.write({
            stepId: askedStepId,
            turnId: askedTurnId,
            type: "step.metadata",
            createdAt: Date.now(),
            metadata: { performance },
          });
        }
      }

      // A refusal the user gave is reported to the model as an execution that
      // was turned down, which is what the SDK's own loop would have written.
      for (const toolApproval of localDeniedToolApprovalsWithoutResults) {
        const found = findToolPartByToolCallId(
          session.turns,
          toolApproval.toolCall.toolCallId
        );
        localToolContent.push({
          type: "tool-result",
          toolCallId: toolApproval.toolCall.toolCallId,
          toolName: toolApproval.toolCall.toolName,
          output: appendModelContextToToolOutput(
            {
              type: "execution-denied",
              reason: toolApproval.approvalResponse.reason,
            },
            found?.part.modelContext
          ),
        });
      }

      if (localToolContent.length > 0) {
        messages.push({
          role: "tool",
          content: localToolContent,
        });
      }

      // 工具结果写回的是当初挂起调用的旧 step；journal 只写这一条，避免把
      // 同一 turn 里早已落库的其他 step 也带上一遍。
      await journal.persistStep(askedTurnId, askedStepId);

      if (approvalInterrupted !== undefined) {
        await context.controller?.write({
          stepId,
          turnId,
          type: "step.finish",
          createdAt: Date.now(),
          usage: ZERO_USAGE,
          finishReason: "stop",
          status: "done",
        });
        await journal.persistStep(turnId, stepId);
        return {
          ok: true,
          result: {
            messages,
            usage: ZERO_USAGE,
            finishReason: "stop",
            rawFinishReason: undefined,
            toolCallsResolved: false,
            hadClientToolCalls: false,
            unresolvedToolCalls: false,
            awaitingApproval: false,
            interrupted: approvalInterrupted,
          },
        };
      }
    }

    // Two questions decide whether an image reaches the model, and this is the one
    // place that asks both. The model may read no image, and the protocol may put no
    // file in a tool result. The first answer is a sentence in place of the bytes —
    // not a stop, because the bytes belong to a turn that already settled. The second
    // answer moves the bytes to a user message, which every protocol carries. The
    // order is the point: an image the model cannot read is gone before anything
    // could move it.
    const route = this.#deps.route();
    const requestMessages = liftToolResultFiles(
      hideUnsupportedMedia(messages, route.inputKinds),
      route.protocol
    );

    const { trace } = context;
    if (trace) {
      trace.stepId = stepId;
    }
    const llmStartedAt = Date.now();
    const llmSpan = trace?.startSpan({
      parentSpanId: trace.turnSpanId ?? trace.runSpanId,
      turnId,
      stepId,
      kind: input.retry ? "llm.retry" : "llm",
      name: runtime.model.modelId,
      entityKind: "step",
      entityId: stepId,
      startedAt: llmStartedAt,
      providerId: runtime.model.providerId,
      modelId: runtime.model.modelId,
      ...(stepRequest.prompt.sha256
        ? { requestDigest: stepRequest.prompt.sha256 }
        : {}),
      requestSummary: {
        messageCount: requestMessages.length,
        sectionCount: stepRequest.sections.length,
        toolCount: Object.keys(declared).length,
      },
      ...(input.retry
        ? {
            attrs: {
              retryIndex: input.retry.index,
              retryDelayMs: input.retry.delayMs,
              retryReason: input.retry.reason,
            },
          }
        : {}),
      inputBytes: stepRequest.prompt.bytes + stepRequest.tools.bytes,
    });
    if (trace && llmSpan) {
      trace.stepSpanId = llmSpan.spanId;
    }

    let result: StreamStepResult;
    try {
      result = gateway.streamStep(runtime.model, {
        instructions: runtime.instructions,
        tools: declared,
        messages: requestMessages,
        ...(context.modelEffort === undefined
          ? {}
          : { effort: context.modelEffort }),
        ...(context.abortSignal === undefined
          ? {}
          : { abortSignal: context.abortSignal }),
      });
    } catch (error) {
      console.error(
        "agent#runStep stream error.",
        context.abortSignal?.aborted,
        error
      );
      await llmSpan?.end({
        status: context.abortSignal?.aborted ? "canceled" : "error",
        errorCode: errorCodeOf(error),
        errorText: getErrorMessage(error),
      });
      return await this.#stepFailure(error, turnId);
    }

    // The SDK starts both promises when `streamStep` returns. A reader error
    // below returns without awaiting them, so settle them here: a rejection
    // must not go unhandled while the step outcome already reports the error.
    void Promise.allSettled([result.finalStep, result.responseMessages]);

    // A provider that fails mid-stream reports it as an `error` chunk, which the
    // protocol forwards as a part; keeping the last one lets the turn carry the
    // reason, which is known nowhere else.
    let streamError: unknown;
    let firstOutputAt: number | undefined;
    let streamedOutputBytes = 0;

    // Model stream loop
    const reader = result.stream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        if (value.type === "error") {
          streamError = value.error;
          console.error(
            "agent#runStep stream event error",
            context.abortSignal?.aborted,
            value.error
          );
        } else if (
          firstOutputAt === undefined &&
          (value.type === "text-delta" ||
            value.type === "reasoning-delta" ||
            value.type === "tool-input-start")
        ) {
          firstOutputAt = Date.now();
        }
        if (value.type === "text-delta" || value.type === "reasoning-delta") {
          streamedOutputBytes += Buffer.byteLength(value.text ?? "", "utf-8");
        }
        // The gateway types its chunks against the plain `ToolSet`, so the
        // protocol wants them as the agent's own tool set.
        const event = toAgentEvent<AgentToolSet>(
          turnId,
          stepId,
          value as TextStreamPart<AgentToolSet>
        );
        if (event) {
          if (event.type === "tool.input-start") {
            const meta = this.#deps.toolMeta?.get(event.toolName);
            if (meta?.dynamic) {
              event.dynamic = true;
              event.pluginId = meta.pluginId;
            }
          }
          await context.controller?.write(event);
        }
      }
    } catch (error) {
      console.error(
        "agent#runStep reader error.",
        context.abortSignal?.aborted,
        streamError,
        error
      );
      const failure = streamError ?? error;
      await llmSpan?.end({
        status: context.abortSignal?.aborted ? "canceled" : "error",
        errorCode: errorCodeOf(failure),
        errorText: getErrorMessage(failure),
        ...(streamedOutputBytes > 0
          ? { outputBytes: streamedOutputBytes }
          : {}),
      });
      // An abort surfaces here as the stream is torn down.
      return context.abortSignal?.aborted
        ? { ok: false, reason: "aborted" }
        : await this.#stepFailure(failure, turnId);
    } finally {
      reader.releaseLock();
    }

    try {
      const [step, responseMessages] = await Promise.all([
        result.finalStep,
        result.responseMessages,
      ]);
      const llmEndedAt = Date.now();
      const { finishReason, rawFinishReason, usage, toolCalls } = step;

      // The step did end, but a step the model ended with `error` has no calls
      // worth running and cannot be reported as a whole turn either.
      if (finishReason === "error") {
        const failure = streamError ?? new Error("The model stream failed.");

        // Record failed attempt as a Trace Span without writing `step.settle`,
        // so failed attempts stay visible in Trace while keeping model history clean.
        await llmSpan?.end({
          status: "error",
          endedAt: llmEndedAt,
          usage: usageFromLanguageModel(step.usage),
          errorCode: errorCodeOf(failure),
          errorText: getErrorMessage(failure),
          ...(streamedOutputBytes > 0
            ? { outputBytes: streamedOutputBytes }
            : {}),
        });

        await context.controller?.write({
          stepId,
          turnId,
          type: "step.finish",
          createdAt: llmEndedAt,
          usage: step.usage,
          finishReason: step.finishReason,
          rawFinishReason: step.rawFinishReason,
          providerMetadata: step.providerMetadata,
          status: "error",
          error: failure,
          metadata: { performance: step.performance },
        });

        return await this.#stepFailure(failure, turnId);
      }

      const ttftMs =
        typeof step.performance?.timeToFirstOutputMs === "number"
          ? Math.max(0, Math.round(step.performance.timeToFirstOutputMs))
          : firstOutputAt !== undefined
            ? Math.max(0, firstOutputAt - llmStartedAt)
            : undefined;
      const outTokens = usage?.outputTokens ?? 0;
      const outRate = step.performance?.outputTokensPerSecond;
      const tpotMs =
        typeof outRate === "number" && Number.isFinite(outRate) && outRate > 0
          ? 1000 / outRate
          : outTokens > 0 && firstOutputAt !== undefined
            ? Math.max(0, llmEndedAt - firstOutputAt) / outTokens
            : undefined;

      await llmSpan?.end({
        status: "done",
        endedAt: llmEndedAt,
        ...(ttftMs === undefined ? {} : { ttftMs }),
        ...(tpotMs === undefined ? {} : { tpotMs }),
        usage: usageFromLanguageModel(usage),
        contextTokens: totalTokensOf(usage),
        ...(streamedOutputBytes > 0
          ? { outputBytes: streamedOutputBytes }
          : {}),
        attrs: {
          finishReason,
          toolCallCount: toolCalls.length,
        },
      });

      // The calls this loop owns. A provider-executed call arrives with its
      // result already attached, and one the model got wrong is the SDK's to
      // report: it emits a `tool.error` of its own for those, but no matching
      // tool message, which is why they can never count as answered below.
      const clientToolCalls = toolCalls.filter(
        (call) => call.providerExecuted !== true
      );

      const execution = await executeToolCalls({
        tools,
        toolCalls: clientToolCalls.filter((call) => call.invalid !== true),
        sessionId,
        turnId,
        stepId,
        messages,
        context,
        hooks,
        extensionApi,
        abortSignal: context.abortSignal,
        approvalPolicy: this.#deps.approvalPolicy(),
        decideToolApproval: (request) => this.#deps.decideToolApproval(request),
        resolveCallTarget: this.#deps.resolveCallTarget,
        write: (event) => context.controller?.write(event) ?? Promise.resolve(),
      });

      // A stop during the calls is the turn's ending, not a step's: the run
      // returns the way the reader loop's abort does, leaving the step pending
      // for `settle` to close. The events above have already been sent, so the
      // calls that did finish are on the reader's screen.
      if (context.abortSignal?.aborted) {
        return { ok: false, reason: "aborted" };
      }

      const executableToolCalls = clientToolCalls.filter(
        (call) => call.invalid !== true
      );
      const hadClientToolCalls = clientToolCalls.length > 0;
      const unresolvedToolCalls =
        !execution.awaitingApproval &&
        (executableToolCalls.length !== clientToolCalls.length ||
          execution.outcomes.length !== executableToolCalls.length);
      const toolCallsResolved =
        !execution.awaitingApproval &&
        hadClientToolCalls &&
        !unresolvedToolCalls;

      let interrupted:
        | { readonly reason: InterruptReason; readonly detail: string }
        | undefined = execution.outcomes.find(
        (outcome) => outcome.interrupt !== undefined
      )?.interrupt;
      if (!execution.awaitingApproval && interrupted === undefined) {
        const callById = new Map(
          executableToolCalls.map((call) => [call.toolCallId, call])
        );
        const observations: RunGuardToolObservation[] = toolCallsResolved
          ? execution.outcomes.map((outcome) => {
              const call = callById.get(outcome.toolCallId);
              return toRunGuardObservation(
                call?.toolName ?? "",
                call?.input,
                outcome
              );
            })
          : [];
        const decision = input.runGuard.onStep({
          usage: step.usage,
          toolCalls: observations,
        });
        if (decision.action === "nudge") {
          if (toolCallsResolved) {
            attachRunGuardNudge(
              session,
              execution.toolMessages,
              decision.message
            );
          }
        } else if (decision.action === "interrupt") {
          interrupted = {
            reason: decision.reason,
            detail: decision.detail,
          };
        }
      }

      await context.controller?.write({
        stepId,
        turnId,
        type: "step.finish",
        createdAt: Date.now(),
        usage: step.usage,
        // The SDK times only the tools it runs itself, and these are no longer
        // among them, so the durations come from the loop that ran them.
        finishReason: step.finishReason,
        rawFinishReason: step.rawFinishReason,
        providerMetadata: step.providerMetadata,
        status: "done",
        metadata: {
          performance: {
            ...step.performance,
            toolExecutionMs: {
              ...step.performance.toolExecutionMs,
              ...execution.toolExecutionMs,
            },
            ...(execution.toolWallTimeMs === undefined
              ? {}
              : { toolWallTimeMs: execution.toolWallTimeMs }),
          } as StepResultPerformance,
        },
      });

      // What the SDK feeds its own next step: the assistant message for this
      // step, then a tool message for whatever the loop executed.
      const promptMessageCount = messages.length;
      messages.push(...responseMessages, ...execution.toolMessages);
      session.noteStepUsage(usage, promptMessageCount);

      // The step ends here either way — everything it streamed is on the wire —
      // but a held step ends the turn with it: the model has no results to read
      // and the user still has the calls to answer, which is the next stream.
      if (execution.awaitingApproval) {
        return {
          ok: true,
          result: {
            messages,
            usage,
            finishReason,
            rawFinishReason,
            toolCallsResolved: false,
            hadClientToolCalls,
            unresolvedToolCalls: false,
            awaitingApproval: true,
          },
        };
      }

      return {
        ok: true,
        result: {
          messages,
          usage,
          finishReason,
          rawFinishReason,
          toolCallsResolved,
          hadClientToolCalls,
          unresolvedToolCalls,
          awaitingApproval: false,
          ...(interrupted === undefined ? {} : { interrupted }),
        },
      };
    } catch (error) {
      console.error(
        "agent#runStep stream final error.",
        context.abortSignal?.aborted,
        streamError,
        error
      );
      const failure = streamError ?? error;
      await llmSpan?.end({
        status: context.abortSignal?.aborted ? "canceled" : "error",
        errorCode: errorCodeOf(failure),
        errorText: getErrorMessage(failure),
      });
      // The stream can fail before any step is recorded, which rejects the two
      // promises above instead of ending the reader loop.
      return context.abortSignal?.aborted
        ? { ok: false, reason: "aborted" }
        : await this.#stepFailure(failure, turnId);
    }
  }

  async #stepFailure(error: unknown, turnId: string): Promise<StepOutcome> {
    const { context } = this.#deps;
    if (context.abortSignal?.aborted) {
      return { ok: false, reason: "aborted" };
    }

    if (await this.#deps.handleOverflow(error, turnId)) {
      // 压缩修好了历史，但这一步还是失败了：把这件事说清楚，而不是让错误
      // 文案去指挥人重试。要不要重试由回合循环按预算决定。
      return {
        ok: false,
        reason: "error",
        error: new Error(
          "The model's context window was exceeded. The history has been compacted."
        ),
        overflowRecovered: true,
      };
    }

    return { ok: false, reason: "error", error };
  }
}

function summarizeToolOutput(output: unknown): string | undefined {
  if (output === undefined) {
    return undefined;
  }
  if (typeof output === "string") {
    return output.slice(0, 200);
  }
  try {
    return JSON.stringify(output).slice(0, 200);
  } catch {
    return undefined;
  }
}

function extractStructuredErrorText(output: unknown): string | undefined {
  if (typeof output !== "object" || output === null) {
    return undefined;
  }
  const record = output as {
    code?: unknown;
    output?: unknown;
    metadata?: { exitCode?: unknown };
  };
  if (record.code === "error") {
    return typeof record.output === "string" && record.output.trim().length > 0
      ? record.output.slice(0, 200)
      : (summarizeToolOutput(output) ?? "tool error");
  }
  if (
    typeof record.metadata?.exitCode === "number" &&
    record.metadata.exitCode !== 0
  ) {
    const body =
      typeof record.output === "string" && record.output.trim().length > 0
        ? record.output.slice(0, 200)
        : "";
    return body.length > 0
      ? `exit ${record.metadata.exitCode}: ${body}`
      : `exit ${record.metadata.exitCode}`;
  }
  return undefined;
}

function toRunGuardObservation(
  toolName: string,
  input: unknown,
  outcome: {
    readonly type: "result" | "error" | "denied";
    readonly output?: unknown;
    readonly errorText?: string;
  }
): RunGuardToolObservation {
  const outputSummary = summarizeToolOutput(outcome.output);
  if (outcome.type === "result") {
    const structuredError = extractStructuredErrorText(outcome.output);
    if (structuredError !== undefined) {
      return {
        toolName,
        input,
        outcome: "error",
        errorText: structuredError,
        ...(outputSummary === undefined ? {} : { outputSummary }),
      };
    }
  }
  return {
    toolName,
    input,
    outcome: outcome.type,
    ...(outcome.errorText === undefined
      ? {}
      : { errorText: outcome.errorText }),
    ...(outputSummary === undefined ? {} : { outputSummary }),
  };
}

function attachRunGuardNudge(
  session: AgentSession,
  toolMessages: readonly ModelMessage[],
  message: string
): void {
  const toolMessage = toolMessages.findLast(
    (entry): entry is Extract<ModelMessage, { role: "tool" }> =>
      entry.role === "tool"
  );
  if (!toolMessage || toolMessage.content.length === 0) {
    return;
  }

  for (let i = toolMessage.content.length - 1; i >= 0; i -= 1) {
    const part = toolMessage.content[i];
    if (part && part.type === "tool-result") {
      part.output = appendModelContextToToolOutput(part.output, message);
      const found = findToolPartByToolCallId(session.turns, part.toolCallId);
      if (found) {
        found.part.modelContext = found.part.modelContext
          ? `${found.part.modelContext}\n\n${message}`
          : message;
      }
      return;
    }
  }
}
