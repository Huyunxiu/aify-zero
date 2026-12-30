import type {
  FinishReason,
  LanguageModelUsage,
  ProviderMetadata,
  ToolSet,
} from "ai";

import type { InterruptReason } from "./run-guard";
import type { TurnSummary } from "./session-event";
import type { AgentToolSet } from "./tool-contracts";
import type { ViewProjection } from "./trace";
import type { BranchMetrics, TurnPerformance } from "./turn-metrics";
import type { AgentStep, AgentTurn, ExtensionBag } from "./types";

/**
 * How a session ended, or that it has not run yet.
 *
 * `canceled` means someone stopped the run. `timed-out` means the wall clock
 * stopped it: nobody decided, the limit ran out.
 */
export type SessionStatus =
  | "idle"
  | "running"
  | "wait_review"
  | "interrupted"
  | "done"
  | "canceled"
  | "timed-out"
  | "error";

export type TurnStatus =
  | "streaming"
  | "done"
  | "wait_review"
  | "interrupted"
  | "aborted"
  | "error";

/**
 * Turn-level fields stored beside step rows and restored onto hydrated turns.
 */
export type TurnDetail = {
  usage?: LanguageModelUsage;
  performance?: TurnPerformance;
  contextTokens?: number;
  finishReason?: FinishReason;
  rawFinishReason?: string;
  providerMetadata?: ProviderMetadata;
  error?: unknown;
  abortReason?: string;
  interruptReason?: InterruptReason;
  interruptDetail?: string;
  extensions?: ExtensionBag;
};

/** One settled step paired with its monotonic position in the turn. */
export type NumberedStep<TOOLS extends ToolSet = AgentToolSet> = {
  stepSeq: number;
  step: AgentStep<TOOLS>;
};

/** One turn item returned by the paginated IM transcript query. */
export type TranscriptTurnItem<TOOLS extends ToolSet = AgentToolSet> = {
  id: string;
  type: AgentTurn["type"];
  parentId: string | null;
  status: TurnStatus;
  createdAt: number;
  completedAt?: number;
  metadata: unknown;
  detail: TurnDetail;
  summary: TurnSummary;
  surfacedSteps: NumberedStep<TOOLS>[];
  /** True when `ViewProjection.stepLimitPerTurn` truncated older steps in this turn. */
  hasEarlierSteps?: boolean;
};

/** Input parameters for one projected transcript page. */
export type ListTranscriptPageInput = {
  sessionId: string;
  beforeTurnId?: string;
  limit?: number;
  activeStreamId?: string;
  projection?: ViewProjection;
};

/** One page of an IM-style transcript with live child subagent statuses. */
export type TranscriptPage<TOOLS extends ToolSet = AgentToolSet> = {
  items: TranscriptTurnItem<TOOLS>[];
  subagentStatuses: Record<string, SessionStatus>;
  hasMore: boolean;
  nextBeforeTurnId?: string;
  /**
   * The totals of the turns older than this page.
   *
   * A reader adds this prefix to the page it holds, so the session total stays
   * exact without reading every older turn.
   */
  unloadedMetrics?: BranchMetrics;
};

/** One page of a turn's step chain, ordered oldest-first within the page. */
export type TurnStepPage<TOOLS extends ToolSet = AgentToolSet> = {
  steps: NumberedStep<TOOLS>[];
  hasMore: boolean;
  nextBeforeStepSeq?: number;
};
