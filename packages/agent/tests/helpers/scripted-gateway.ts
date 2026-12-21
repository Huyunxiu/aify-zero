import type { ModelRef } from "@workspace/shared/model";
import type {
  FinishReason,
  InferGenerateOutput,
  LanguageModelUsage,
  ModelMessage,
  OutputInterface,
  StepResultPerformance,
  TextStreamPart,
  ToolSet,
  TypedToolCall,
} from "ai";

import type {
  GenerateTextRequest,
  GeneratedText,
  ModelGateway,
  StreamStepFinalStep,
  StreamStepRequest,
  StreamStepResult,
} from "../../src/kernel/model-gateway.js";

/**
 * The timing facts a scripted step reports.
 *
 * A step without timing states only its tool timings; fields that are absent
 * stay absent so the turn reports none.
 */
const performance = (
  overrides: Partial<StepResultPerformance> = {}
): StepResultPerformance =>
  ({
    toolExecutionMs: {},
    ...overrides,
  }) as StepResultPerformance;

export const usage = (inputTokens = 10): LanguageModelUsage => ({
  inputTokens,
  inputTokenDetails: {
    noCacheTokens: inputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  },
  outputTokens: 5,
  outputTokenDetails: { textTokens: 5, reasoningTokens: 0 },
  totalTokens: inputTokens + 5,
});

/**
 * One scripted step result.
 *
 * When `error` is set, the stream sends a text chunk and then an error chunk,
 * and the final step reports `finishReason: "error"`. A caller can pass its own
 * `chunks` to script a stream shape that the defaults do not cover.
 */
export const stepResult = (options: {
  text?: string;
  toolCalls?: readonly unknown[];
  responseMessages?: readonly unknown[];
  error?: unknown;
  usage?: LanguageModelUsage;
  /** Adds timing to the step; a step without it reports no performance. */
  performance?: Partial<StepResultPerformance>;
  /** Scripted stream chunks. The default stream sends only text or an error. */
  chunks?: readonly TextStreamPart<ToolSet>[];
  finishReason?: FinishReason;
  rawFinishReason?: string;
}): StreamStepResult => {
  const failed = options.error !== undefined;
  const finishReason = options.finishReason ?? (failed ? "error" : "stop");
  const rawFinishReason =
    options.rawFinishReason ?? (failed ? "error" : "stop");

  const stream = new ReadableStream<TextStreamPart<ToolSet>>({
    start(controller) {
      if (options.chunks !== undefined) {
        for (const chunk of options.chunks) {
          controller.enqueue(chunk);
        }
      } else if (failed) {
        controller.enqueue({ type: "text-start", id: "text-1" });
        controller.enqueue({
          type: "text-delta",
          id: "text-1",
          text: options.text ?? "",
        });
        controller.enqueue({ type: "error", error: options.error });
      }
      controller.close();
    },
  });

  const finalStep: StreamStepFinalStep = {
    finishReason,
    rawFinishReason,
    usage: options.usage ?? usage(),
    toolCalls: (options.toolCalls ?? []) as TypedToolCall<ToolSet>[],
    providerMetadata: undefined,
    performance: performance(options.performance),
  };

  const responseMessages = Promise.resolve(
    (failed
      ? []
      : (options.responseMessages ?? [
          {
            role: "assistant",
            content: [{ type: "text", text: options.text ?? "" }],
          },
        ])) as ModelMessage[]
  );

  return {
    stream,
    finalStep: Promise.resolve(finalStep),
    responseMessages,
  };
};

export interface ScriptedStreamCall {
  readonly request: StreamStepRequest;
}

export interface ScriptedGenerateCall {
  readonly ref: ModelRef;
  readonly request: GenerateTextRequest;
}

export interface ScriptedGatewayOptions {
  /** Answers `generateText`; a call with no responder rejects. */
  generateText?: (
    ref: ModelRef,
    request: GenerateTextRequest
  ) => Promise<GeneratedText<unknown>> | GeneratedText<unknown>;
}

export interface ScriptedGateway extends ModelGateway {
  /** Every `streamStep` call, with a shallow snapshot of the messages. */
  readonly streamCalls: ScriptedStreamCall[];
  readonly generateCalls: ScriptedGenerateCall[];
  /** Queue step results, or errors that the next call throws. */
  script(...steps: readonly (StreamStepResult | Error)[]): void;
  /** Make every call without a queued step throw this error. */
  alwaysThrow(error: Error): void;
}

/** An in-memory gateway for kernel tests. */
export const scriptedGateway = (
  options: ScriptedGatewayOptions = {}
): ScriptedGateway => {
  const steps: (StreamStepResult | Error)[] = [];
  let always: Error | undefined;

  const gateway: ScriptedGateway = {
    streamCalls: [],
    generateCalls: [],

    script(...newSteps) {
      steps.push(...newSteps);
    },

    alwaysThrow(error) {
      always = error;
    },

    streamStep(_ref, request): StreamStepResult {
      gateway.streamCalls.push({
        request: { ...request, messages: [...request.messages] },
      });

      const next = steps.shift() ?? always;
      if (next === undefined) {
        throw new Error("no scripted stream step remains");
      }
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },

    async generateText<OUTPUT extends OutputInterface = OutputInterface>(
      ref: ModelRef,
      request: GenerateTextRequest<OUTPUT>
    ): Promise<GeneratedText<InferGenerateOutput<OUTPUT>>> {
      gateway.generateCalls.push({ ref, request });
      if (options.generateText === undefined) {
        throw new Error("the scripted gateway has no generateText responder");
      }
      return (await options.generateText(ref, request)) as GeneratedText<
        InferGenerateOutput<OUTPUT>
      >;
    },
  };

  return gateway;
};
