import { logger } from "@workspace/shared/logger";
import { frameText } from "@workspace/shared/ws-frame";
/**
 * 应用通道：`/api/ws` 上的 type / data 协议。
 *
 * 这里不是 RPC。每条消息就是一个 JSON 对象，`type` 决定怎么理解它；协议本身
 * 不认识调用、响应、超时这些概念，需要它们的东西应该走 `/api/rpc`。
 */
import {
  DELIVERABLES_CHANGED_MESSAGE_TYPE,
  BOTS_CHANGED_MESSAGE_TYPE,
  encodeChannelMessage,
  ERROR_MESSAGE_TYPE,
  HELLO_MESSAGE_TYPE,
  OUTBOX_ACK_MESSAGE_TYPE,
  OUTBOX_NOTIFY_MESSAGE_TYPE,
  OUTBOX_SUBSCRIBE_MESSAGE_TYPE,
  parseChannelMessage,
  parseOutboxAck,
  WEBSOCKET_OPEN,
  WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE,
  WORLD_MESSAGE_TYPE,
} from "@workspace/shared/ws-protocol";
import type {
  DeliverablesChangedData,
  BotsChangedData,
  ChannelMessage,
  WorkspaceTrustNoticeData,
} from "@workspace/shared/ws-protocol";
import type { WebSocket } from "ws";

import type { OutboxChannels } from "./outbox";

/**
 * Instance-scoped broadcast registry that notifies every open channel of changes.
 */
export interface BroadcastChannel<T> {
  /** Listen for a change; the return removes this listener. */
  add(listener: (data: T) => void): () => void;
  /** Send one change to every listener. */
  emit(data: T): void;
}

export type BotsChangedChannel = BroadcastChannel<BotsChangedData>;
export type DeliverablesChangedChannel =
  BroadcastChannel<DeliverablesChangedData>;
export type WorkspaceTrustNoticeChannel =
  BroadcastChannel<WorkspaceTrustNoticeData>;

function createBroadcastChannel<T>(eventType: string): BroadcastChannel<T> {
  const listeners = new Set<(data: T) => void>();

  return {
    add: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    emit: (data) => {
      for (const listener of listeners) {
        try {
          listener(data);
        } catch (error) {
          logger.warn(`[ws] a ${eventType} listener failed`, error);
        }
      }
    },
  };
}

/** Create the Bot change broadcast registry a runtime owns. */
export const createBotsChangedChannel = (): BotsChangedChannel =>
  createBroadcastChannel<BotsChangedData>(BOTS_CHANGED_MESSAGE_TYPE);

/** Create the Deliverable change broadcast registry a runtime owns. */
export const createDeliverablesChangedChannel =
  (): DeliverablesChangedChannel =>
    createBroadcastChannel<DeliverablesChangedData>(
      DELIVERABLES_CHANGED_MESSAGE_TYPE
    );

/** Create the Workspace Trust safe-mode notice broadcast registry a runtime owns. */
export const createWorkspaceTrustNoticeChannel =
  (): WorkspaceTrustNoticeChannel =>
    createBroadcastChannel<WorkspaceTrustNoticeData>(
      WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE
    );

/**
 * 回答一条已经校验过的消息。
 *
 * @param websocket - 已经升级的连接。
 * @param message - 客户端发来的消息。
 */
const respond = (websocket: WebSocket, message: ChannelMessage): void => {
  if (message.type === HELLO_MESSAGE_TYPE) {
    websocket.send(encodeChannelMessage({ type: WORLD_MESSAGE_TYPE }));

    return;
  }

  logger.warn(`[ws] unsupported message type "${message.type}"`);
  websocket.send(
    encodeChannelMessage({
      data: { message: `unsupported message type "${message.type}"` },
      type: ERROR_MESSAGE_TYPE,
    })
  );
};

/**
 * Upgrade and drive one authenticated `/api/ws` channel connection.
 *
 * @param websocket - Upgraded WebSocket connection.
 * @param outboxChannels - Outbox channel registry owned by the active runtime.
 */
export const upgradeChannel = (
  websocket: WebSocket,
  outboxChannels: OutboxChannels,
  botsChanged: BotsChangedChannel,
  deliverablesChanged?: DeliverablesChangedChannel,
  workspaceTrustNotices?: WorkspaceTrustNoticeChannel
): void => {
  /** 这条连接退出时取消订阅；没订阅过就是空的。 */
  let unsubscribe: (() => void) | undefined;

  const unsubscribeBots = botsChanged.add((data) => {
    if (websocket.readyState !== WEBSOCKET_OPEN) {
      return;
    }

    websocket.send(
      encodeChannelMessage({ data, type: BOTS_CHANGED_MESSAGE_TYPE })
    );
  });

  const unsubscribeDeliverables = deliverablesChanged?.add((data) => {
    if (websocket.readyState !== WEBSOCKET_OPEN) {
      return;
    }

    websocket.send(
      encodeChannelMessage({ data, type: DELIVERABLES_CHANGED_MESSAGE_TYPE })
    );
  });

  const unsubscribeTrustNotices = workspaceTrustNotices?.add((data) => {
    if (websocket.readyState !== WEBSOCKET_OPEN) {
      return;
    }

    websocket.send(
      encodeChannelMessage({
        data,
        type: WORKSPACE_TRUST_NOTICE_MESSAGE_TYPE,
      })
    );
  });

  websocket.on("close", () => {
    unsubscribe?.();
    unsubscribe = undefined;
    unsubscribeBots();
    unsubscribeDeliverables?.();
    unsubscribeTrustNotices?.();
  });

  websocket.on("message", (data, isBinary) => {
    if (isBinary) {
      websocket.close(1003, "text messages required");

      return;
    }

    let message: ChannelMessage;

    try {
      message = parseChannelMessage(frameText(data));
    } catch (error) {
      // 客户端发错帧是它的错，不是服务的故障：只记一行动作，不打印调用栈。
      logger.warn(
        `[ws] invalid channel message: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      websocket.close(1008, "invalid message");

      return;
    }

    if (message.type === OUTBOX_SUBSCRIBE_MESSAGE_TYPE) {
      unsubscribe ??= outboxChannels.add((items) => {
        // 推的时候连接可能刚好在关：丢掉这一条，投递器已经记过账，不会重推。
        if (websocket.readyState !== WEBSOCKET_OPEN) {
          return;
        }

        websocket.send(
          encodeChannelMessage({
            data: { items },
            type: OUTBOX_NOTIFY_MESSAGE_TYPE,
          })
        );
      });

      return;
    }

    if (message.type === OUTBOX_ACK_MESSAGE_TYPE) {
      try {
        outboxChannels.ack(parseOutboxAck(message.data).ids);
      } catch (error) {
        logger.warn(
          `[ws] invalid outbox ack: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
        websocket.close(1008, "invalid message");
      }

      return;
    }

    respond(websocket, message);
  });
};
