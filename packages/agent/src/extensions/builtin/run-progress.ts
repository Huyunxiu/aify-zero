import {
  RUN_PROGRESS_ITEM_STATUSES,
  RUN_PROGRESS_PLUGIN_ID,
  RUN_PROGRESS_SIGNAL_KIND,
  isSystemStepSource,
  parseRunProgressSnapshot,
  runProgressToJSON,
} from "@workspace/agent-client";
import type { AgentTurn, RunProgressSnapshot } from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { ModelRef } from "@workspace/shared/model";
import { Output } from "ai";
import { z } from "zod";

import type { ModelGateway } from "../../kernel/model-gateway";
import { usageFromLanguageModel } from "../../trace";
import type { TraceRecorder } from "../../trace";
import type { AgentToolSet } from "../../types";
import { Capabilities } from "../capabilities";
import type { ExtensionTaskScope } from "../lifecycle";
import type {
  ExtensionAPI,
  ExtensionOptions,
  ExtensionStreamAPI,
} from "../types";
import { Extension } from "../types";
import {
  DEFAULT_MIN_MODEL_COOLDOWN_MS,
  DEFAULT_MIN_PROGRESS_STEPS,
  MAX_RECENT_SKELETONS,
  deriveRuleProgressSnapshot,
  extractToolTarget,
  foldSingleLine,
  settleProgressSnapshot,
  shouldTriggerProgressUpdate,
} from "./run-progress-rules";
import type { ToolActionSkeleton } from "./run-progress-rules";

const DEFAULT_MODEL_TIMEOUT_MS = 8000;
const SIDECAR_MAX_OUTPUT_TOKENS = 2048;
const MAX_GOAL_LENGTH = 240;

const RUN_PROGRESS_SYSTEM_PROMPT = `You derive a compact live progress summary for an ongoing assistant run.
Rules:
- Read only the user goal, prior progress snapshot, and recent tool-action skeletons.
- Return 2 to 6 concise items covering the run's phases in execution order.
- Keep item labels and summary short (under 50 characters) and match the user goal's language.
- Mark completed phases "done", the current active phase "in_progress", failed phases "failed", and upcoming phases "pending".
- Do not invent finished work that has no supporting action.`;

const SIDECAR_PROGRESS_SCHEMA = z.object({
  summary: z.string().min(1).max(80),
  items: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        label: z.string().min(1).max(80),
        status: z.enum(RUN_PROGRESS_ITEM_STATUSES),
      })
    )
    .min(1)
    .max(8),
});

export interface RunProgressExtensionOptions extends Partial<ExtensionOptions> {
  /** Optional lightweight model for sidecar summaries; omitted uses 0-token local rules. */
  readonly model?: ModelRef;
  /** Minimum assistant steps before Run Progress activates (default 4). */
  readonly minSteps?: number;
  /** Minimum milliseconds between sidecar model calls (default 10_000). */
  readonly minModelCooldownMs?: number;
  /** Per-call sidecar model timeout in milliseconds (default 8_000). */
  readonly modelTimeoutMs?: number;
  /** Clock function; injectable for deterministic tests. */
  readonly now?: () => number;
}

interface RunProgressDeps {
  readonly model: ModelGateway;
  readonly stream: ExtensionStreamAPI;
  readonly turns: () => readonly AgentTurn<AgentToolSet>[];
  readonly abortSignal: () => AbortSignal | undefined;
  readonly tasks: ExtensionTaskScope | undefined;
  readonly isAutomation: boolean;
  readonly trace: TraceRecorder | undefined;
}

interface ActiveRunState {
  runEpoch: number;
  active: boolean;
  userGoal: string;
  assistantSteps: number;
  lastUpdatedStep: number;
  lastUpdatedAt: number | undefined;
  lastModelCallAt: number | undefined;
  hasNewActivity: boolean;
  revision: number;
  skeletons: ToolActionSkeleton[];
  snapshot: RunProgressSnapshot | undefined;
  inFlight: boolean;
  abortController: AbortController | undefined;
}

/**
 * Built-in sidecar Extension that derives live Run Progress snapshots (ADR-0093).
 *
 * Emits transient retained signals via `api.stream.signal` without altering the
 * System Prompt, writing to model history, or persisting Session Events.
 */
export class RunProgressExtension extends Extension {
  readonly #sidecarModel: ModelRef | undefined;
  readonly #minSteps: number;
  readonly #minModelCooldownMs: number;
  readonly #modelTimeoutMs: number;
  readonly #now: () => number;

  readonly #state: ActiveRunState = {
    runEpoch: 0,
    active: false,
    userGoal: "",
    assistantSteps: 0,
    lastUpdatedStep: 0,
    lastUpdatedAt: undefined,
    lastModelCallAt: undefined,
    hasNewActivity: false,
    revision: 0,
    skeletons: [],
    snapshot: undefined,
    inFlight: false,
    abortController: undefined,
  };

  constructor(options?: RunProgressExtensionOptions) {
    super({
      id: options?.id ?? RUN_PROGRESS_PLUGIN_ID,
      ...(options?.name === undefined ? {} : { name: options.name }),
      ...(options?.version === undefined ? {} : { version: options.version }),
    });
    this.#sidecarModel = options?.model;
    this.#minSteps = options?.minSteps ?? DEFAULT_MIN_PROGRESS_STEPS;
    this.#minModelCooldownMs =
      options?.minModelCooldownMs ?? DEFAULT_MIN_MODEL_COOLDOWN_MS;
    this.#modelTimeoutMs = options?.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
    this.#now = options?.now ?? Date.now;
  }

  init(api: ExtensionAPI): void {
    const transcript = api.use(Capabilities.transcript);
    const deps: RunProgressDeps = {
      model: api.use(Capabilities.model),
      stream: api.stream,
      turns: () => transcript.turns(),
      abortSignal: api.use(Capabilities.abortSignal),
      tasks: api.optional(Capabilities.tasks),
      isAutomation: api.environment.sessionKind === "automation",
      trace: api.optional(Capabilities.trace),
    };

    api.on("turn_created", () => {
      if (!this.#state.active) {
        this.#resetRunState(true);
      }
      const goal = latestUserGoal(deps.turns(), deps.isAutomation);
      if (goal.length > 0) {
        this.#state.userGoal = goal;
      }
    });

    api.on("post_tool_call", (event) => {
      if (!this.#state.active) {
        this.#resetRunState(true);
      }
      const target = extractToolTarget(event.input);
      this.#state.skeletons.push({
        toolName: event.toolName,
        ...(target === undefined ? {} : { target }),
        outcome: event.outcome,
      });
      if (this.#state.skeletons.length > MAX_RECENT_SKELETONS) {
        this.#state.skeletons.splice(
          0,
          this.#state.skeletons.length - MAX_RECENT_SKELETONS
        );
      }
      this.#state.hasNewActivity = true;
      this.#maybeUpdate(deps);
    });

    api.on("step_end", (event) => {
      if (event.stepType !== "assistant" || event.status !== "done") {
        return;
      }
      if (!this.#state.active) {
        this.#resetRunState(true);
      }
      this.#state.assistantSteps += 1;
      this.#state.hasNewActivity = true;
      this.#maybeUpdate(deps);
    });

    api.on("turn_end", (event) => {
      this.#state.abortController?.abort();
      const previous = this.#state.snapshot;
      const revision = this.#state.revision + 1;
      this.#resetRunState();

      if (previous !== undefined) {
        const settled = settleProgressSnapshot(previous, {
          revision,
          updatedAt: this.#now(),
          endStatus: event.status,
        });
        deps.stream.signal(
          RUN_PROGRESS_SIGNAL_KIND,
          runProgressToJSON(settled)
        );
      }
    });
  }

  override dispose(): void {
    this.#state.abortController?.abort();
    this.#resetRunState();
  }

  #resetRunState(active = false): void {
    this.#state.runEpoch += 1;
    this.#state.active = active;
    this.#state.userGoal = "";
    this.#state.assistantSteps = 0;
    this.#state.lastUpdatedStep = 0;
    this.#state.lastUpdatedAt = undefined;
    this.#state.lastModelCallAt = undefined;
    this.#state.hasNewActivity = false;
    this.#state.revision = 0;
    this.#state.skeletons = [];
    this.#state.snapshot = undefined;
    this.#state.inFlight = false;
    this.#state.abortController = active ? new AbortController() : undefined;
  }

  #maybeUpdate(deps: RunProgressDeps): void {
    if (this.#state.inFlight) {
      return;
    }
    const now = this.#now();
    if (
      !shouldTriggerProgressUpdate({
        assistantSteps: this.#state.assistantSteps,
        minSteps: this.#minSteps,
        lastUpdatedStep: this.#state.lastUpdatedStep,
        lastUpdatedAt: this.#state.lastUpdatedAt,
        hasNewActivity: this.#state.hasNewActivity,
        now,
      })
    ) {
      return;
    }

    this.#state.lastUpdatedStep = this.#state.assistantSteps;
    this.#state.lastUpdatedAt = now;
    this.#state.hasNewActivity = false;

    const canCallModel =
      this.#sidecarModel !== undefined &&
      (deps.stream.hasSubscribers?.() ?? true) &&
      (this.#state.lastModelCallAt === undefined ||
        now - this.#state.lastModelCallAt >= this.#minModelCooldownMs);

    if (!canCallModel) {
      this.#emitRuleSnapshot(deps, now);
      return;
    }

    const sidecarModel = this.#sidecarModel;
    this.#state.lastModelCallAt = now;
    this.#state.inFlight = true;

    const capturedEpoch = this.#state.runEpoch;
    const capturedGoal = this.#state.userGoal;
    const capturedPrevious = this.#state.snapshot;
    const capturedSkeletons = [...this.#state.skeletons];
    const runController = this.#state.abortController;
    const runSignal = deps.abortSignal();

    const execute = (taskSignal: AbortSignal | undefined) =>
      this.#deriveWithModel({
        deps,
        model: sidecarModel,
        capturedEpoch,
        userGoal: capturedGoal,
        previous: capturedPrevious,
        skeletons: capturedSkeletons,
        taskSignal,
        runController,
      });

    if (deps.tasks === undefined) {
      void execute(runSignal);
      return;
    }

    void deps.tasks.spawn(
      "run-progress",
      (signal) => execute(signal),
      runSignal === undefined ? undefined : { signal: runSignal }
    );
  }

  #emitRuleSnapshot(
    deps: RunProgressDeps,
    timestamp: number,
    skeletons: readonly ToolActionSkeleton[] = this.#state.skeletons
  ): void {
    const revision = this.#state.revision + 1;
    const snapshot = deriveRuleProgressSnapshot({
      skeletons,
      revision,
      updatedAt: timestamp,
    });
    this.#state.revision = revision;
    this.#state.snapshot = snapshot;
    deps.stream.signal(RUN_PROGRESS_SIGNAL_KIND, runProgressToJSON(snapshot), {
      retainForRun: true,
    });
  }

  async #deriveWithModel(input: {
    readonly deps: RunProgressDeps;
    readonly model: ModelRef;
    readonly capturedEpoch: number;
    readonly userGoal: string;
    readonly previous: RunProgressSnapshot | undefined;
    readonly skeletons: readonly ToolActionSkeleton[];
    readonly taskSignal: AbortSignal | undefined;
    readonly runController: AbortController | undefined;
  }): Promise<void> {
    const callController = new AbortController();
    const abortCall = () => {
      callController.abort();
    };
    const cleanupSignals: (() => void)[] = [];

    for (const parent of [input.taskSignal, input.runController?.signal]) {
      if (parent === undefined) {
        continue;
      }
      if (parent.aborted) {
        callController.abort();
        break;
      }
      parent.addEventListener("abort", abortCall, { once: true });
      cleanupSignals.push(() => parent.removeEventListener("abort", abortCall));
    }

    const timer = setTimeout(abortCall, this.#modelTimeoutMs);

    try {
      if (callController.signal.aborted) {
        return;
      }

      const prompt = JSON.stringify({
        goal: input.userGoal,
        previous:
          input.previous === undefined
            ? null
            : {
                summary: input.previous.summary,
                items: input.previous.items.map(({ id, label, status }) => ({
                  id,
                  label,
                  status,
                })),
              },
        recentActions: input.skeletons,
      });

      const progressSpan = input.deps.trace?.startSpan({
        parentSpanId: input.deps.trace.runSpanId,
        kind: "sidecar.run_progress",
        name: input.model.modelId,
        providerId: input.model.providerId,
        modelId: input.model.modelId,
        summary: "Run Progress sidecar summary",
      });
      const generated = await (async () => {
        try {
          return await input.deps.model.generateText(input.model, {
            system: RUN_PROGRESS_SYSTEM_PROMPT,
            prompt,
            temperature: 0,
            // Reasoning models spend output tokens before they return the JSON answer.
            maxOutputTokens: SIDECAR_MAX_OUTPUT_TOKENS,
            output: Output.object({ schema: SIDECAR_PROGRESS_SCHEMA }),
            abortSignal: callController.signal,
          });
        } catch (error) {
          await progressSpan?.end({
            status: callController.signal.aborted ? "canceled" : "error",
            errorText: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
      })();
      await progressSpan?.end({
        status: callController.signal.aborted ? "canceled" : "done",
        usage: usageFromLanguageModel(generated.usage),
        ...(generated.output?.summary
          ? { summary: generated.output.summary }
          : {}),
      });

      if (
        callController.signal.aborted ||
        this.#state.runEpoch !== input.capturedEpoch ||
        !this.#state.active
      ) {
        return;
      }

      const parsed = generated.output;
      if (parsed === undefined) {
        this.#emitRuleSnapshot(input.deps, this.#now());
        return;
      }

      const revision = this.#state.revision + 1;
      const completed = parsed.items.filter(
        (item) => item.status === "done"
      ).length;
      const validated = parseRunProgressSnapshot({
        phase: "active",
        summary: parsed.summary,
        completed,
        total: parsed.items.length,
        items: parsed.items,
        source: "model",
        revision,
        updatedAt: this.#now(),
      });

      if (validated === undefined) {
        this.#emitRuleSnapshot(input.deps, this.#now());
        return;
      }

      this.#state.revision = revision;
      this.#state.snapshot = validated;
      input.deps.stream.signal(
        RUN_PROGRESS_SIGNAL_KIND,
        runProgressToJSON(validated),
        { retainForRun: true }
      );
    } catch (error) {
      const stale =
        this.#state.runEpoch !== input.capturedEpoch || !this.#state.active;
      const canceledByRun =
        input.taskSignal?.aborted === true ||
        input.runController?.signal.aborted === true;
      if (!stale && !canceledByRun) {
        logger.warn(
          "[agent] run-progress sidecar model failed; falling back to local rules",
          error
        );
        this.#emitRuleSnapshot(input.deps, this.#now());
      }
    } finally {
      clearTimeout(timer);
      for (const cleanup of cleanupSignals) {
        cleanup();
      }
      if (this.#state.runEpoch === input.capturedEpoch) {
        this.#state.inFlight = false;
      }
    }
  }
}

function latestUserGoal(
  turns: readonly AgentTurn<AgentToolSet>[],
  isAutomation: boolean
): string {
  const userTurn = turns.findLast(
    (turn) =>
      turn.type === "user" &&
      (isAutomation ||
        !turn.content.some((step) => isSystemStepSource(step.source)))
  );
  if (userTurn === undefined) {
    return "";
  }
  const raw = userTurn.content
    .filter((step) => step.type === "user")
    .flatMap((step) => step.content.filter((entry) => entry.type === "text"))
    .map((part) => part.text)
    .join(" ");
  return foldSingleLine(raw, MAX_GOAL_LENGTH);
}
