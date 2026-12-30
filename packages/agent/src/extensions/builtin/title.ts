import {
  TITLE_PART_KIND,
  TITLE_PLUGIN_ID,
  automationRunSummary,
  isSystemStepSource,
} from "@workspace/agent-client";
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
import { usageFromLanguageModel } from "../../trace";
import type { TraceRecorder } from "../../trace";
import type { AgentToolSet } from "../../types";
import { generateStepId } from "../../utils/id-util";
import { Capabilities } from "../capabilities";
import type {
  ExtensionAPI,
  ExtensionOptions,
  ExtensionPartHandle,
  ExtensionStepHandle,
  ExtensionStreamAPI,
} from "../types";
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
  readonly stream: ExtensionStreamAPI;
  readonly hooks: HooksManager;
  readonly turns: () => readonly AgentTurn<AgentToolSet>[];
  readonly abortSignal: () => AbortSignal | undefined;
  /** The owning session's private directory, where request bodies are kept. */
  readonly sessionDir: string;
  /** The Approval Policy the run is acting under, read at the step. */
  readonly approvalPolicy: () => ApprovalPolicy;
  readonly trace: TraceRecorder | undefined;
}

/**
 * Generates short session titles in the background on `turn_created`.
 *
 * Emits an auxiliary `extension` step (`pluginId: "builtin.title"`,
 * `kind: "session-title"`) with a silent `AgentExtensionPart`, so usage and
 * request facts are recorded without polluting model history or the Step Chain.
 */
export class TitleExtension extends Extension {
  constructor(options?: ExtensionOptions) {
    super(options ?? { id: TITLE_PLUGIN_ID });
  }

  init(api: ExtensionAPI): void {
    const transcript = api.use(Capabilities.transcript);
    const abortSignal = api.use(Capabilities.abortSignal);
    const tasks = api.optional(Capabilities.tasks);
    const deps: TitleDeps = {
      model: api.use(Capabilities.model),
      store: api.use(Capabilities.store),
      stream: api.stream,
      hooks: api.use(Capabilities.hooks),
      turns: () => transcript.turns(),
      abortSignal,
      sessionDir: api.agent.sessionDir,
      approvalPolicy: api.use(Capabilities.approvalPolicy),
      trace: api.optional(Capabilities.trace),
    };

    api.on("turn_created", (event) => {
      const runSignal = deps.abortSignal();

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
    // An Automation session is titled again on each firing: its stored title
    // keeps the firing time, and the summary after it must follow the new run.
    const isAutomation = session?.kind === "automation";
    if (signal.aborted || (session?.title && !isAutomation)) {
      return;
    }

    // A step written by a system is not a person speaking, so it never titles a
    // session. An Automation session is the exception: every message it reads is
    // a system notice, and that notice holds the task of this run.
    const userTurn = deps
      .turns()
      .findLast(
        (turn) =>
          turn.type === "user" &&
          (isAutomation ||
            !turn.content.some((step) => isSystemStepSource(step.source)))
      );
    if (!userTurn) {
      return;
    }

    const stepId = generateStepId();
    const stepEvent: StepStartEvent = {
      sessionId,
      turnId,
      stepId,
      stepType: "extension",
      model,
    };
    let status: StepEndEvent["status"] = "error";
    let stepError: unknown;
    let extStep: ExtensionStepHandle | undefined;
    let titlePart: ExtensionPartHandle | undefined;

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

      extStep = await deps.stream.beginStep({
        turnId,
        stepId,
        kind: TITLE_PART_KIND,
        request,
      });

      titlePart = await extStep.openPart({
        kind: TITLE_PART_KIND,
        version: 1,
        visibility: "silent",
        onInterrupt: "retract",
        data: {},
      });

      if (signal.aborted) {
        return;
      }

      const titleSpan = deps.trace?.startSpan({
        parentSpanId: deps.trace.runSpanId,
        turnId,
        stepId,
        kind: "sidecar.title",
        name: stepModel.modelId,
        providerId: stepModel.providerId,
        modelId: stepModel.modelId,
        summary: "Session title generation",
      });
      let generated: Awaited<ReturnType<typeof deps.model.generateText>>;
      try {
        generated = await deps.model.generateText(stepModel, {
          system: TITLE_PROMPT,
          prompt: textOfUserTurn(userTurn),
          // The title is background work; a stopped run has no reason to finish it.
          abortSignal: signal,
        });
      } catch (error) {
        await titleSpan?.end({
          status: signal.aborted ? "canceled" : "error",
          errorText: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
      if (signal.aborted) {
        await titleSpan?.end({ status: "canceled" });
        return;
      }

      const title = isAutomation
        ? automationRunSummary(
            session?.title ?? "",
            sessionTitle(generated.text)
          )
        : sessionTitle(generated.text);

      await titleSpan?.end({
        status: "done",
        usage: usageFromLanguageModel(generated.usage),
        summary: title,
      });

      await deps.store.updateSessionById(sessionId, title);

      await titlePart.end({ data: { title } });

      await extStep.finish({
        usage: generated.usage,
        ...(generated.finishReason === undefined
          ? {}
          : { finishReason: generated.finishReason }),
        ...(generated.rawFinishReason === undefined
          ? {}
          : { rawFinishReason: generated.rawFinishReason }),
        ...(generated.providerMetadata === undefined
          ? {}
          : { providerMetadata: generated.providerMetadata }),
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
      stepError = error;
      if (!signal.aborted) {
        logger.warn("[agent] failed to generate session title", error);
      }
    } finally {
      if (status !== "done") {
        try {
          await titlePart?.retract();
          if (!signal.aborted) {
            await extStep?.finish({ status: "error", error: stepError });
          }
        } catch (cleanupError) {
          logger.warn(
            "[agent] failed to close unfinished title extension step",
            cleanupError
          );
        }
        if (!signal.aborted) {
          await deps.hooks.emit(
            "step_end",
            { ...stepEvent, status: "error" },
            NO_HOOK_CONTEXT
          );
        }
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
