import { createModelGateway } from "@workspace/agent";
import type { ModelRef } from "@workspace/shared/model";
import {
  PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE,
  PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE,
  PLUGIN_VIEW_AI_MAX_INPUT_BYTES,
  PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS,
  calculateAiCompleteInputBytes,
} from "@workspace/shared/plugin";
import type { UiAiCompleteParams } from "@workspace/shared/plugin";

import type { createPluginCanvasService } from "./canvas-service";

export interface PluginCanvasAiUsage {
  readonly usedCalls: number;
  readonly maxCalls: number;
  readonly remainingCalls: number;
  readonly maxCallsPerMinute: number;
  readonly maxOutputTokens: number;
}

export interface PluginCanvasAiResult {
  readonly text: string;
  readonly model: string;
  readonly usage: PluginCanvasAiUsage;
}

export interface PluginCanvasAiInfo {
  readonly model: string | null;
  readonly quotas: {
    readonly maxInputBytes: number;
    readonly maxOutputTokens: number;
    readonly maxCallsPerMinute: number;
    readonly maxCallsPerScope: number;
  };
  readonly usedCalls: number;
}

export type PluginCanvasAiCompleteFn = (input: {
  readonly sessionId: string;
  readonly modelRef: ModelRef;
  readonly system: string;
  readonly prompt?: string;
  readonly messages?: readonly {
    readonly role: "user" | "assistant";
    readonly content: string;
  }[];
  readonly maxOutputTokens: number;
  readonly temperature?: number;
}) => Promise<string>;

export interface PluginCanvasAiServiceDeps {
  readonly canvasService: ReturnType<typeof createPluginCanvasService>;
  readonly resolveSessionModel: (sessionId: string) => Promise<{
    readonly modelRef: ModelRef;
    readonly targetResolver: Parameters<
      typeof createModelGateway
    >[0]["resolve"];
  } | null>;
  readonly completeOverride?: PluginCanvasAiCompleteFn;
  readonly now?: () => number;
}

const DEFAULT_MAX_OUTPUT_TOKENS = 1024;
const ONE_MINUTE_MS = 60_000;

function scopeIdOf(
  sessionId: string,
  canonicalId: string,
  scopeKey: string
): string {
  return `${sessionId}\0${canonicalId}\0${scopeKey}`;
}

/**
 * Host-mediated pure-text LLM completion service for consented Plugin Views
 * declaring `"aiComplete"` permission (for example `@aify/artifacts` revisions
 * with `capabilities: ["ai"]`).
 *
 * Never exposes provider keys or tools into the sandbox and enforces input
 * byte caps, output token caps, per-minute rate limits, cumulative scope
 * quotas, and single-flight concurrency per session.
 */
export function createPluginCanvasAiService(deps: PluginCanvasAiServiceDeps) {
  const now = deps.now ?? Date.now;
  const activeSessions = new Set<string>();
  const scopeCalls = new Map<string, number>();
  const minuteWindows = new Map<string, number[]>();

  const pruneWindow = (key: string, currentMs: number): number[] => {
    const existing = minuteWindows.get(key) ?? [];
    const recent = existing.filter((ts) => currentMs - ts < ONE_MINUTE_MS);
    minuteWindows.set(key, recent);
    return recent;
  };

  return {
    async getInfo(input: {
      readonly sessionId: string;
      readonly canonicalId: string;
      readonly scopeKey?: string;
    }): Promise<PluginCanvasAiInfo> {
      const resolved = await deps.resolveSessionModel(input.sessionId);
      const scopeId = scopeIdOf(
        input.sessionId,
        input.canonicalId,
        input.scopeKey ?? "__view__"
      );
      return {
        model: resolved
          ? `${resolved.modelRef.providerId}/${resolved.modelRef.modelId}`
          : null,
        quotas: {
          maxInputBytes: PLUGIN_VIEW_AI_MAX_INPUT_BYTES,
          maxOutputTokens: PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS,
          maxCallsPerMinute: PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE,
          maxCallsPerScope: PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE,
        },
        usedCalls: scopeCalls.get(scopeId) ?? 0,
      };
    },

    async complete(input: {
      readonly sessionId: string;
      readonly canonicalId: string;
      readonly viewId: string;
      readonly params: UiAiCompleteParams;
    }): Promise<
      | { readonly ok: true; readonly result: PluginCanvasAiResult }
      | { readonly ok: false; readonly code: string; readonly message: string }
    > {
      const views = await deps.canvasService.listSessionViews(input.sessionId);
      const view = views.find(
        (v) => v.canonicalId === input.canonicalId && v.viewId === input.viewId
      );
      if (!view) {
        return {
          ok: false,
          code: "VIEW_NOT_FOUND",
          message: `Plugin View "${input.canonicalId}:${input.viewId}" is not available in this session.`,
        };
      }
      if (!view.permissions?.includes("aiComplete")) {
        return {
          ok: false,
          code: "PERMISSION_DENIED",
          message: `Plugin View "${input.canonicalId}:${input.viewId}" does not declare the "aiComplete" permission.`,
        };
      }

      const inputBytes = calculateAiCompleteInputBytes(input.params);
      if (inputBytes > PLUGIN_VIEW_AI_MAX_INPUT_BYTES) {
        return {
          ok: false,
          code: "INPUT_TOO_LARGE",
          message: `AI completion input exceeds ${PLUGIN_VIEW_AI_MAX_INPUT_BYTES} bytes.`,
        };
      }

      if (activeSessions.has(input.sessionId)) {
        return {
          ok: false,
          code: "CONCURRENCY_LIMIT",
          message:
            "Another AI completion is already running for this session. Wait for it to finish.",
        };
      }

      const scopeKey = input.params.artifactKey ?? input.viewId;
      const scopeId = scopeIdOf(input.sessionId, input.canonicalId, scopeKey);
      const currentMs = now();
      const recent = pruneWindow(scopeId, currentMs);
      if (recent.length >= PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE) {
        return {
          ok: false,
          code: "RATE_LIMITED",
          message: `AI completion rate limit reached (${PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE} calls/minute).`,
        };
      }

      const usedBefore = scopeCalls.get(scopeId) ?? 0;
      if (usedBefore >= PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE) {
        return {
          ok: false,
          code: "QUOTA_EXCEEDED",
          message: `AI completion quota reached (${PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE} calls per session artifact).`,
        };
      }

      const resolvedModel = await deps.resolveSessionModel(input.sessionId);
      if (!resolvedModel) {
        return {
          ok: false,
          code: "MODEL_UNAVAILABLE",
          message: "No active model is configured for this session.",
        };
      }

      const maxOutputTokens = Math.min(
        PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS,
        Math.max(1, input.params.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS)
      );
      const framedSystem = [
        "You are answering a pure-text completion request from an interactive sandboxed Plugin View. You have no tools or filesystem access.",
        input.params.system?.trim(),
      ]
        .filter(Boolean)
        .join("\n\n");

      activeSessions.add(input.sessionId);
      try {
        let text: string;
        if (deps.completeOverride) {
          text = await deps.completeOverride({
            sessionId: input.sessionId,
            modelRef: resolvedModel.modelRef,
            system: framedSystem,
            ...(input.params.prompt === undefined
              ? {}
              : { prompt: input.params.prompt }),
            ...(input.params.messages === undefined
              ? {}
              : { messages: input.params.messages }),
            maxOutputTokens,
            ...(input.params.temperature === undefined
              ? {}
              : { temperature: input.params.temperature }),
          });
        } else {
          const generated = await createModelGateway({
            resolve: resolvedModel.targetResolver,
            sessionId: input.sessionId,
          }).generateText(resolvedModel.modelRef, {
            system: framedSystem,
            ...(input.params.prompt === undefined
              ? {}
              : { prompt: input.params.prompt }),
            ...(input.params.messages === undefined
              ? {}
              : { messages: input.params.messages }),
            maxOutputTokens,
            ...(input.params.temperature === undefined
              ? {}
              : { temperature: input.params.temperature }),
          });
          ({ text } = generated);
        }

        const nextUsed = usedBefore + 1;
        scopeCalls.set(scopeId, nextUsed);
        recent.push(now());
        minuteWindows.set(scopeId, recent);

        return {
          ok: true,
          result: {
            text,
            model: `${resolvedModel.modelRef.providerId}/${resolvedModel.modelRef.modelId}`,
            usage: {
              usedCalls: nextUsed,
              maxCalls: PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE,
              remainingCalls: Math.max(
                0,
                PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE - nextUsed
              ),
              maxCallsPerMinute: PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE,
              maxOutputTokens: PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS,
            },
          },
        };
      } finally {
        activeSessions.delete(input.sessionId);
      }
    },

    deleteSession(sessionId: string): void {
      const prefix = `${sessionId}\0`;
      for (const key of scopeCalls.keys()) {
        if (key.startsWith(prefix)) {
          scopeCalls.delete(key);
        }
      }
      for (const key of minuteWindows.keys()) {
        if (key.startsWith(prefix)) {
          minuteWindows.delete(key);
        }
      }
    },
  };
}
