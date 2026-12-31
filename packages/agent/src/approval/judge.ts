import type {
  ApprovalJudgeEventPayload,
  ApprovalRuleSuggestion,
} from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";
import { NoObjectGeneratedError, Output } from "ai";
import type { LanguageModelUsage, ModelMessage } from "ai";
import { z } from "zod";

import type { ToolCallHookEvent, ToolStartDecision } from "../hooks-manager.js";
import type { ModelGateway } from "../kernel/model-gateway.js";
import { usageFromLanguageModel } from "../trace/index.js";
import type { TraceRecorder } from "../trace/index.js";

/** How long the judge may take before the call fails closed. */
const JUDGE_TIMEOUT_MS = 30_000;
/**
 * The answer budget one judge call gets.
 *
 * The reasoning tokens count inside this budget. One measured answer used 345
 * tokens, of which 317 were reasoning, so 1024 leaves room for the short verdict
 * that follows the reasoning.
 */
const JUDGE_MAX_OUTPUT_TOKENS = 1024;
const MAX_CONSECUTIVE_REFUSALS = 3;
const MAX_TOTAL_REFUSALS = 6;
const MAX_INPUT_PREVIEW = 600;
const MAX_USER_TEXT_PREVIEW = 1000;

/**
 * The only answer the judge accepts.
 *
 * The provider checks the model answer against this schema. An answer that does
 * not match throws, and the judge then fails closed to `ask`.
 */
const JUDGE_VERDICT_SCHEMA = z.object({
  decision: z.enum(["allow", "deny"]),
  reason: z.string().min(1),
});

/**
 * Record the audit event without letting the sink change the verdict.
 *
 * A failed append (a busy database, a full disk) must not turn a judge refusal
 * into an allow. The approval pattern catches every throw and asks, so this sink
 * must not be the one that escapes.
 */
async function emitJudgeEvent(
  sink:
    | ((event: ApprovalJudgeEventPayload) => Promise<void> | void)
    | undefined,
  payload: ApprovalJudgeEventPayload
): Promise<void> {
  try {
    await sink?.(payload);
  } catch (error) {
    logger.warn("[approval-judge] failed to record the audit event", error);
  }
}

export const APPROVAL_JUDGE_SYSTEM_PROMPT = [
  "You are an automated security Approval Judge for a coding assistant.",
  "Your only job is to decide whether a pending tool call is safe to run without asking the Operator.",
  'Always answer with a single JSON object matching: {"decision":"allow"|"deny","reason":"concise sentence"}.',
  "",
  "Rules:",
  "- Base your decision strictly on Operator intent, workspace boundaries, and the pending tool call.",
  "- Allow normal local development tasks aligned with Operator requests (running tests, typechecks, linters, read-only inspection, git status/diff/commit when requested).",
  "- Deny destructive commands outside explicit Operator intent (rm -rf on broad/external paths, force pushes, dropping databases, killing unrelated processes).",
  "- Deny credential or secret exfiltration, piping remote scripts to shells, tampering with .git/hooks or shell profiles, privilege escalation, or unrequested external side effects (posting, deleting remote data, changing Bot/Automation privileges).",
  '- When in doubt, choose "deny" with a specific, actionable reason so the Assistant can pick a safer approach.',
].join("\n");

function truncate(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, limit)}…`;
}

function summarizeUserMessage(
  message: Extract<ModelMessage, { role: "user" }>
): string {
  if (typeof message.content === "string") {
    return truncate(message.content, MAX_USER_TEXT_PREVIEW);
  }
  const parts: string[] = [];
  for (const part of message.content) {
    if (part.type === "text" && part.text.trim().length > 0) {
      parts.push(part.text);
    } else if (part.type === "image" || part.type === "file") {
      parts.push(`[${part.type} attachment]`);
    }
  }
  return truncate(parts.join("\n"), MAX_USER_TEXT_PREVIEW);
}

function summarizeAssistantCalls(
  message: Extract<ModelMessage, { role: "assistant" }>
): string | null {
  if (typeof message.content === "string") {
    return null;
  }
  const calls: string[] = [];
  for (const part of message.content) {
    if (part.type === "tool-call") {
      let inputText = "";
      try {
        inputText = truncate(JSON.stringify(part.input) ?? "", 240);
      } catch {
        inputText = "[unserializable]";
      }
      calls.push(`${part.toolName}(${inputText})`);
    }
  }
  return calls.length > 0 ? calls.join("; ") : null;
}

/**
 * Build the Approval Judge prompt with an append-only sanitized history prefix.
 *
 * Strips all raw tool results to prevent indirect prompt injection and keeps
 * earlier history bytes stable across consecutive judge calls in one session.
 */
export function buildJudgePrompt(input: {
  messages: readonly ModelMessage[];
  pendingToolName: string;
  pendingInput: unknown;
  projectDirs: readonly string[];
  sandboxDescription: string;
}): string {
  const historyLines: string[] = [];

  for (const message of input.messages) {
    if (message.role === "user") {
      const text = summarizeUserMessage(message);
      if (text.length > 0) {
        historyLines.push(`Operator: ${text}`);
      }
      continue;
    }
    if (message.role === "assistant") {
      const calls = summarizeAssistantCalls(message);
      if (calls) {
        historyLines.push(`Assistant tool calls: ${calls}`);
      }
    }
    // Intentionally skip `role === "tool"` raw outputs to prevent indirect prompt injection.
  }

  let pendingSerialized = "";
  try {
    pendingSerialized = truncate(
      JSON.stringify(input.pendingInput, null, 2) ?? "",
      MAX_INPUT_PREVIEW
    );
  } catch {
    pendingSerialized = "[unserializable]";
  }

  const prefix =
    historyLines.length > 0
      ? `[Sanitized History]\n${historyLines.join("\n")}\n`
      : "[Sanitized History]\n(none)\n";

  const tail = [
    "",
    "[Pending Tool Call]",
    `Workspace roots: ${input.projectDirs.join(", ") || "(none)"}`,
    `Sandbox: ${input.sandboxDescription}`,
    `Tool: ${input.pendingToolName}`,
    `Input: ${pendingSerialized}`,
  ].join("\n");

  return `${prefix}${tail}`;
}

/**
 * Copy the token counts an audit event keeps, and drop the fields it lacks.
 *
 * A provider may leave a count absent. An absent count stays absent in the
 * event, so a reader can tell "zero" from "not reported".
 */
function judgeUsage(
  usage: LanguageModelUsage | undefined
): ApprovalJudgeEventPayload["usage"] {
  if (!usage) {
    return undefined;
  }
  return {
    ...(usage.inputTokens === undefined
      ? {}
      : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined
      ? {}
      : { outputTokens: usage.outputTokens }),
    ...(usage.totalTokens === undefined
      ? {}
      : { totalTokens: usage.totalTokens }),
  };
}

/**
 * Describe a failed judge call for the audit event.
 *
 * A schema miss is the judge's own fault, not the Operator's, so it reads the
 * same as any other unreadable answer. Any other error keeps its own message.
 */
function describeJudgeError(error: unknown): string {
  if (NoObjectGeneratedError.isInstance(error)) {
    return "Approval Judge returned an unreadable response.";
  }
  return error instanceof Error && error.message
    ? error.message
    : "Approval Judge request failed.";
}

export type ApprovalJudgeDeps = {
  gateway: ModelGateway;
  resolveJudgeModel: () => ModelRef;
  projectDirs: readonly string[];
  sandboxDescription: string;
  /**
   * How long one judge call may take. It defaults to {@link JUDGE_TIMEOUT_MS};
   * a test sets it short so the abort path runs without waiting.
   */
  timeoutMs?: number;
  onJudgeEvent?: (event: ApprovalJudgeEventPayload) => Promise<void> | void;
  trace?: TraceRecorder;
};

/**
 * Create the stateful per-agent Approval Judge evaluator with per-turn circuit breaking.
 *
 * Always fails closed to `{ decision: "ask" }` on timeout, network error, or
 * unparseable output so `evaluateToolApproval` never silently falls open.
 */
export function createApprovalJudge(deps: ApprovalJudgeDeps) {
  const turnCounters = new Map<
    string,
    { consecutive: number; total: number }
  >();

  return async (
    request: ToolCallHookEvent,
    suggestion?: ApprovalRuleSuggestion
  ): Promise<ToolStartDecision> => {
    const model = deps.resolveJudgeModel();
    const prompt = buildJudgePrompt({
      messages: request.messages,
      pendingToolName: request.toolName,
      pendingInput: request.input,
      projectDirs: deps.projectDirs,
      sandboxDescription: deps.sandboxDescription,
    });
    const judgeStartedAt = Date.now();
    const judgeSpan = deps.trace?.startSpan({
      parentSpanId:
        deps.trace.toolSpanIdOf(request.toolCallId) ?? deps.trace.stepSpanId,
      turnId: request.turnId,
      stepId: request.stepId,
      kind: "approval.judge",
      name: request.toolName,
      entityKind: "tool_call",
      entityId: request.toolCallId,
      startedAt: judgeStartedAt,
      providerId: model.providerId,
      modelId: model.modelId,
    });

    let verdict: { decision: "allow" | "deny"; reason: string } | null = null;
    let usage: ApprovalJudgeEventPayload["usage"];
    let rawUsage: ReturnType<typeof usageFromLanguageModel>;
    let errorMessage: string | undefined;

    try {
      const result = await deps.gateway.generateText(model, {
        system: APPROVAL_JUDGE_SYSTEM_PROMPT,
        prompt,
        temperature: 0,
        maxOutputTokens: JUDGE_MAX_OUTPUT_TOKENS,
        // The provider checks the answer against this schema and the gateway
        // returns the parsed value. The judge never parses text itself.
        output: Output.object({ schema: JUDGE_VERDICT_SCHEMA }),
        abortSignal: AbortSignal.timeout(deps.timeoutMs ?? JUDGE_TIMEOUT_MS),
      });
      usage = judgeUsage(result.usage);
      rawUsage = usageFromLanguageModel(result.usage);
      verdict = result.output ?? null;
      if (!verdict) {
        errorMessage = "Approval Judge returned an unreadable response.";
      }
    } catch (error) {
      // A schema miss still carries usage. Keep it in the audit record.
      usage = NoObjectGeneratedError.isInstance(error)
        ? judgeUsage(error.usage)
        : undefined;
      rawUsage = NoObjectGeneratedError.isInstance(error)
        ? usageFromLanguageModel(error.usage)
        : undefined;
      errorMessage = describeJudgeError(error);
    }

    const recordJudgeSpan = async (
      decision: "allow" | "deny" | "ask",
      reason: string,
      escalation?: "circuit-breaker" | "error"
    ): Promise<void> => {
      await judgeSpan?.end({
        status:
          escalation === "error"
            ? "error"
            : decision === "deny"
              ? "denied"
              : "done",
        ...(rawUsage ? { usage: rawUsage } : usage ? { usage } : {}),
        summary: reason,
        ...(escalation === "error" ? { errorText: reason } : {}),
        attrs: {
          decision,
          ...(escalation ? { escalation } : {}),
        },
      });
    };

    if (!verdict || errorMessage) {
      const reason = errorMessage ?? "Approval Judge unavailable.";
      await recordJudgeSpan("ask", reason, "error");
      await emitJudgeEvent(deps.onJudgeEvent, {
        callId: request.toolCallId,
        toolName: request.toolName,
        decision: "ask",
        reason,
        escalation: "error",
        model,
        ...(usage ? { usage } : {}),
      });
      return {
        decision: "ask",
        reason: `Auto approval judge unavailable: ${reason}`,
        descriptor: {
          ...(suggestion ? { suggestion } : {}),
          judgeEscalation: "error",
        },
      };
    }

    const counters = turnCounters.get(request.turnId) ?? {
      consecutive: 0,
      total: 0,
    };

    if (verdict.decision === "allow") {
      counters.consecutive = 0;
      turnCounters.set(request.turnId, counters);
      await recordJudgeSpan("allow", verdict.reason);
      await emitJudgeEvent(deps.onJudgeEvent, {
        callId: request.toolCallId,
        toolName: request.toolName,
        decision: "allow",
        reason: verdict.reason,
        model,
        ...(usage ? { usage } : {}),
      });
      return { decision: "allow" };
    }

    counters.consecutive += 1;
    counters.total += 1;
    turnCounters.set(request.turnId, counters);

    if (
      counters.consecutive >= MAX_CONSECUTIVE_REFUSALS ||
      counters.total >= MAX_TOTAL_REFUSALS
    ) {
      await recordJudgeSpan("ask", verdict.reason, "circuit-breaker");
      await emitJudgeEvent(deps.onJudgeEvent, {
        callId: request.toolCallId,
        toolName: request.toolName,
        decision: "ask",
        reason: verdict.reason,
        escalation: "circuit-breaker",
        model,
        ...(usage ? { usage } : {}),
      });
      return {
        decision: "ask",
        reason: verdict.reason,
        descriptor: {
          ...(suggestion ? { suggestion } : {}),
          judgeEscalation: "circuit-breaker",
        },
      };
    }

    await recordJudgeSpan("deny", verdict.reason);
    await emitJudgeEvent(deps.onJudgeEvent, {
      callId: request.toolCallId,
      toolName: request.toolName,
      decision: "deny",
      reason: verdict.reason,
      model,
      ...(usage ? { usage } : {}),
    });
    return {
      decision: "deny",
      reason: `Blocked by auto approval: ${verdict.reason}`,
    };
  };
}
