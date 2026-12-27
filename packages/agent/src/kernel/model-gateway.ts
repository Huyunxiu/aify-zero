import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelProtocol, ModelRef } from "@workspace/shared/model";
import type {
  FinishReason,
  InferGenerateOutput,
  LanguageModelUsage,
  ModelMessage,
  OutputInterface,
  ProviderMetadata,
  StepResultPerformance,
  TextStreamPart,
  ToolSet,
  TypedToolCall,
} from "ai";

/**
 * One text generation result.
 *
 * `OUTPUT` is the parsed structured output. It defaults to `never`, so a call
 * without an output specification returns no structured output.
 */
export interface GeneratedText<OUTPUT = never> {
  readonly text: string;
  readonly usage: LanguageModelUsage;
  readonly finishReason: FinishReason;
  readonly rawFinishReason?: string;
  readonly providerMetadata?: ProviderMetadata;
  readonly performance?: unknown;
  /**
   * The output after the specification validated it. It is `undefined` when
   * no specification was given.
   */
  readonly output?: OUTPUT;
}

/**
 * One text generation request.
 *
 * `output` asks the provider for a schema-bound answer. The gateway parses and
 * validates the answer before it returns. A caller reads `GeneratedText.output`
 * and does not parse text itself.
 */
export interface GenerateTextRequest<
  OUTPUT extends OutputInterface = OutputInterface,
> {
  readonly prompt?: string;
  readonly messages?: readonly {
    readonly role: "user" | "assistant";
    readonly content: string;
  }[];
  readonly system?: string;
  readonly temperature?: number;
  readonly maxOutputTokens?: number;
  readonly abortSignal?: AbortSignal;
  readonly output?: OUTPUT;
}

/**
 * 一次模型调用的目标：供应商那一侧的接入信息，加上要用的模型。
 *
 * 它由宿主的设置解析而来，`packages/agent` 只声明形状。
 */
export interface ModelTarget {
  readonly ref: ModelRef;
  /** 供应商名字，出现在请求头和事件里。 */
  readonly name: string;
  readonly protocol: ModelProtocol;
  readonly baseURL: string;
  readonly apiKey: string;
  /** 供应商自带的自定义请求头。 */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The media kinds this route declares, as the settings schema spells them.
   * Absent means text only: an unknown route must not receive an image.
   */
  readonly inputKinds?: readonly string[];
}

/** 把模型引用解析成调用目标；没配置时返回 `undefined`。 */
export type ModelTargetResolver = (ref: ModelRef) => ModelTarget | undefined;

/** One request for a single streamed step. */
export interface StreamStepRequest {
  readonly instructions: string;
  /** The declared tools. The gateway strips their execution before the call. */
  readonly tools: ToolSet;
  readonly messages: ModelMessage[];
  readonly effort?: ModelEffort;
  readonly abortSignal?: AbortSignal;
}

/** The final facts of one streamed step that the kernel reads. */
export interface StreamStepFinalStep {
  readonly finishReason: FinishReason;
  readonly rawFinishReason: string | undefined;
  readonly usage: LanguageModelUsage;
  readonly toolCalls: TypedToolCall<ToolSet>[];
  readonly providerMetadata: ProviderMetadata | undefined;
  readonly performance: StepResultPerformance;
}

/** The open stream of one step and the promises that settle it. */
export interface StreamStepResult {
  readonly stream: ReadableStream<TextStreamPart<ToolSet>>;
  readonly finalStep: PromiseLike<StreamStepFinalStep>;
  readonly responseMessages: PromiseLike<ModelMessage[]>;
}

/**
 * The model-call port.
 *
 * The kernel and extensions use it to generate text and to start a streamed
 * step. The composition root and the adapter own the provider, the protocol,
 * the authentication, and the SDK step and retry settings.
 *
 * A call names a model reference, not a bare id: a mid-run patch can move the
 * session to another provider, and the address and credential must move too.
 */
export interface ModelGateway {
  streamStep(ref: ModelRef, request: StreamStepRequest): StreamStepResult;
  generateText<OUTPUT extends OutputInterface = OutputInterface>(
    ref: ModelRef,
    request: GenerateTextRequest<OUTPUT>
  ): Promise<GeneratedText<InferGenerateOutput<OUTPUT>>>;
}
