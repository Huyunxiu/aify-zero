import type { ViewProjection } from "@workspace/agent-client";
import type {
  TranscriptPage,
  TurnBranchRead,
  TurnRecord,
  TurnStepPage,
  TurnSummaryEntry,
} from "@workspace/agent/store";

import {
  mapTranscriptPageDeliverableReferences,
  mapTurnRecordDeliverableReferences,
  mapTurnStepPageDeliverableReferences,
  mapTurnSummaryEntryDeliverableReferences,
} from "./deliverable-fork-references";
import type { ForkDeliverableReferences } from "./deliverable-fork-references";
import type { StepStore } from "./step-store";
import type { TurnBranch } from "./turn-branch";

const NO_FORK_DELIVERABLE_REFERENCES: ForkDeliverableReferences = new Map();

export type ForkReferencedReadsDeps = {
  readonly branch: TurnBranch;
  readonly steps: StepStore;
  readonly forkDeliverableReferences?: (
    sessionId: string
  ) => Promise<ForkDeliverableReferences>;
};

/**
 * Turn and step readers that resolve Fork Deliverable References.
 *
 * Every reader below applies the one map for the session, so a presenter in an
 * inherited turn opens the Fork's Deliverable. The raw Session Event Log reader
 * does not: it returns facts, not a turn for a reader to open.
 */
export class ForkReferencedReads {
  readonly #branch: TurnBranch;
  readonly #steps: StepStore;
  readonly #forkDeliverableReferences:
    | ((sessionId: string) => Promise<ForkDeliverableReferences>)
    | undefined;

  constructor(deps: ForkReferencedReadsDeps) {
    this.#branch = deps.branch;
    this.#steps = deps.steps;
    this.#forkDeliverableReferences = deps.forkDeliverableReferences;
  }

  async #readForkDeliverableReferences(
    sessionId: string
  ): Promise<ForkDeliverableReferences> {
    return (
      (await this.#forkDeliverableReferences?.(sessionId)) ??
      NO_FORK_DELIVERABLE_REFERENCES
    );
  }

  async getBranchTurns(
    sessionId: string,
    options?: TurnBranchRead
  ): Promise<TurnRecord[]> {
    const turns = await this.#branch.getBranchTurns(sessionId, options);
    const forkReferences = await this.#readForkDeliverableReferences(sessionId);
    return turns.map((turn) =>
      mapTurnRecordDeliverableReferences(turn, forkReferences)
    );
  }

  async listTurnSteps(input: {
    sessionId: string;
    turnId: string;
    beforeStepSeq?: number;
    afterStepSeq?: number;
    limit?: number;
  }): Promise<TurnStepPage> {
    const page = await this.#steps.listTurnSteps(input);
    const forkReferences = await this.#readForkDeliverableReferences(
      input.sessionId
    );
    return mapTurnStepPageDeliverableReferences(page, forkReferences);
  }

  async listTranscriptPage(input: {
    sessionId: string;
    beforeTurnId?: string;
    limit?: number;
    activeStreamId?: string;
    projection?: ViewProjection;
  }): Promise<TranscriptPage> {
    const page = await this.#branch.listTranscriptPage(input);
    const forkReferences = await this.#readForkDeliverableReferences(
      input.sessionId
    );
    return mapTranscriptPageDeliverableReferences(page, forkReferences);
  }

  async listTurnSummaries(sessionId: string): Promise<TurnSummaryEntry[]> {
    const entries = await this.#branch.listTurnSummaries(sessionId);
    const forkReferences = await this.#readForkDeliverableReferences(sessionId);
    return entries.map((entry) =>
      mapTurnSummaryEntryDeliverableReferences(entry, forkReferences)
    );
  }
}
