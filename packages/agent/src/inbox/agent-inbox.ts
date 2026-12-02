import type {
  AgentTurn,
  EnqueueInboxInput,
  InboxItem,
} from "@workspace/agent-client";

import type { AgentStore, ClaimedSteeringTurn } from "../storage";
import type { AgentToolSet } from "../types";

export type ClaimSteeringInput = {
  sessionId: string;
  assistantTurn: AgentTurn<AgentToolSet>;
  streamId: string;
  messageIds: string[];
  settledAt: number;
};

/**
 * 会话收件箱的入口。
 *
 * 服务端用它入队、列队、取消；agent 在步边界用它领取 `step-boundary` 的待办项。
 * 真正的顺序、事务和幂等由 store 保证，这一层只表达「收件箱能做什么」。
 */
export class AgentInbox {
  readonly #store: AgentStore;

  constructor(store: AgentStore) {
    this.#store = store;
  }

  enqueue(input: EnqueueInboxInput): Promise<InboxItem> {
    return this.#store.insertInboxItem(input);
  }

  list(sessionId: string): Promise<InboxItem[]> {
    return this.#store.listInboxItems(sessionId);
  }

  /** 只取能在下一个步边界交进去的待办项。 */
  listSteering(sessionId: string): Promise<InboxItem[]> {
    return this.#store.listInboxItems(sessionId, {
      deliverAt: "step-boundary",
    });
  }

  cancel(sessionId: string, id: string): Promise<number> {
    return this.#store.deleteInboxItems(sessionId, [id]);
  }

  clear(sessionId: string): Promise<number> {
    return this.#store.deleteInboxItems(sessionId);
  }

  /**
   * Atomically claim step-boundary inbox items, settle the running assistant
   * turn, and persist each item as a separate user turn.
   *
   * Returns an empty array when all candidate items were canceled or claimed.
   */
  claimSteeringTurns(
    input: ClaimSteeringInput
  ): Promise<ClaimedSteeringTurn[]> {
    return this.#store.claimSteeringTurns(input);
  }
}
