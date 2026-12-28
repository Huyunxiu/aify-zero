import type { OutboxDeliveryKind } from "@workspace/shared/ws-protocol";

/**
 * Input to record one Outbox Item when a Run returns control to the Operator.
 *
 * One Run settles at most once and writes at most one row, keyed by
 * `(sessionId, runId)` so a resumed `wait_review` turn that reuses `turnId` can
 * still record its later delivery.
 */
export type OutboxRecordInput = {
  sessionId: string;
  /** Run id that settled; unique with `sessionId`. */
  runId: string;
  /** Settled turn id, or `null` if an early error stopped the Run before a turn existed. */
  turnId: string | null;
  /** Outbox delivery kind (ADR-0094). */
  kind: OutboxDeliveryKind;
};

/**
 * Recording port for the Outbox.
 *
 * The host implements this port and the Runner calls it after Run settlement on
 * a best-effort basis so a write failure never breaks settlement.
 */
export interface OutboxRecorder {
  recordOutboxItem(input: OutboxRecordInput): Promise<void>;
}
