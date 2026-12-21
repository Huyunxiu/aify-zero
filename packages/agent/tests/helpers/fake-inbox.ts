import type {
  AgentTurn,
  AgentUserTurn,
  DeliverAt,
  InboxItem,
} from "@workspace/agent-client";

import type { AgentStore } from "../../src/storage/index.js";
import type { AgentToolSet } from "../../src/types.js";

/** Fake inbox that claims step-boundary items into standalone user turns. */
export class FakeInbox {
  messages: InboxItem[] = [];
  readonly settledAssistants: AgentTurn<AgentToolSet>[] = [];

  listInboxItems(
    _sessionId: string,
    options?: { deliverAt?: DeliverAt }
  ): Promise<InboxItem[]> {
    const deliverAt = options?.deliverAt;
    return Promise.resolve(
      this.messages.filter(
        (message) => deliverAt === undefined || message.deliverAt === deliverAt
      )
    );
  }

  claimSteeringTurns({
    assistantTurn,
    messageIds,
    settledAt,
  }: {
    sessionId: string;
    assistantTurn: AgentTurn<AgentToolSet>;
    streamId: string;
    messageIds: string[];
    settledAt: number;
  }): Promise<{ inboxItemId: string; turn: AgentUserTurn }[]> {
    const claimed = this.messages.filter((message) =>
      messageIds.includes(message.id)
    );
    this.messages = this.messages.filter(
      (message) => !messageIds.includes(message.id)
    );

    if (claimed.length === 0) {
      return Promise.resolve([]);
    }

    this.settledAssistants.push({
      ...assistantTurn,
      status: "done",
      completedAt: settledAt,
    });

    return Promise.resolve(
      claimed.map((message) => ({
        inboxItemId: message.id,
        turn: {
          ...message.content,
          createdAt: message.createdAt,
          completedAt: message.createdAt,
          status: "done" as const,
        },
      }))
    );
  }
}

/** The AgentStore inbox methods, delegated to a {@link FakeInbox}. */
export class InboxStoreFake {
  readonly inbox: FakeInbox;

  constructor(inbox: FakeInbox = new FakeInbox()) {
    this.inbox = inbox;
  }

  listInboxItems(
    sessionId: string,
    options?: { deliverAt?: DeliverAt }
  ): Promise<InboxItem[]> {
    return this.inbox.listInboxItems(sessionId, options);
  }

  claimSteeringTurns(
    input: Parameters<AgentStore["claimSteeringTurns"]>[0]
  ): ReturnType<AgentStore["claimSteeringTurns"]> {
    return this.inbox.claimSteeringTurns(input);
  }
}
