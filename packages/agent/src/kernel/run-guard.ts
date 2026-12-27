import type {
  InterruptReason,
  ResolvedRunGuardConfig,
} from "@workspace/agent-client";
import type { LanguageModelUsage } from "ai";

const CACHE_READ_WEIGHT = 0.1;
const CACHE_WRITE_WEIGHT = 1.25;
const OUTPUT_WEIGHT = 4;

const EXACT_REPEAT_THRESHOLD = 3;
const SAME_ERROR_THRESHOLD = 3;
const ALL_FAIL_STREAK_THRESHOLD = 5;
const SLIDING_WINDOW_SIZE = 10;
const CLEAN_RECOVERY_STEPS = 3;

/** One tool call outcome observed by the Run Guard at the end of a step. */
export type RunGuardToolObservation = {
  readonly toolName: string;
  readonly input: unknown;
  readonly outcome: "result" | "error" | "denied";
  readonly errorText?: string;
  readonly outputSummary?: string;
};

/** Facts reported to the Run Guard after a model step finishes its tool calls. */
export type RunGuardStepObservation = {
  readonly usage: LanguageModelUsage;
  readonly toolCalls: readonly RunGuardToolObservation[];
};

/** Action the turn loop takes after asking the Run Guard about a step. */
export type RunGuardDecision =
  | { readonly action: "continue" }
  | {
      readonly action: "nudge";
      readonly reason: InterruptReason;
      readonly detail: string;
      readonly message: string;
    }
  | {
      readonly action: "interrupt";
      readonly reason: InterruptReason;
      readonly detail: string;
    };

/**
 * Runtime guard evaluated once per assistant step inside a Run.
 *
 * The kernel ships a safe default implementation (`createDefaultRunGuard`),
 * while an internal Extension can replace the strategy via
 * `Capabilities.runGuard`.
 */
export interface RunGuard {
  onStep(observation: RunGuardStepObservation): RunGuardDecision;
}

/** Factory that creates a fresh per-Run guard instance for one session Run. */
export type RunGuardFactory = (config: ResolvedRunGuardConfig) => RunGuard;

/**
 * Convert raw model usage into weighted Equivalent Tokens (ADR-0092).
 *
 * Cached input counts at 0.1x so long cache-heavy Runs do not trip false budget
 * stops. When cache details are absent, falls back to `input * 1 + output * 4`.
 */
export function computeEquivalentTokens(usage: LanguageModelUsage): number {
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  const details = usage.inputTokenDetails;

  const hasCacheDetails =
    details !== undefined &&
    (details.noCacheTokens !== undefined ||
      details.cacheReadTokens !== undefined ||
      details.cacheWriteTokens !== undefined);

  if (!hasCacheDetails) {
    return Math.round(input + output * OUTPUT_WEIGHT);
  }

  const cacheRead = details.cacheReadTokens ?? 0;
  const cacheWrite = details.cacheWriteTokens ?? 0;
  const uncached =
    details.noCacheTokens ?? Math.max(0, input - cacheRead - cacheWrite);

  return Math.round(
    uncached +
      cacheRead * CACHE_READ_WEIGHT +
      cacheWrite * CACHE_WRITE_WEIGHT +
      output * OUTPUT_WEIGHT
  );
}

function canonicalJson(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (seen.has(value)) {
    return '"[circular]"';
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalJson(item, seen)).join(",")}]`;
    }
    const keys = Object.keys(value as Record<string, unknown>).toSorted();
    const entries = keys.map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalJson(
          (value as Record<string, unknown>)[key],
          seen
        )}`
    );
    return `{${entries.join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

function normalizeErrorSignature(errorText: string | undefined): string {
  if (!errorText) {
    return "";
  }
  return errorText.trim().toLowerCase().replace(/\s+/gu, " ").slice(0, 200);
}

type WindowCall = {
  readonly toolName: string;
  readonly callKey: string;
  readonly stateKey: string;
  readonly outcome: "result" | "error" | "denied";
  readonly errorSig: string;
};

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(tokens);
}

/**
 * Create the kernel's built-in Run Guard for one Run (ADR-0092).
 *
 * Enforces four deterministic loop patterns (two-stage nudge then interrupt),
 * a per-Run Equivalent Tokens budget, and a high safety step fuse.
 */
export function createDefaultRunGuard(
  config: ResolvedRunGuardConfig
): RunGuard {
  const recentCalls: WindowCall[] = [];
  const toolHistory = new Map<string, WindowCall[]>();

  let steps = 0;
  let equivalentTokens = 0;
  let allFailStreak = 0;
  let loopWarned = false;
  let cleanStepsSinceWarn = 0;

  function detectLoop(stepToolCalls: readonly WindowCall[]): string | null {
    if (recentCalls.length >= EXACT_REPEAT_THRESHOLD) {
      const tail = recentCalls.slice(-EXACT_REPEAT_THRESHOLD);
      if (tail.every((entry) => entry.callKey === tail[0]!.callKey)) {
        return `Repeated the same tool call (${tail[0]!.toolName}) ${EXACT_REPEAT_THRESHOLD} times in a row.`;
      }
    }

    for (const call of stepToolCalls) {
      if (call.outcome !== "error" || call.errorSig === "") {
        continue;
      }
      const history = toolHistory.get(call.toolName);
      if (history && history.length >= SAME_ERROR_THRESHOLD) {
        const tail = history.slice(-SAME_ERROR_THRESHOLD);
        if (
          tail.every(
            (entry) =>
              entry.outcome === "error" && entry.errorSig === call.errorSig
          )
        ) {
          return `Tool "${call.toolName}" returned the same error ${SAME_ERROR_THRESHOLD} times in a row.`;
        }
      }
    }

    if (recentCalls.length >= 4) {
      const [a, b, c, d] = recentCalls.slice(-4);
      if (
        a &&
        b &&
        c &&
        d &&
        a.stateKey === c.stateKey &&
        b.stateKey === d.stateKey &&
        a.stateKey !== b.stateKey
      ) {
        return `Alternating loop detected between "${a.toolName}" and "${b.toolName}" with no state change.`;
      }
    }

    if (allFailStreak >= ALL_FAIL_STREAK_THRESHOLD) {
      return `${allFailStreak} consecutive tool steps failed without progress.`;
    }

    return null;
  }

  return {
    onStep(observation: RunGuardStepObservation): RunGuardDecision {
      steps += 1;
      equivalentTokens += computeEquivalentTokens(observation.usage);

      if (
        config.budgetTokens !== null &&
        equivalentTokens >= config.budgetTokens
      ) {
        return {
          action: "interrupt",
          reason: "budget",
          detail: `Reached the Equivalent Tokens budget (${formatCompactTokens(equivalentTokens)} / ${formatCompactTokens(config.budgetTokens)}).`,
        };
      }

      if (steps >= config.maxStepsFuse) {
        return {
          action: "interrupt",
          reason: "step_fuse",
          detail: `Reached the safety limit of ${config.maxStepsFuse} steps in one run.`,
        };
      }

      if (observation.toolCalls.length === 0) {
        allFailStreak = 0;
        return { action: "continue" };
      }

      const stepCalls: WindowCall[] = [];
      let anySucceeded = false;

      for (const call of observation.toolCalls) {
        if (call.outcome === "result") {
          anySucceeded = true;
        }
        const normalizedInput = canonicalJson(call.input);
        const errorSig = normalizeErrorSignature(call.errorText);
        const callKey = `${call.toolName}:${normalizedInput}`;
        const summary = call.outputSummary ?? errorSig;
        const entry: WindowCall = {
          toolName: call.toolName,
          callKey,
          stateKey: `${callKey}|${call.outcome}|${summary}`,
          outcome: call.outcome,
          errorSig,
        };
        stepCalls.push(entry);
        recentCalls.push(entry);
        if (recentCalls.length > SLIDING_WINDOW_SIZE) {
          recentCalls.shift();
        }

        let perTool = toolHistory.get(call.toolName);
        if (!perTool) {
          perTool = [];
          toolHistory.set(call.toolName, perTool);
        }
        perTool.push(entry);
        if (perTool.length > SLIDING_WINDOW_SIZE) {
          perTool.shift();
        }
      }

      allFailStreak = anySucceeded ? 0 : allFailStreak + 1;

      const loopDetail = detectLoop(stepCalls);
      if (loopDetail !== null) {
        if (!loopWarned) {
          loopWarned = true;
          cleanStepsSinceWarn = 0;
          return {
            action: "nudge",
            reason: "loop",
            detail: loopDetail,
            message: `[Run Guard warning] ${loopDetail} Change your approach instead of repeating the same action, or stop and explain the blocker to the operator.`,
          };
        }

        return {
          action: "interrupt",
          reason: "loop",
          detail: loopDetail,
        };
      }

      if (loopWarned && anySucceeded) {
        cleanStepsSinceWarn += 1;
        if (cleanStepsSinceWarn >= CLEAN_RECOVERY_STEPS) {
          loopWarned = false;
          cleanStepsSinceWarn = 0;
        }
      }

      return { action: "continue" };
    },
  };
}
