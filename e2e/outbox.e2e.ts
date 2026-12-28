/**
 * 发件箱：一次没人看着的运行落定之后，桌面那条连接收到通知，回执把行盖住。
 *
 * 这条用例穿过真实的 API 进程、运行器、发件箱表和 `/api/ws` 上的应用通道。
 * 桌面进程跑不进 Playwright，所以订阅、收通知、回执这三步由用例自己扮演那个
 * 唯一的订阅者；它说的是同一份协议（`@workspace/shared/ws-protocol`），所以
 * 它和桌面说的是同一种话。
 *
 * 会话由接口开、由接口跑：页面一收到 `run.end` 就把会话标成已读，而「有人看
 * 了」正是发件箱不该弹通知的理由。这一条要的是反面——没人在看，才有通知。
 */
import { expect, test } from "@playwright/test";
import { findPendingApprovals } from "@workspace/agent-client";
import type { AgentUserTurn } from "@workspace/agent-client";
import {
  encodeChannelMessage,
  OUTBOX_ACK_MESSAGE_TYPE,
} from "@workspace/shared/ws-protocol";
import type { OutboxDelivery } from "@workspace/shared/ws-protocol";
import type NodeWebSocket from "ws";

import { startStack, waitFor } from "./harness";
import type { Stack } from "./harness";
import {
  collect,
  OUTBOX_TIMEOUT_MS,
  readOutboxState,
  rpcClient,
  subscribe,
} from "./outbox-helpers";

/** 用例自己开的会话；没有页面碰它，所以没人会把「刚跑完」改成「已读」。 */
const SESSION_ID = "e2e-outbox-session";

/** 用户的那一句话。回合 id 由服务端起，用例不猜。 */
const TURN_ID = "e2e-outbox-turn";

/** 场景 `outbox` 里模型的回答；投递的正文就是它。 */
const ANSWER = "It finished; the result is in the session.";

/** 会话标题：非流式那一次请求的回答。通知带着它，用户才知道是哪条会话。 */
const TITLE = "Outbox";

/** 同一条只推一次；等三个扫描周期看有没有第二批。 */
const QUIET_MS = 3000;

type SubscribedOutboxContext = {
  readonly ack: (ids: readonly string[]) => void;
  readonly batches: OutboxDelivery[][];
  readonly client: ReturnType<typeof rpcClient>;
  readonly stack: Stack;
};

const withSubscribedOutbox = async (
  scenario: string,
  run: (ctx: SubscribedOutboxContext) => Promise<void>
): Promise<void> => {
  let stack: Stack | undefined;
  let socket: NodeWebSocket | undefined;
  let failed = false;

  try {
    stack = await startStack({ scenario });
    const live = stack;
    socket = await subscribe(live);
    const liveSocket = socket;
    const batches = collect(liveSocket);

    await waitFor(
      async () => {
        const current = await readOutboxState(live);
        return current.subscribed ? current : undefined;
      },
      "the dispatcher to see the subscriber",
      OUTBOX_TIMEOUT_MS
    );

    await run({
      ack: (ids) => {
        liveSocket.send(
          encodeChannelMessage({
            data: { ids },
            type: OUTBOX_ACK_MESSAGE_TYPE,
          })
        );
      },
      batches,
      client: rpcClient(live),
      stack: live,
    });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    socket?.close();
    await stack?.stop({
      keep: failed || process.env.E2E_KEEP_ARTIFACTS === "1",
    });
  }
};

/** 一条 user 回合，形状和页面发的那个一样；类型就是接口收的那个。 */
const userTurn = (): AgentUserTurn => {
  const now = Date.now();

  return {
    content: [
      {
        content: [
          {
            createdAt: now,
            text: "Run this job in the background",
            type: "text",
          },
        ],
        createdAt: now,
        id: `${TURN_ID}-step`,
        status: "done",
        type: "user",
      },
    ],
    createdAt: now,
    id: TURN_ID,
    status: "done",
    type: "user",
  };
};

test("Outbox: a run nobody watched → the subscriber is notified → the ack stamps the row", async () => {
  await withSubscribedOutbox(
    "outbox",
    async ({ ack, batches, client, stack }) => {
      await client.session.createSession({
        model: { modelId: "fake-fast", providerId: "fake" },
        sessionId: SESSION_ID,
        turns: [userTurn()],
      });

      const [delivery] = await waitFor(
        () => batches[0],
        "the outbox notification",
        OUTBOX_TIMEOUT_MS
      );

      if (!delivery) {
        throw new Error("the outbox notify carried no item");
      }

      expect(batches[0]).toHaveLength(1);
      expect(delivery.kind).toBe("done");
      expect(delivery.body).toBe(ANSWER);
      expect(delivery.sessionId).toBe(SESSION_ID);
      expect(delivery.title).toBe(TITLE);
      expect(delivery.turnId).toBeTruthy();

      ack([delivery.id]);

      const state = await waitFor(
        async () => {
          const current = await readOutboxState(stack);
          return current.pending === 0 ? current : undefined;
        },
        "the delivery to be stamped",
        OUTBOX_TIMEOUT_MS
      );

      expect(state.pushed).toBe(1);
      expect(state.subscribed).toBe(true);
      expect(state.lastScanAt).not.toBeNull();

      await new Promise((resolve) => {
        setTimeout(resolve, QUIET_MS);
      });

      expect(batches).toHaveLength(1);
    }
  );
});

test("Outbox: wait_review notifies, then approving the same turn notifies again on done", async () => {
  await withSubscribedOutbox(
    "outbox-deliveries",
    async ({ ack, batches, client, stack }) => {
      const sessionId = "e2e-outbox-review-session";

      await client.session.createSession({
        approvalPolicy: "edit",
        model: { modelId: "fake-fast", providerId: "fake" },
        sessionId,
        turns: [userTurn()],
      });

      const [reviewDelivery] = await waitFor(
        () => batches[0],
        "the wait_review outbox notification",
        OUTBOX_TIMEOUT_MS
      );

      if (!reviewDelivery) {
        throw new Error("the wait_review notify carried no item");
      }

      expect(reviewDelivery.kind).toBe("wait_review");
      expect(reviewDelivery.reason).toBe("approval");
      expect(reviewDelivery.body).toBe("bash");
      expect(reviewDelivery.sessionId).toBe(sessionId);
      expect(reviewDelivery.turnId).toBeTruthy();

      ack([reviewDelivery.id]);

      const turns = await client.session.listSessionTurns({ sessionId });
      const [pending] = findPendingApprovals(turns);
      if (!pending) {
        throw new Error("expected a pending approval request on the session");
      }

      await client.session.createSession({
        approvals: [
          {
            approvalId: pending.approvalId,
            approved: true,
            createdAt: Date.now(),
            id: pending.toolCallId,
            stepId: pending.stepId,
            turnId: pending.turnId,
            type: "tool.approval-response",
          },
        ],
        model: { modelId: "fake-fast", providerId: "fake" },
        sessionId,
        turns: [],
      });

      const [doneDelivery] = await waitFor(
        () => batches[1],
        "the done outbox notification after approval",
        OUTBOX_TIMEOUT_MS
      );

      if (!doneDelivery) {
        throw new Error("the post-approval notify carried no item");
      }

      expect(doneDelivery.kind).toBe("done");
      expect(doneDelivery.body).toBe("Approved command finished.");
      expect(doneDelivery.sessionId).toBe(sessionId);
      expect(doneDelivery.turnId).toBe(reviewDelivery.turnId);

      ack([doneDelivery.id]);

      await waitFor(
        async () => {
          const current = await readOutboxState(stack);
          return current.pending === 0 ? current : undefined;
        },
        "the second delivery to be stamped",
        OUTBOX_TIMEOUT_MS
      );
    }
  );
});

test("Outbox: a background run that fails notifies with kind error", async () => {
  await withSubscribedOutbox(
    "unauthorized",
    async ({ ack, batches, client, stack }) => {
      const sessionId = "e2e-outbox-error-session";

      await client.session.createSession({
        model: { modelId: "fake-fast", providerId: "fake" },
        sessionId,
        turns: [userTurn()],
      });

      const [errorDelivery] = await waitFor(
        () => batches[0],
        "the error outbox notification",
        OUTBOX_TIMEOUT_MS
      );

      if (!errorDelivery) {
        throw new Error("the error notify carried no item");
      }

      expect(errorDelivery.kind).toBe("error");
      expect(errorDelivery.sessionId).toBe(sessionId);

      ack([errorDelivery.id]);

      await waitFor(
        async () => {
          const current = await readOutboxState(stack);
          return current.pending === 0 ? current : undefined;
        },
        "the error delivery to be stamped",
        OUTBOX_TIMEOUT_MS
      );
    }
  );
});
