import { logger } from "@workspace/shared/logger";
import type { ChannelMessage } from "@workspace/shared/ws-protocol";
import { create } from "zustand";

import { openChannel } from "../lib/transport/channel";
import type { Channel } from "../lib/transport/channel";

/** 通道当前是否连得上。partysocket 会在断开后自己重连，所以这是瞬时状态。 */
export type ChannelStatus = "open" | "closed";

/** One listener of the channel: it sees every message, in order. */
export type ChannelListener = (message: ChannelMessage) => void;

interface ChannelState {
  /** 最近一次连接状态。 */
  readonly status: ChannelStatus;
  /** 服务端推来的最后一条消息。 */
  readonly lastMessage: ChannelMessage | undefined;
  /** 建连；重复调用不做任何事。 */
  connect: () => void;
  /** 关闭并停止重连。 */
  disconnect: () => void;
  /** 发一条消息；通道没建时记一条告警并丢弃。 */
  send: (message: ChannelMessage) => void;
  /**
   * Listen for every message as it arrives; the return stops listening.
   *
   * It is a direct subscription, not `lastMessage`: two messages in one tick
   * would both land in state, and a reader of state sees only the second one.
   */
  listen: (listener: ChannelListener) => () => void;
}

/**
 * 连接本身不放进 state：它不可序列化，也不需要触发重渲染。
 *
 * 放在模块作用域还有一个原因：发送方可能不是 React 组件（例如某个 store 的
 * action），它们用 `useChannelStore.getState().send()` 就够了，不必经过渲染树。
 */
let channel: Channel | undefined;

/** Direct listeners, outside the state, so no render batch can drop a message. */
const listeners = new Set<ChannelListener>();

/**
 * 应用通道的全局入口。
 *
 * 整个应用只有一条通道：`connect()` 在应用启动时调用一次，之后任何地方都从
 * 这里 `send()`，或者订阅 `status` / `lastMessage`。
 */
export const useChannelStore = create<ChannelState>((set) => ({
  lastMessage: undefined,
  status: "closed",

  connect: () => {
    if (channel !== undefined) {
      return;
    }

    try {
      channel = openChannel({
        onClose: () => {
          set({ status: "closed" });
        },
        onMessage: (message) => {
          for (const listener of listeners) {
            listener(message);
          }

          set({ lastMessage: message });
        },
        onOpen: () => {
          set({ status: "open" });
        },
      });
    } catch (error) {
      logger.error("[channel] not opened", error);
    }
  },

  disconnect: () => {
    const current = channel;

    channel = undefined;
    // partysocket 的 close() 会同步派发 close 事件，状态由 onClose 落定。
    current?.close();
  },

  listen: (listener) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  },

  send: (message) => {
    if (channel === undefined) {
      logger.warn("[channel] send ignored: channel is not connected");

      return;
    }

    channel.send(message);
  },
}));
