import type {
  TranscriptPage,
  TurnBranchRead,
  TurnRecord,
  TurnStepPage,
  TurnSummaryEntry,
} from "@workspace/agent/store";

import {
  mapTranscriptPageArtifactReferences,
  mapTurnRecordArtifactReferences,
  mapTurnStepPageArtifactReferences,
  mapTurnSummaryEntryArtifactReferences,
} from "./artifact-fork-references";
import type { ForkArtifactReferences } from "./artifact-fork-references";
import type { StepStore } from "./step-store";
import type { TurnBranch } from "./turn-branch";

const NO_FORK_ARTIFACT_REFERENCES: ForkArtifactReferences = new Map();

export type ForkReferencedReadsDeps = {
  readonly branch: TurnBranch;
  readonly steps: StepStore;
  readonly forkArtifactReferences?: (
    sessionId: string
  ) => Promise<ForkArtifactReferences>;
};

/**
 * Turn and step readers that resolve Fork Artifact References.
 *
 * Every reader below applies the one map for the session, so a presenter in an
 * inherited turn opens the Fork's Artifact. The raw Session Event Log reader
 * does not: it returns facts, not a turn for a reader to open.
 */
export class ForkReferencedReads {
  readonly #branch: TurnBranch;
  readonly #steps: StepStore;
  readonly #forkArtifactReferences:
    | ((sessionId: string) => Promise<ForkArtifactReferences>)
    | undefined;

  constructor(deps: ForkReferencedReadsDeps) {
    this.#branch = deps.branch;
    this.#steps = deps.steps;
    this.#forkArtifactReferences = deps.forkArtifactReferences;
  }

  async #readForkArtifactReferences(
    sessionId: string
  ): Promise<ForkArtifactReferences> {
    return (
      (await this.#forkArtifactReferences?.(sessionId)) ??
      NO_FORK_ARTIFACT_REFERENCES
    );
  }

  async getBranchTurns(
    sessionId: string,
    options?: TurnBranchRead
  ): Promise<TurnRecord[]> {
    const turns = await this.#branch.getBranchTurns(sessionId, options);
    const forkReferences = await this.#readForkArtifactReferences(sessionId);
    return turns.map((turn) =>
      mapTurnRecordArtifactReferences(turn, forkReferences)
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
    const forkReferences = await this.#readForkArtifactReferences(
      input.sessionId
    );
    return mapTurnStepPageArtifactReferences(page, forkReferences);
  }

  async listTranscriptPage(input: {
    sessionId: string;
    beforeTurnId?: string;
    limit?: number;
    activeStreamId?: string;
  }): Promise<TranscriptPage> {
    const page = await this.#branch.listTranscriptPage(input);
    const forkReferences = await this.#readForkArtifactReferences(
      input.sessionId
    );
    return mapTranscriptPageArtifactReferences(page, forkReferences);
  }

  async listTurnSummaries(sessionId: string): Promise<TurnSummaryEntry[]> {
    const entries = await this.#branch.listTurnSummaries(sessionId);
    const forkReferences = await this.#readForkArtifactReferences(sessionId);
    return entries.map((entry) =>
      mapTurnSummaryEntryArtifactReferences(entry, forkReferences)
    );
  }
}
