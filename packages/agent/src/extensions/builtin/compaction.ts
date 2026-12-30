import { getErrorMessage } from "@workspace/shared/errors";

import { resolvePolicy } from "../../compaction/policy";
import type { CompactionStrategy } from "../../kernel/compaction-strategy";
import { byteSizeOf, usageFromLanguageModel } from "../../trace";
import { Capabilities } from "../capabilities";
import type { ExtensionAPI } from "../types";
import { Extension } from "../types";

/**
 * Default context compaction strategy.
 */
export class CompactionExtension extends Extension {
  init(api: ExtensionAPI): void {
    const gateway = api.use(Capabilities.model);
    const trace = api.optional(Capabilities.trace);
    const strategy: CompactionStrategy = {
      policy: (input) => resolvePolicy(input),
      summarize: (model) => async (input) => {
        const span = trace?.startSpan({
          parentSpanId: trace.turnSpanId ?? trace.runSpanId,
          kind: "sidecar.compaction",
          name: model.modelId,
          providerId: model.providerId,
          modelId: model.modelId,
          inputBytes: byteSizeOf(input.prompt),
          summary: "Context compaction summary",
        });
        try {
          const result = await gateway.generateText(model, {
            system: input.system,
            prompt: input.prompt,
            temperature: 0,
            maxOutputTokens: input.maxOutputTokens,
            ...(input.signal === undefined
              ? {}
              : { abortSignal: input.signal }),
          });
          await span?.end({
            status: "done",
            usage: usageFromLanguageModel(result.usage),
            outputBytes: byteSizeOf(result.text),
          });

          return {
            text: result.text,
            finishReason: result.finishReason,
            usage: result.usage,
          };
        } catch (error) {
          await span?.end({
            status: input.signal?.aborted ? "canceled" : "error",
            errorText: getErrorMessage(error),
          });
          throw error;
        }
      },
    };

    api.provide(Capabilities.compaction, strategy);
  }
}
