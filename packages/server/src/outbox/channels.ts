import type { OutboxDeliveries } from "./types";

/** Connection push callback for outbox delivery notifications. */
export type OutboxPush = (items: OutboxDeliveries) => void;

/** Instance-scoped outbox channel registry bridging WebSocket subscribers and the dispatcher. */
export interface OutboxChannels {
  add(push: OutboxPush): () => void;
  subscribedAt(): number | null;
  send(items: OutboxDeliveries): void;
  setAckHandler(handler: (ids: readonly string[]) => void): void;
  ack(ids: readonly string[]): void;
}

/** Create an isolated outbox channel registry for one server runtime. */
export function createOutboxChannels(): OutboxChannels {
  const pushes = new Map<OutboxPush, number>();
  let ackHandler: ((ids: readonly string[]) => void) | undefined;

  return {
    add(push: OutboxPush): () => void {
      pushes.set(push, Date.now());

      return () => {
        pushes.delete(push);
      };
    },

    subscribedAt(): number | null {
      let earliest: number | null = null;

      for (const at of pushes.values()) {
        earliest = earliest === null ? at : Math.min(earliest, at);
      }

      return earliest;
    },

    send(items: OutboxDeliveries): void {
      for (const push of pushes.keys()) {
        push(items);
      }
    },

    setAckHandler(handler: (ids: readonly string[]) => void): void {
      ackHandler = handler;
    },

    ack(ids: readonly string[]): void {
      ackHandler?.(ids);
    },
  };
}
