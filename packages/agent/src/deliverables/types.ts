import type {
  DeliverableFileEntry,
  DeliverableKind,
  DeliverableSummary,
  SubagentDeliverableSummary,
  TurnDeliverableSummary,
} from "@workspace/agent-client";

/** Input for persisting a new Deliverable or appending the next revision. */
export interface PresentDeliverableRecordInput {
  readonly sessionId: string;
  readonly botId: string;
  readonly key: string;
  readonly title: string;
  readonly kind: DeliverableKind;
  readonly files: readonly DeliverableFileEntry[];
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

/** Input for zero-copy adoption of a Subagent Deliverable into the parent session. */
export interface AdoptDeliverableRecordInput {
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

/** Input for copying pre-fork Deliverable metadata zero-copy into a forked session. */
export interface CopyDeliverablesForForkInput {
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly targetBotId: string;
  readonly upToTurnIds: ReadonlySet<string>;
  readonly forkedAt: number;
}

/** Result returned to the `present-deliverable` tool after persistence. */
export interface PresentedDeliverableResult {
  readonly deliverable: DeliverableSummary;
  readonly turnSummary: TurnDeliverableSummary;
  readonly created: boolean;
}

/** Host-owned persistence seam consumed by `present-deliverable` and Subagent settlement. */
export interface DeliverableStorePort {
  present(
    input: PresentDeliverableRecordInput
  ): Promise<PresentedDeliverableResult>;
  adoptFromSubagent(
    input: AdoptDeliverableRecordInput
  ): Promise<PresentedDeliverableResult>;
  getLatestByKey(
    sessionId: string,
    key: string
  ): Promise<DeliverableSummary | null>;
  listSessionDeliverables(
    sessionId: string
  ): Promise<readonly DeliverableSummary[]>;
  listSubagentDeliverables(
    sessionId: string
  ): Promise<readonly SubagentDeliverableSummary[]>;
  copyForFork?(input: CopyDeliverablesForForkInput): Promise<void>;
}
