import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogle } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { ModelEffort } from "@workspace/shared/constants";
import type { ModelProtocol, ModelRef } from "@workspace/shared/model";
import { generateText, isStepCount, streamText } from "ai";
import type {
  FinishReason,
  InferGenerateOutput,
  LanguageModel,
  LanguageModelUsage,
  OutputInterface,
  ProviderMetadata,
} from "ai";

import type {
  GenerateTextRequest,
  GeneratedText,
  ModelGateway,
  ModelTarget,
  ModelTargetResolver,
  StreamStepRequest,
  StreamStepResult,
} from "../kernel/model-gateway";
import { stripToolExecution } from "../tools/execution";
import { withOpencodeHeaders } from "./opencode";

export interface ModelGatewayOptions {
  /** 由宿主按设置解析：引用 → 供应商的接入信息。 */
  resolve: ModelTargetResolver;
  /** 会话 id；OpenCode 的网关按它路由。 */
  sessionId: string;
  /** 会话主目录；OpenCode 的网关要求带上。 */
  projectDir?: string;
}

/** The fields this module reads from one `generateText` result. */
interface RawGenerateTextResult {
  text: string;
  usage: LanguageModelUsage;
  finishReason: FinishReason;
  finalStep: {
    rawFinishReason?: string;
    providerMetadata?: ProviderMetadata;
    performance?: unknown;
  };
}

/** Copy the fields one result keeps, with its parsed output when given. */
function toGeneratedText<OUTPUT>(
  result: RawGenerateTextResult,
  output?: OUTPUT
): GeneratedText<OUTPUT> {
  return {
    text: result.text,
    usage: result.usage,
    finishReason: result.finishReason,
    rawFinishReason: result.finalStep.rawFinishReason,
    providerMetadata: result.finalStep.providerMetadata,
    performance: result.finalStep.performance,
    ...(output === undefined ? {} : { output }),
  };
}

const MODEL_EFFORT_TO_REASONING = {
  [ModelEffort.Default]: "provider-default",
  [ModelEffort.Off]: "none",
  [ModelEffort.Low]: "low",
  [ModelEffort.Medium]: "medium",
  [ModelEffort.High]: "high",
  [ModelEffort.Ultra]: "xhigh",
} as const;

/**
 * 按协议构造模型的 {@link ModelGateway}。
 *
 * 适配器只做协议转换，不缓存模型对象：同一次 turn 可能因为补丁换模型，缓存
 * 会把换模型变成隐式失败。
 */
export function createModelGateway(options: ModelGatewayOptions): ModelGateway {
  const resolve = (ref: ModelRef): ModelTarget => {
    const target = options.resolve(ref);
    if (!target) {
      throw new Error(
        `model is not configured: ${ref.providerId}/${ref.modelId}`
      );
    }
    return target;
  };

  const headersOf = (target: ModelTarget): Record<string, string> =>
    withOpencodeHeaders({
      baseURL: target.baseURL,
      sessionId: options.sessionId,
      projectDir: options.projectDir,
      headers: target.headers,
    });

  const languageModel = (ref: ModelRef): LanguageModel => {
    const target = resolve(ref);
    const settings = {
      apiKey: target.apiKey,
      baseURL: target.baseURL,
      name: target.name,
      headers: headersOf(target),
    };

    const languageModels: Record<ModelProtocol, () => LanguageModel> = {
      responses: () => createOpenAI(settings).responses(ref.modelId),
      messages: () =>
        createAnthropic({
          ...settings,
          name: `${target.name}.messages`,
        }).messages(ref.modelId),
      interactions: () => createGoogle(settings).interactions(ref.modelId),
      "chat-completions": () =>
        createOpenAICompatible({
          ...settings,
          // A chat completion stream states its counts only when the request
          // asks for them. Without this flag a strict endpoint sends no usage,
          // and the turn settles with no numbers to show.
          includeUsage: true,
          // Some endpoints accept a `json_schema` response format. Without this
          // flag the provider sends the schema nowhere and the answer is plain
          // text, so a caller cannot rely on the shape it asked for.
          supportsStructuredOutputs: true,
        }).chatModel(ref.modelId),
    };
    return languageModels[target.protocol]();
  };

  return {
    streamStep(ref: ModelRef, request: StreamStepRequest): StreamStepResult {
      const result = streamText({
        instructions: request.instructions,
        model: languageModel(ref),
        // The SDK receives tools it can only describe. An `execute` here would
        // run the call outside `pre_tool_call`; execution stays in the step loop.
        tools: stripToolExecution(request.tools),
        stopWhen: isStepCount(1),
        // Retry belongs to the step loop. Turn off both SDK retry layers so
        // every failed request is one visible step that the loop can decide
        // whether to retry.
        maxRetries: 0,
        streamRetries: 0,
        reasoning: request.effort
          ? MODEL_EFFORT_TO_REASONING[request.effort]
          : undefined,
        messages: request.messages,
        abortSignal: request.abortSignal,
      });

      return {
        stream: result.stream,
        finalStep: result.finalStep,
        responseMessages: result.responseMessages,
      };
    },
    async generateText<OUTPUT extends OutputInterface = OutputInterface>(
      ref: ModelRef,
      request: GenerateTextRequest<OUTPUT>
    ): Promise<GeneratedText<InferGenerateOutput<OUTPUT>>> {
      const promptOrMessages =
        request.messages !== undefined && request.messages.length > 0
          ? {
              messages: request.messages.map((msg) => ({
                role: msg.role,
                content: msg.content,
              })),
            }
          : { prompt: request.prompt ?? "" };
      const base = {
        model: languageModel(ref),
        ...(request.system === undefined ? {} : { system: request.system }),
        ...promptOrMessages,
        ...(request.temperature === undefined
          ? {}
          : { temperature: request.temperature }),
        ...(request.maxOutputTokens === undefined
          ? {}
          : { maxOutputTokens: request.maxOutputTokens }),
        ...(request.abortSignal === undefined
          ? {}
          : { abortSignal: request.abortSignal }),
      };

      if (request.output === undefined) {
        return toGeneratedText(await generateText(base));
      }

      // The parse and the schema check run inside `generateText`. A bad answer
      // throws `NoObjectGeneratedError` here, so the caller never reads raw text.
      const result = await generateText({ ...base, output: request.output });
      return toGeneratedText(result, result.output);
    },
  };
}
