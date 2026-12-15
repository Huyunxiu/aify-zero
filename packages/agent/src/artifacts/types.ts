import type {
  ArtifactFileEntry,
  ArtifactKind,
  ArtifactSummary,
  SubagentArtifactSummary,
  TurnArtifactSummary,
} from "@workspace/agent-client";

/** Input for persisting a new Artifact or appending the next Revision. */
export interface PresentArtifactRecordInput {
  readonly sessionId: string;
  readonly botId: string;
  readonly key: string;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly files: readonly ArtifactFileEntry[];
  readonly entryPath: string | null;
  readonly sourcePath: string | null;
  readonly totalBytes: number;
  readonly fileCount: number;
  readonly blobOwnerSessionId: string;
  readonly description: string | null;
  readonly baseRevision?: number;
  readonly carryFromPrevious?: boolean;
  readonly removePaths?: readonly string[];
  readonly turnId: string | null;
  readonly stepId: string | null;
  readonly toolCallId: string | null;
}

/** Input for zero-copy adoption of a Subagent Artifact into the parent session. */
export interface AdoptArtifactRecordInput {
  readonly targetSessionId: string;
  readonly targetBotId: string;
  readonly targetKey: string;
  readonly targetTitle?: string;
  readonly description: string | null;
  readonly baseRevision?: number;
  readonly subagentSessionId: string;
  readonly sourceKey: string;
  readonly revisionNumber?: number;
  readonly turnId: string | null;
  readonly stepId: string | null;
  readonly toolCallId: string | null;
}

/** Input for copying pre-fork Artifact metadata zero-copy into a forked session. */
export interface CopyArtifactsForForkInput {
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly targetBotId: string;
  readonly upToTurnIds: ReadonlySet<string>;
  readonly forkedAt: number;
}

/** Result returned to the `present-artifact` tool after persistence. */
export interface PresentedArtifactResult {
  readonly artifact: ArtifactSummary;
  readonly turnSummary: TurnArtifactSummary;
  readonly created: boolean;
}

/** Host-owned persistence seam consumed by `present-artifact` and Subagent settlement. */
export interface ArtifactStorePort {
  present(input: PresentArtifactRecordInput): Promise<PresentedArtifactResult>;
  adoptFromSubagent(
    input: AdoptArtifactRecordInput
  ): Promise<PresentedArtifactResult>;
  getLatestByKey(
    sessionId: string,
    key: string
  ): Promise<ArtifactSummary | null>;
  listSessionArtifacts(sessionId: string): Promise<readonly ArtifactSummary[]>;
  listSubagentArtifacts(
    sessionId: string
  ): Promise<readonly SubagentArtifactSummary[]>;
  copyForFork?(input: CopyArtifactsForForkInput): Promise<void>;
}
