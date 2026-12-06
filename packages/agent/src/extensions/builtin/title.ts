import { isSystemStepSource } from "@workspace/agent-client";
import type { AgentTurn, ApprovalPolicy } from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { StepResultPerformance } from "ai";

import type {
  HookContext,
  HooksManager,
  StepEndEvent,
  StepStartEvent,
  TurnCreatedEvent,
} from "../../hooks-manager";
import { applyRuntimeSettingsPatches } from "../../hooks-manager";
import type { ModelGateway } from "../../kernel/model-gateway";
import { buildStepRequest } from "../../requests/store";
import type { AgentStore } from "../../storage";
import type { AgentToolSet } from "../../types";
import { generateEventId, generateStepId } from "../../utils/id-util";
import { Capabilities } from "../capabilities";
import type { EventWriter } from "../capabilities";
import type { ExtensionAPI } from "../types";
import { Extension } from "../types";

/** The most characters a session title may hold. */
const MAX_TITLE_LENGTH = 30;

export const TITLE_PROMPT = `Generate a very short session title based on the user's message.
Rules:
- Maximum ${MAX_TITLE_LENGTH} characters
- No quotes, colons, hashtags, or markdown
- Just the topic/intent, not a full sentence
- If the message is a greeting like "hi" or "hello", respond with just "New conversation"
- Be concise: "Weather in NYC" not "User asking about the weather in New York City"`;

/** Counts what a reader calls one character, so an emoji is not cut in half. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * The title the session stores, from whatever the model wrote.
 *
 * The prompt asks for one short line, but a prompt is not a check: a model that
 * answers with a paragraph would otherwise become the title. Whitespace is
 * folded into single spaces, and the text is cut at the limit on a character
 * boundary.
 */
export function sessionTitle(text: string): string {
  const folded = text.replace(/\s+/gu, " ").trim();
  const characters = [...GRAPHEMES.segment(folded)].map(
    ({ segment }) => segment
  );

  return characters.slice(0, MAX_TITLE_LENGTH).join("").trimEnd();
}

/** hook 处理器拿不到宿主上下文，这里给一个空实现。 */
const NO_HOOK_CONTEXT: HookContext = {};

interface TitleDeps {
  readonly model: ModelGateway;
  readonly store: AgentStore;
  readonly events: EventWriter;
  readonly hooks: HooksManager;
  readonly turns: () => readonly AgentTurn<AgentToolSet>[];
  readonly abortSignal: () => AbortSignal | undefined;
  /** The owning session's private directory, where request bodies are kept. */
  readonly sessionDir: string;
  /** The Approval Policy the run is acting under, read at the step. */
  readonly approvalPolicy: () => ApprovalPolicy;
}

/**
 * 会话标题的生成。
 *
 * 它在 `turn_created` 时启动一次后台生成：标题是会话的元数据，不参与回合
 * 结束，所以调用方不等待它，失败也只记日志。已命名的会话（子会话带着
 * description 创建）直接跳过。
 *
 * 生成的每一步都走协议事件（`step.start` / `session.title.*` / `step.finish`），
 * 这样标题出现在流里，装配器和刷新后的界面都能重建它。
 */
export class TitleExtension extends Extension {
  init(api: ExtensionAPI): void {
    const transcript = api.use(Capabilities.transcript);
    const abortSignal = api.use(Capabilities.abortSignal);
    const tasks = api.optional(Capabilities.tasks);
    const deps: TitleDeps = {
      model: api.use(Capabilities.model),
      store: api.use(Capabilities.store),
      events: api.use(Capabilities.events),
      hooks: api.use(Capabilities.hooks),
      turns: () => transcript.turns(),
      abortSignal,
      sessionDir: api.agent.sessionDir,
      approvalPolicy: api.use(Capabilities.approvalPolicy),
    };

    api.on("turn_created", (event) => {
      const runSignal = deps.abortSignal();

      // The task holds this assembly while it runs, so the hooks and the model
      // port stay alive after the run that started it ends. A minimal test stub
      // has no tracker, and the work still starts in the background.
      if (tasks === undefined) {
        void this.#generate(
          deps,
          event,
          runSignal ?? new AbortController().signal
        );
        return;
      }

      void tasks.spawn(
        "session-title",
        (signal) => this.#generate(deps, event, signal),
        runSignal === undefined ? undefined : { signal: runSignal }
      );
    });
  }

  async #generate(
    deps: TitleDeps,
    event: TurnCreatedEvent,
    signal: AbortSignal
  ): Promise<void> {
    const { sessionId, turnId, model } = event;

    const session = await deps.store.getSessionById(sessionId);
    if (signal.aborted || session?.title) {
      return;
    }

    // 系统写进来的步骤不是用户说的话，不能拿来给会话起标题。
    const userTurn = deps
      .turns()
      .findLast(
        (turn) =>
          turn.type === "user" &&
          !turn.content.some((step) => isSystemStepSource(step.source))
      );
    if (!userTurn) {
      return;
    }

    const stepId = generateStepId();
    const stepEvent: StepStartEvent = {
      sessionId,
      turnId,
      stepId,
      stepType: "session.title",
      model,
    };
    let status: StepEndEvent["status"] = "error";

    try {
      const stepStart = await deps.hooks.emitAsyncHooks(
        "step_start",
        stepEvent,
        NO_HOOK_CONTEXT
      );
      const { model: stepModel } = applyRuntimeSettingsPatches(
        { model, instructions: "" },
        stepStart
      );
      stepEvent.model = stepModel;
      const request = await buildStepRequest({
        sessionDir: deps.sessionDir,
        model: stepModel,
        approvalPolicy: deps.approvalPolicy(),
        instructions: TITLE_PROMPT,
        sections: [],
        tools: {},
      });

      await deps.events.write({
        type: "step.start",
        stepType: "session.title",
        request,
        turnId,
        stepId,
        createdAt: Date.now(),
      });

      const eventId = generateEventId();
      await deps.events.write({
        id: eventId,
        type: "session.title.start",
        turnId,
        stepId,
        createdAt: Date.now(),
      });

      if (signal.aborted) {
        return;
      }

      const generated = await deps.model.generateText(stepModel, {
        system: TITLE_PROMPT,
        prompt: textOfUserTurn(userTurn),
        // 标题是后台任务；回合被停时它没有理由继续跑。
        abortSignal: signal,
      });
      // A run that was stopped, or a session that was deleted, must not get a
      // title after the fact.
      if (signal.aborted) {
        return;
      }

      const title = sessionTitle(generated.text);

      await deps.store.updateSessionById(sessionId, title);

      await deps.events.write({
        id: eventId,
        type: "session.title.end",
        title,
        turnId,
        stepId,
        createdAt: Date.now(),
      });

      await deps.events.write({
        stepId,
        turnId,
        type: "step.finish",
        createdAt: Date.now(),
        usage: generated.usage,
        finishReason: generated.finishReason,
        rawFinishReason: generated.rawFinishReason,
        providerMetadata: generated.providerMetadata,
        status: "done",
        metadata: {
          performance: generated.performance as StepResultPerformance,
        },
      });

      status = "done";
      await deps.hooks.emit(
        "step_end",
        { ...stepEvent, status },
        NO_HOOK_CONTEXT
      );

      await deps.hooks.emit(
        "session_title_generated",
        { sessionId, title },
        NO_HOOK_CONTEXT
      );
    } catch (error) {
      // A cancelled task is not a failed title: the run or the session was
      // told to stop, and the abort is the answer.
      if (!signal.aborted) {
        logger.warn("[agent] failed to generate session title", error);
      }
    } finally {
      // After a cancellation no store or event write may land, so the step
      // hook stays quiet too.
      if (status !== "done" && !signal.aborted) {
        await deps.hooks.emit(
          "step_end",
          { ...stepEvent, status: "error" },
          NO_HOOK_CONTEXT
        );
      }
    }
  }
}

/** 一个用户 turn 里的纯文本；标题只需要这段。 */
function textOfUserTurn(turn: AgentTurn<AgentToolSet>): string {
  return turn.content
    .filter((step) => step.type === "user")
    .flatMap((step) => step.content.filter((entry) => entry.type === "text"))
    .map((part) => part.text)
    .join("");
}
