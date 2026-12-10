import type { ModelProtocol, ModelRef } from "@workspace/shared/model";
import type {
  FinishReason,
  InferGenerateOutput,
  LanguageModel,
  LanguageModelUsage,
  OutputInterface,
  ProviderMetadata,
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
  readonly prompt: string;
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

/**
 * 模型调用的端口。
 *
 * 内核和扩展都通过它拿模型、发一次性的文本生成请求；具体连哪家供应商、用
 * 什么协议和鉴权是组合根的事。
 *
 * 入参是模型引用而不是裸 id：运行中的补丁可以把模型换到另一家供应商，地址
 * 和密钥必须跟着换。
 */
export interface ModelGateway {
  languageModel(ref: ModelRef): LanguageModel;
  generateText<OUTPUT extends OutputInterface = OutputInterface>(
    ref: ModelRef,
    request: GenerateTextRequest<OUTPUT>
  ): Promise<GeneratedText<InferGenerateOutput<OUTPUT>>>;
}
