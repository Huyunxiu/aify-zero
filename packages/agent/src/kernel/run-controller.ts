import { isAgentTextPart } from "@workspace/agent-client";
import type {
  AgentCompactionTurn,
  ApprovalPolicy,
  AgentStreamEvent,
  AgentTurn,
  AgentTurnStatus,
  AgentUserTurn,
  CompactionRecord,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { logger } from "@workspace/shared/logger";

import type { AgentContext } from "../agent-context";
import type { AgentSession } from "../agent-session";
import { CompactionError, compactHistory } from "../compaction/compact";
import { compactionRecordOf } from "../compaction/marker";
import { SUMMARIZATION_SYSTEM_PROMPT } from "../compaction/prompt";
import { planManualCompaction } from "../compaction/select";
import type { ExtensionManager } from "../extensions/manager";
import type {
  HookContext,
  HooksManager,
  RuntimeSettings,
  StepStartEvent,
} from "../hooks-manager";
import { applyRuntimeSettingsPatches } from "../hooks-manager";
import { buildStepRequest } from "../requests/store";
import type { AgentStore, SessionEndStatus, TurnWrite } from "../storage";
import type { AgentToolSet } from "../types";
import {
  generateEventId,
  generateStepId,
  generateTurnId,
} from "../utils/id-util";
import type { CompactionController } from "./compaction-controller";
import type {
  AgentStreamOptions,
  AgentStreamSignal,
  InboxClaim,
} from "./run-types";
import { NothingToCompactError } from "./run-types";
import { resolveFrozenSessionStartContext } from "./session-start-hook";
import type { TranscriptJournal } from "./transcript-journal";
import type { TurnRunner } from "./turn-runner";
import { ZERO_USAGE } from "./usage";
import {
  applyUserPromptHook,
  extractUserTurnText,
  writeDeniedAssistantStep,
} from "./user-prompt-hook";

/** 一条 user 回合的写入形状；父链由调用方或 store 赋值。 */
function userTurnWrite(
  sessionId: string,
  turn: AgentUserTurn,
  parentId?: string | null
): TurnWrite {
  return {
    id: turn.id,
    sessionId,
    type: "user",
    metadata: {},
    ...(parentId === undefined ? {} : { parentId }),
    content: turn,
    createdAt: new Date(),
  };
}

function extractAssistantReplyText(
  turn: AgentTurn<AgentToolSet> | undefined
): string {
  if (!turn || turn.type !== "assistant") {
    return "";
  }
  const texts: string[] = [];
  for (const step of turn.content) {
    if (step.type !== "assistant" || step.status === "error") {
      continue;
    }
    for (const part of step.content) {
      if (isAgentTextPart(part) && part.text.length > 0) {
        texts.push(part.text);
      }
    }
  }
  return texts.join("\n");
}

function latestCompactionEpochKey(
  turns: readonly AgentTurn<AgentToolSet>[]
): string {
  let latest: CompactionRecord | undefined;
  for (const turn of turns) {
    for (const step of turn.content) {
      if (step.type === "compaction") {
        const record = compactionRecordOf(step);
        if (record) {
          latest = record;
        }
      }
    }
  }
  return latest ? String(latest.createdAt) : "";
}

// A session row borrows the ending the turn already recorded — `aborted` is the
// turn's word for a stop, `canceled` is the session's. `streaming` is listed
// only so this stays exhaustive over `AgentTurnStatus`; a turn is never read
// here before its finish.
//
// The session's `done` is not the turn's `done` flattened out: it also says the
// user has not looked yet, which is what the sidebar draws. Reading the session
// is what clears it back to `idle`.
const TURN_END_TO_SESSION_STATUS = {
  done: "done",
  wait_review: "wait_review",
  interrupted: "interrupted",
  aborted: "canceled",
  error: "error",
  streaming: "error",
} as const satisfies Record<AgentTurnStatus["status"], SessionEndStatus>;

export interface RunControllerDeps {
  name: string;
  sessionId: string;
  session: AgentSession;
  context: AgentContext;
  store: AgentStore;
  hooks: HooksManager;
  extensionApi: HookContext;
  extensions: ExtensionManager;
  turnRunner: TurnRunner;
  compaction: CompactionController;
  journal: TranscriptJournal;
  /** Agent 上的基础系统提示；扩展片段会追加在它后面。 */
  baseInstructions(): string | undefined;
  /** The Approval Policy the run is acting under, read at the step. */
  approvalPolicy(): ApprovalPolicy;
}

/**
 * 一次运行的生命周期。
 *
 * 它决定流什么时候开、什么时候关，`onFinish` 和关闭的先后，以及运行锁。
 * turn 内部的循环在 {@link TurnRunner}，压缩策略在
 * {@link CompactionController}，落库在 {@link TranscriptJournal}。
 */
export class RunController {
  readonly #deps: RunControllerDeps;
  #running = false;
  #streamId?: string;
  #streamKind?: AgentStreamSignal["type"];
  /** 本 turn 拼接好的系统提示；turn 开始前算一次，turn 内保持稳定。 */
  #instructions?: string;

  constructor(deps: RunControllerDeps) {
    this.#deps = deps;
  }

  get streamId(): string | undefined {
    return this.#streamId;
  }

  /**
   * 正在运行的流类型；空闲或结束时为 undefined。
   *
   * 服务端用它判断 steering 是否可用：只有普通回合还有下一步可以接收引导
   * 消息，手工压缩没有。
   */
  get streamKind(): AgentStreamSignal["type"] | undefined {
    return this.#running ? this.#streamKind : undefined;
  }

  /** turn / step 的默认运行时设置；hook 补丁在这个对象上合并。 */
  runtimeSettings(): RuntimeSettings {
    return {
      model: this.#deps.context.model,
      instructions: this.#instructions ?? "",
    };
  }

  /** 当前 turn 拼好的系统提示；压缩估算固定开销时读它。 */
  instructions(): string {
    return this.#instructions ?? "";
  }

  async stream(
    options: AgentStreamOptions
  ): Promise<ReadableStream<AgentStreamEvent<AgentToolSet>>> {
    if (this.#running) {
      throw new Error("agent is already running");
    }
    this.#running = true;
    this.#streamId = options.streamId;
    this.#streamKind = options.signal.type;
    try {
      return await this.#startStream(options);
    } catch (error) {
      // turn 还没交给后台任务就失败了，把锁还回去。
      this.#running = false;
      throw error;
    }
  }

  async #startStream(options: AgentStreamOptions) {
    if (options.signal.type === "compaction") {
      return await this.#startCompactionStream(options);
    }
    return await this.#startTurnStream(options);
  }

  /**
   * 把这次运行领走的待办项写成 user 回合。
   *
   * 配对是显式的：每条待办项自带它要变成的回合，不靠数组位置对齐。父链由
   * store 按真正领到的那几条重算，所以这里不传 parentId。
   */
  async #claimInboxTurns(
    history: readonly AgentTurn<AgentToolSet>[],
    claims: readonly InboxClaim[]
  ): Promise<readonly string[]> {
    return await this.#deps.store.saveClaimedTurns({
      sessionId: this.#deps.sessionId,
      parentTurnId: history.at(-1)?.id ?? null,
      claims: claims.map((claim) => ({
        inboxId: claim.inboxId,
        turn: userTurnWrite(this.#deps.sessionId, claim.turn),
      })),
      head: true,
    });
  }

  /**
   * Builds the stream a run produces into, with the writes the run needs.
   *
   * `start` runs synchronously when the stream is constructed, so `write` is
   * usable as soon as this returns. Every write also feeds the turn assembler
   * when there is one; the compaction run and the turn run both report through
   * the same channel, which is what lets one reader follow either.
   */
  #createEventStream({
    persistSteps = false,
  }: { persistSteps?: boolean } = {}): {
    stream: ReadableStream<AgentStreamEvent<AgentToolSet>>;
    write: (event: AgentStreamEvent<AgentToolSet>) => Promise<void>;
    close: () => void;
    fail: (error: unknown) => void;
  } {
    let controller!: ReadableStreamDefaultController<
      AgentStreamEvent<AgentToolSet>
    >;

    const stream = new ReadableStream<AgentStreamEvent<AgentToolSet>>({
      start(controllerArg) {
        controller = controllerArg;
      },
    });

    // A background task can still report after the run ended. Its facts must
    // settle in storage, but a closed stream has no reader to enqueue to.
    let streamClosed = false;

    return {
      stream,
      write: async (event) => {
        try {
          await this.#deps.session.assembler?.push(event);
          if (persistSteps) {
            await this.#deps.journal.noteStep(event);
          }
        } catch {
          // suppress errors when the assembler or the journal rejects a fact
          return;
        }

        if (streamClosed) {
          return;
        }

        try {
          controller.enqueue(event);
        } catch {
          // suppress errors when the stream has been closed
        }
      },
      close: () => {
        streamClosed = true;
        try {
          controller.close();
        } catch {
          // suppress errors when the stream has been closed
        }
      },
      fail: (error) => {
        streamClosed = true;
        try {
          controller.error(error);
        } catch {
          // suppress errors when the stream has been closed
        }
      },
    };
  }

  async #startTurnStream({
    turns: baseTurns,
    claims = [],
    model,
    onFinish,
    onClaimed,
  }: AgentStreamOptions) {
    const {
      session,
      context,
      store,
      hooks,
      extensionApi,
      extensions,
      turnRunner,
    } = this.#deps;
    // 领取最先做，因为它决定这次运行读到什么。被取消的待办项不进入模型
    // 历史，记录和上下文因此不会分叉。
    const written =
      claims.length > 0 ? await this.#claimInboxTurns(baseTurns, claims) : [];
    if (claims.length > 0) {
      onClaimed?.(written);
    }

    const surviving = new Set(written);
    const turns = [
      ...baseTurns,
      ...claims
        .filter((claim) => surviving.has(claim.turn.id))
        .map((claim) => claim.turn),
    ];

    context.model = model;
    session.turns = turns;
    // 提示片段在 turn 开始时拼一次：同一 turn 的每一步看到同一份提示词，
    // 扩展在 turn 中途改数据也不会让后续步骤的缓存失效。
    this.#instructions = extensions.renderInstructions(
      this.#deps.baseInstructions() ?? ""
    );

    const mostRecentTurn = turns.at(-1);
    if (!mostRecentTurn) {
      throw new Error("no message.");
    }
    const startedFromUserTurn =
      claims.length > 0 || mostRecentTurn.type === "user";

    // turn_start 的返回值可以覆盖这个 turn 的模型和系统提示。用
    // emitAsyncHooks 收集全部补丁：emit 只留最后一个返回值，会丢掉前面
    // 扩展的贡献。
    const runtime = applyRuntimeSettingsPatches(
      this.runtimeSettings(),
      await hooks.emitAsyncHooks(
        "turn_start",
        {
          sessionId: this.#deps.sessionId,
          name: this.#deps.name,
          projectDirs: context.projectDirs,
          sessionDir: context.sessionDir,
          model: context.model,
        },
        extensionApi
      )
    );
    context.model = runtime.model;
    this.#instructions = runtime.instructions;

    const sessionRow = await store.getSessionById(this.#deps.sessionId);
    if (!sessionRow) {
      // The title stays empty until the AI-generated one lands; the UI
      // renders a localized placeholder for empty titles, so no hardcoded
      // (language-specific) default is stored here.
      await store.saveSession({
        id: this.#deps.sessionId,
        title: "",
        metadata: {},
        ...(context.botId === undefined ? {} : { botId: context.botId }),
        projectId: context.projectId,
        ...(context.computerId === undefined
          ? {}
          : { computerId: context.computerId }),
      });
    }

    const originalTurns = turns;
    let lastTurnId = turns.at(-2)?.id;

    // Run `UserPromptSubmit` on newly submitted real Operator user turns only
    // (excluding Timer, Completion Notice, and other system-originated steps).
    const newUserTurns: AgentUserTurn[] =
      claims.length > 0
        ? claims
            .filter((claim) => surviving.has(claim.turn.id))
            .map((claim) => claim.turn)
        : mostRecentTurn.type === "user"
          ? [mostRecentTurn]
          : [];

    let promptDeniedReason: string | undefined;
    for (const userTurn of newUserTurns) {
      const promptOutcome = await applyUserPromptHook({
        hooks,
        extensionApi,
        store,
        sessionId: this.#deps.sessionId,
        context,
        approvalPolicy: this.#deps.approvalPolicy(),
        userTurn,
        persistTurn: claims.length > 0,
      });
      if (promptOutcome.deniedReason !== undefined) {
        promptDeniedReason = promptOutcome.deniedReason;
        break;
      }
    }

    const sessionStartContext = await resolveFrozenSessionStartContext({
      store,
      hooks,
      context,
      extensionApi,
      sessionId: this.#deps.sessionId,
      approvalPolicy: this.#deps.approvalPolicy(),
      epochKey: latestCompactionEpochKey(originalTurns),
    });

    if (claims.length > 0) {
      // 父链和 head 由 store 按真正领到的那几条重算。
      lastTurnId = written.at(-1);
    } else if (mostRecentTurn.type === "user") {
      // 没有收件行的调用方（测试、宿主自己的回合）仍然直接写一条。
      await store.saveTurn(
        userTurnWrite(this.#deps.sessionId, mostRecentTurn, lastTurnId),
        { head: true }
      );
      lastTurnId = mostRecentTurn.id;
    } else if (
      mostRecentTurn.type === "assistant" &&
      mostRecentTurn.status !== "wait_review"
    ) {
      // Continuing from a settled assistant turn (such as `interrupted`) opens
      // a new assistant turn, so it must chain onto that turn instead of
      // reusing its parent and detaching it from the active branch.
      lastTurnId = mostRecentTurn.id;
    }

    const { stream, write, close, fail } = this.#createEventStream({
      persistSteps: true,
    });

    // Started, not awaited: the turn runs as a producer into `stream` while the
    // caller begins reading it. Awaiting here would run the whole turn to
    // completion first — the stream's queue never blocks, so every chunk would
    // sit buffered until the last one had already been produced.
    void (async () => {
      // Anything else that ends the turn — a throw out of the turn runner, a
      // turn that never produced a record — is a failure the session should show.
      let outcome: SessionEndStatus = "error";
      // 交给调用方的落定回合：宿主靠它判断这一次运行说没说话。
      let endingTurn: AgentTurn<AgentToolSet> | undefined;
      let promptDenied = promptDeniedReason !== undefined;
      let streamError: unknown;
      let hasStreamError = false;
      const { trace } = context;
      trace?.beginRootRun(this.#streamId ?? "run");
      const runSpan = trace?.startSpan({
        parentSpanId: trace.rootParentSpanId,
        runId: this.#streamId ?? null,
        turnId: null,
        stepId: null,
        kind: context.isSubagent ? "activity.subagent" : "run",
        name: this.#deps.name,
        entityKind: context.isSubagent ? "subagent" : "run",
        entityId: context.isSubagent
          ? this.#deps.sessionId
          : (this.#streamId ?? this.#deps.sessionId),
      });
      if (trace && runSpan) {
        trace.runSpanId = runSpan.spanId;
      }

      try {
        context.controller = {
          write,
          close,
          error: fail,
        };

        const turnId = await session.startTurn({
          turns: originalTurns,
          ...(sessionStartContext === undefined ? {} : { sessionStartContext }),
        });

        if (promptDeniedReason !== undefined) {
          const startedAt = Date.now();
          await this.#deps.journal.beginTurn({
            turnId,
            type: "assistant",
            parentId: lastTurnId,
            startedAt,
          });
          await write({
            type: "turn.start",
            turnId,
            turnType: "assistant",
            createdAt: startedAt,
          });
          await writeDeniedAssistantStep({
            turnId,
            reason: promptDeniedReason,
            model: context.model,
            approvalPolicy: this.#deps.approvalPolicy(),
            write,
            startedAt,
          });
          await write({
            type: "turn.finish",
            turnId,
            status: "done",
            createdAt: Date.now(),
          });
          const settled = await this.#deps.journal.settleTurn({
            turnId,
            status: { status: "done" },
            parentId: lastTurnId,
            settledTurnIds: new Set(),
          });
          session.finishTurn({ turn: settled });
          outcome = "done";
          endingTurn = settled;
        } else {
          const turn = await turnRunner.run({
            turnType: "assistant",
            turnId,
            parentId: lastTurnId,
            startedFromUserTurn,
            onPromptDenied: () => {
              promptDenied = true;
            },
          });

          session.finishTurn({ turn });

          if (turn) {
            outcome = TURN_END_TO_SESSION_STATUS[turn.status];
            endingTurn = turn;
          }
        }
      } catch (error) {
        // Defer erroring the stream until `onFinish` finishes persisting the
        // settled status and Outbox row so visible clients reacting to `run.end`
        // do not race `markSessionRead` ahead of persistence (ADR-0020).
        streamError = error;
        hasStreamError = true;
      } finally {
        // 先 settle 再关流：读者读到结尾时，会话行和 activeStreamId 已经一致。
        // 这和手工压缩的收尾顺序相同，`whenFinished` 因此不会早于落定。
        try {
          const lastUserTurn = session.turns.findLast(
            (turn): turn is AgentUserTurn =>
              turn.type === "user" && turn.content.length > 0
          );
          await hooks.emit(
            "turn_end",
            {
              sessionId: this.#deps.sessionId,
              ...(promptDenied ? {} : { status: outcome }),
              ...(lastUserTurn === undefined
                ? {}
                : { userText: extractUserTurnText(lastUserTurn) }),
              assistantText: extractAssistantReplyText(endingTurn),
            },
            extensionApi
          );
          await onFinish(outcome, endingTurn);
        } catch (error) {
          logger.warn("[agent] failed to settle the turn", error);
        } finally {
          await runSpan?.end({
            status:
              outcome === "error"
                ? "error"
                : outcome === "canceled"
                  ? "canceled"
                  : outcome === "interrupted"
                    ? "interrupted"
                    : "done",
            ...(hasStreamError
              ? { errorText: getErrorMessage(streamError) }
              : {}),
          });
          if (trace) {
            trace.runSpanId = null;
          }
          this.#running = false;
          if (hasStreamError) {
            fail(streamError);
          } else {
            close();
          }
        }
      }
    })();

    return stream;
  }

  /**
   * Runs a manual compaction as a stream of its own.
   *
   * It is the same producer/consumer shape as a turn: the caller gets a stream
   * back at once, the summary runs in the background, and the marker is written
   * before the stream closes — so a reader that reaches the end can fetch the
   * branch and find it. The plan is made before the stream exists, which is what
   * lets a caller answer "nothing to compact" synchronously and keep the lock
   * until the run has actually started.
   *
   * The turn the stream reports is an independent `compaction` turn. It is
   * always appended and becomes the active head; `recent` records its cut
   * point in the record instead of splicing itself into the middle of the
   * branch, so the stored turn list stays linear.
   */
  async #startCompactionStream(options: AgentStreamOptions) {
    const { turns, model, signal, onFinish } = options;
    if (signal.type !== "compaction") {
      throw new Error("not a compaction signal");
    }

    const { session, context, store, hooks, extensionApi, compaction } =
      this.#deps;
    context.model = model;
    await session.loadTurns({ turns });

    const policy = compaction.policy();
    const plan = planManualCompaction(turns, session.projected, policy);
    if (!plan?.parentTurnId) {
      throw new NothingToCompactError();
    }

    const turnId = generateTurnId();
    const stepId = generateStepId();
    const compactionId = generateEventId();
    const startedAt = Date.now();
    const { stream, write, close, fail } = this.#createEventStream();
    context.controller = { write, close, error: fail };

    void (async () => {
      let outcome: SessionEndStatus = "error";
      const stepEvent: StepStartEvent = {
        sessionId: this.#deps.sessionId,
        turnId,
        stepId,
        stepType: "compaction",
        model,
      };

      try {
        // 标记先以 streaming 出现，长摘要期间读者能看到它在进行；失败时
        // compaction.error 会把这个 part（以及只为它存在的 step）撤回。
        await write({
          type: "turn.start",
          turnId,
          turnType: "compaction",
          createdAt: startedAt,
        });
        const stepStart = await hooks.emitAsyncHooks(
          "step_start",
          stepEvent,
          extensionApi
        );
        const { model: stepModelId } = applyRuntimeSettingsPatches(
          { model, instructions: "" },
          stepStart
        );
        stepEvent.model = stepModelId;
        const request = await buildStepRequest({
          sessionDir: this.#deps.context.sessionDir,
          model: stepModelId,
          approvalPolicy: this.#deps.approvalPolicy(),
          instructions: SUMMARIZATION_SYSTEM_PROMPT,
          sections: [],
          tools: {},
        });
        await write({
          type: "step.start",
          stepId,
          turnId,
          stepType: "compaction",
          request,
          createdAt: startedAt,
        });
        await write({
          type: "compaction.start",
          id: compactionId,
          trigger: signal.trigger,
          turnId,
          stepId,
          createdAt: startedAt,
        });
        await hooks.emit(
          "pre_compact",
          { sessionId: this.#deps.sessionId, trigger: signal.trigger },
          extensionApi
        );

        const result = await compactHistory({
          projected: session.projected,
          policy,
          trigger: signal.trigger,
          modelId: stepModelId.modelId,
          summarize: compaction.summarize(stepModelId),
          region: plan.region,
          signal: context.abortSignal,
        });
        if (!result) {
          throw new CompactionError("compaction produced no record");
        }

        // 手工压缩的 part 与记录共用一个 id：时间线上的这个标记只有一个身份。
        // 切点写进记录，压缩 turn 本身只做线性追加。
        const record: CompactionRecord = {
          ...result.record,
          id: compactionId,
          ...(plan.retainedFromTurnId
            ? { retainedFromTurnId: plan.retainedFromTurnId }
            : {}),
        };
        const completedAt = Date.now();

        const turn: AgentCompactionTurn = {
          id: turnId,
          type: "compaction",
          createdAt: startedAt,
          completedAt,
          status: "done",
          content: [
            {
              id: stepId,
              type: "compaction",
              createdAt: startedAt,
              completedAt,
              status: "done",
              request,
              content: [
                {
                  type: "compaction",
                  id: compactionId,
                  state: "done",
                  createdAt: startedAt,
                  completedAt,
                  record,
                },
              ],
            },
          ],
        };

        await write({
          type: "compaction.end",
          id: compactionId,
          turnId,
          stepId,
          record,
          createdAt: completedAt,
        });
        await write({
          stepId,
          turnId,
          type: "step.finish",
          createdAt: completedAt,
          usage: ZERO_USAGE,
          finishReason: "stop",
          rawFinishReason: "stop",
          providerMetadata: undefined,
          status: "done",
        });
        await write({
          turnId,
          type: "turn.finish",
          createdAt: completedAt,
          usage: ZERO_USAGE,
          status: "done",
        });

        await store.saveTurn(
          {
            id: turn.id,
            sessionId: this.#deps.sessionId,
            type: "compaction",
            metadata: {},
            content: turn,
            parentId: plan.parentTurnId,
            createdAt: new Date(turn.createdAt),
          },
          { head: true }
        );

        await hooks.emit(
          "post_compact",
          { sessionId: this.#deps.sessionId, record },
          extensionApi
        );
        outcome = "done";
      } catch (error) {
        outcome = context.abortSignal?.aborted ? "canceled" : "error";
        // 历史没有改，标记也不该留下：撤回到 start 之前的样子。
        await write({
          type: "compaction.error",
          id: compactionId,
          error: getErrorMessage(error),
          createdAt: Date.now(),
        });
      } finally {
        try {
          await hooks.emit(
            "step_end",
            {
              ...stepEvent,
              status: outcome === "canceled" ? "aborted" : outcome,
              ...(outcome === "done"
                ? { usage: ZERO_USAGE, finishReason: "stop" }
                : {}),
            },
            extensionApi
          );
          // 先落定会话行再关流：读者读到结尾时，branch 和 activeStreamId
          // 都已经是一致的。
          await onFinish(outcome);
        } catch (error) {
          logger.warn("[agent] failed to settle the compaction", error);
        } finally {
          this.#running = false;
          close();
        }
      }
    })();

    return stream;
  }
}
