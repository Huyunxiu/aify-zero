import type {
  ApprovalJudgeEventPayload,
  ApprovalRuleSuggestion,
} from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";
import type { ModelMessage } from "ai";

import type { ToolCallHookEvent, ToolStartDecision } from "../hooks-manager.js";
import type { ModelGateway } from "../kernel/model-gateway.js";

/** How long the judge may take before the call fails closed. */
export const JUDGE_TIMEOUT_MS = 30_000;
const MAX_CONSECUTIVE_REFUSALS = 3;
const MAX_TOTAL_REFUSALS = 6;
const MAX_INPUT_PREVIEW = 600;
const MAX_USER_TEXT_PREVIEW = 1000;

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

function tryParseJudgeJson(
  text: string
): { decision: "allow" | "deny"; reason: string } | null {
  const parsed = JSON.parse(text) as { decision?: unknown; reason?: unknown };
  if (
    (parsed.decision === "allow" || parsed.decision === "deny") &&
    typeof parsed.reason === "string" &&
    parsed.reason.trim().length > 0
  ) {
    return {
      decision: parsed.decision,
      reason: parsed.reason.trim(),
    };
  }
  return null;
}

/**
 * Read the judge's answer.
 *
 * The answer is the whole response, or the whole body of one code fence. A
 * slice from the first `{` to the last `}` is not accepted: the pending call
 * sits in the judge's prompt, so a command can carry an `allow` object, and the
 * judge's own refusal that quotes it would then pass the call. A response that
 * is not one object in one of these two forms fails closed.
 */
function parseJudgeVerdict(
  rawText: string
): { decision: "allow" | "deny"; reason: string } | null {
  const trimmed = rawText.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;

  try {
    return tryParseJudgeJson(candidate);
  } catch {
    return null;
  }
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

    let verdict: { decision: "allow" | "deny"; reason: string } | null = null;
    let usage: ApprovalJudgeEventPayload["usage"];
    let errorMessage: string | undefined;

    try {
      const result = await deps.gateway.generateText(model, {
        system: APPROVAL_JUDGE_SYSTEM_PROMPT,
        prompt,
        temperature: 0,
        maxOutputTokens: 256,
        abortSignal: AbortSignal.timeout(deps.timeoutMs ?? JUDGE_TIMEOUT_MS),
      });
      usage = {
        ...(result.usage.inputTokens === undefined
          ? {}
          : { inputTokens: result.usage.inputTokens }),
        ...(result.usage.outputTokens === undefined
          ? {}
          : { outputTokens: result.usage.outputTokens }),
        ...(result.usage.totalTokens === undefined
          ? {}
          : { totalTokens: result.usage.totalTokens }),
      };
      verdict = parseJudgeVerdict(result.text);
      if (!verdict) {
        errorMessage = "Approval Judge returned an unreadable response.";
      }
    } catch (error) {
      errorMessage =
        error instanceof Error && error.message
          ? error.message
          : "Approval Judge request failed.";
    }

    if (!verdict || errorMessage) {
      const reason = errorMessage ?? "Approval Judge unavailable.";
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
