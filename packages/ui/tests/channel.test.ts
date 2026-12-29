import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { WS_AUTH_SUBPROTOCOL } from "@workspace/shared/constants";
import { afterEach, describe, expect, test, vi } from "vitest";

import { invalidateBots, subscribeBotsChanged } from "../src/lib/bots-changed";
import { storeAccessToken } from "../src/lib/transport/access-token";
import { openChannel } from "../src/lib/transport/channel";
import type { Channel } from "../src/lib/transport/channel";
import { useChannelStore } from "../src/stores/channel";
import { installStorage, memoryStorage } from "./support/memory-storage";

/**
 * The client half of the protocol: the address comes from the document origin,
 * the Access Token rides as a subprotocol, every `open` sends hello, a parsed
 * world reaches the caller, `send` uses the same connection, and a frame that
 * does not parse closes it.
 *
 * A fake socket stands in for the browser; these cases verify protocol actions,
 * not the network. partysocket owns reconnection and is not retested here.
 */

type Listener = (event: {
  readonly code?: number;
  readonly data?: unknown;
}) => void;

class FakeSocket {
  static readonly instances: FakeSocket[] = [];

  readonly sent: string[] = [];
  readonly closed: (number | undefined)[] = [];
  readonly protocols: readonly string[] | undefined;
  readonly url: string;
  readonly #listeners = new Map<string, Set<Listener>>();
  readyState = 0;
  binaryType = "blob";

  constructor(url: string, protocols?: readonly string[]) {
    this.url = url;
    this.protocols = protocols;
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.#listeners.get(type) ?? new Set<Listener>();

    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closed.push(code);
    this.emit("close", { code: code ?? 1000 });
  }

  /** 模拟底层连接上的事件；`readyState` 跟着变，partysocket 靠它判断能不能发。 */
  emit(
    type: string,
    event: { readonly code?: number; readonly data?: unknown } = {}
  ): void {
    if (type === "open") {
      this.readyState = 1;
    }

    if (type === "close") {
      this.readyState = 3;
    }

    // partysocket 会用 `event.type` 重建事件，缺了它监听器就收不到。
    const payload = { ...event, type };

    for (const listener of this.#listeners.get(type) ?? []) {
      listener(payload);
    }
  }
}

const originalDocument = globalThis.document;
const originalWebSocket = globalThis.WebSocket;
const originalDesktop = (globalThis as { aifyDesktop?: unknown }).aifyDesktop;
const originalLocalStorage = (globalThis as { localStorage?: unknown })
  .localStorage;

const installBrowser = (token?: string): void => {
  FakeSocket.instances.length = 0;
  Reflect.deleteProperty(globalThis, "aifyDesktop");
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { baseURI: "http://127.0.0.1:3000/" },
  });
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeSocket,
  });
  installStorage(memoryStorage());

  if (token !== undefined) {
    storeAccessToken(token);
  }
};

const restoreBrowser = (): void => {
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: originalDocument,
  });
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: originalWebSocket,
  });
  Object.defineProperty(globalThis, "aifyDesktop", {
    configurable: true,
    value: originalDesktop,
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: originalLocalStorage,
  });
};

/** partysocket 在下一个宏任务里才建底层连接，这里等它出现。 */
const nextSocket = async (): Promise<FakeSocket> => {
  await vi.waitFor(() => {
    expect(FakeSocket.instances.length).toBeGreaterThan(0);
  });

  const socket = FakeSocket.instances.at(-1);

  if (socket === undefined) {
    throw new Error("no socket was created");
  }

  return socket;
};

const opened: Channel[] = [];

const open = (handlers: Parameters<typeof openChannel>[0]): Channel => {
  const channel = openChannel(handlers);

  opened.push(channel);

  return channel;
};

/** 每个用例之后收干净：关掉连接、清掉 store 状态、还原全局对象。 */
const cleanup = (): void => {
  for (const channel of opened.splice(0)) {
    channel.close();
  }

  useChannelStore.getState().disconnect();
  useChannelStore.setState({ lastMessage: undefined, status: "closed" });
  restoreBrowser();
};

describe("channel client", () => {
  afterEach(cleanup);
  test("offers no credential before this device has a token", async () => {
    installBrowser();

    open({ onMessage: () => {} });

    const socket = await nextSocket();

    // An empty subprotocol makes the constructor throw, so it must be absent.
    expect(socket.protocols).toBeUndefined();
  });

  test("offers this device's token as a subprotocol", async () => {
    installBrowser("token-1");

    open({ onMessage: () => {} });

    const socket = await nextSocket();

    // A browser cannot set a header on an upgrade, so the token is the second
    // offered protocol. The first names the scheme.
    expect(socket.protocols).toStrictEqual([WS_AUTH_SUBPROTOCOL, "token-1"]);
  });

  test("dials the channel on the document origin", async () => {
    installBrowser();

    open({ onMessage: () => {} });

    const socket = await nextSocket();

    expect(socket.url).toBe("ws://127.0.0.1:3000/api/ws");
  });

  test("uses the address the desktop shell supplies", async () => {
    installBrowser();
    Object.defineProperty(globalThis, "aifyDesktop", {
      configurable: true,
      value: {
        channelUrl: () => Promise.resolve("ws://127.0.0.1:18086/api/ws"),
      },
    });

    open({ onMessage: () => {} });

    const socket = await nextSocket();

    // Neither address carries a credential: the token travels as a subprotocol.
    expect(socket.url).toBe("ws://127.0.0.1:18086/api/ws");
  });

  test("sends hello as soon as the socket opens", async () => {
    installBrowser();

    open({ onMessage: () => {} });

    const socket = await nextSocket();

    socket.emit("open");

    expect(socket.sent).toStrictEqual(['{"type":"hello"}']);
  });

  test("hands a parsed world to the caller", async () => {
    installBrowser();

    const received: string[] = [];

    open({
      onMessage: (message) => {
        received.push(message.type);
      },
    });

    const socket = await nextSocket();

    socket.emit("open");
    socket.emit("message", { data: '{"type":"world"}' });

    expect(received).toStrictEqual(["world"]);
  });

  test("sends a caller message on the same connection", async () => {
    installBrowser();

    const channel = open({ onMessage: () => {} });
    const socket = await nextSocket();

    socket.emit("open");
    channel.send({ data: { n: 1 }, type: "ping" });

    expect(socket.sent).toStrictEqual([
      '{"type":"hello"}',
      '{"type":"ping","data":{"n":1}}',
    ]);
  });

  test("closes the socket on a malformed frame", async () => {
    installBrowser();

    open({ onMessage: () => {} });

    const socket = await nextSocket();

    socket.emit("message", { data: "not json" });

    expect(socket.closed).toStrictEqual([1008]);
  });

  test("reports the close code", async () => {
    installBrowser();

    const codes: number[] = [];

    const channel = open({
      onClose: (code) => {
        codes.push(code);
      },
      onMessage: () => {},
    });

    await nextSocket();
    channel.close();

    expect(codes).toContain(1000);
  });
});

describe("channel store", () => {
  afterEach(cleanup);
  test("connect reports the connection status", async () => {
    installBrowser();

    useChannelStore.getState().connect();

    const socket = await nextSocket();

    expect(useChannelStore.getState().status).toBe("closed");

    socket.emit("open");

    expect(useChannelStore.getState().status).toBe("open");
  });

  test("keeps the last message", async () => {
    installBrowser();

    useChannelStore.getState().connect();

    const socket = await nextSocket();

    socket.emit("open");
    socket.emit("message", { data: '{"type":"world"}' });

    expect(useChannelStore.getState().lastMessage).toStrictEqual({
      type: "world",
    });
  });

  test("sends through the shared connection", async () => {
    installBrowser();

    useChannelStore.getState().connect();

    const socket = await nextSocket();

    socket.emit("open");
    useChannelStore.getState().send({ type: "ping" });

    expect(socket.sent).toStrictEqual(['{"type":"hello"}', '{"type":"ping"}']);
  });

  test("disconnect closes the connection", async () => {
    installBrowser();

    useChannelStore.getState().connect();

    await nextSocket();
    useChannelStore.getState().disconnect();

    expect(useChannelStore.getState().status).toBe("closed");
  });

  test("ignores a send before connect", () => {
    installBrowser();

    useChannelStore.getState().send({ type: "ping" });

    expect(FakeSocket.instances).toHaveLength(0);
  });

  test("delivers two messages in one tick to a direct listener", async () => {
    installBrowser();

    useChannelStore.getState().connect();

    const socket = await nextSocket();

    socket.emit("open");
    const seen: string[] = [];
    const stop = useChannelStore.getState().listen((message) => {
      seen.push(JSON.stringify(message));
    });

    try {
      socket.emit("message", {
        data: '{"type":"bots.changed","data":{"action":"created","botId":"b1"}}',
      });
      socket.emit("message", {
        data: '{"type":"bots.changed","data":{"action":"updated","botId":"b1"}}',
      });
    } finally {
      stop();
    }

    expect(seen).toStrictEqual([
      '{"data":{"action":"created","botId":"b1"},"type":"bots.changed"}',
      '{"data":{"action":"updated","botId":"b1"},"type":"bots.changed"}',
    ]);
  });

  test("a Bot change invalidates the list, the candidates, and the open Bot", async () => {
    installBrowser();

    const queryClient = new QueryClient();
    queryClient.setQueryData(["list_bots"], []);
    queryClient.setQueryData(["bot-delegation-candidates", "b1"], []);
    queryClient.setQueryData(["bot", "b1"], {});
    queryClient.setQueryData(["bot", "b2"], {});

    const stop = subscribeBotsChanged(queryClient);
    useChannelStore.getState().connect();

    const socket = await nextSocket();

    socket.emit("open");

    try {
      socket.emit("message", {
        data: '{"type":"bots.changed","data":{"action":"updated","botId":"b1"}}',
      });

      expect(
        queryClient.getQueryState(["list_bots"])?.isInvalidated
      ).toBeTruthy();
      expect(
        queryClient.getQueryState(["bot-delegation-candidates", "b1"])
          ?.isInvalidated
      ).toBeTruthy();
      expect(
        queryClient.getQueryState(["bot", "b1"])?.isInvalidated
      ).toBeTruthy();
      // A typed message names one Bot; the other Bot's view stays as it is.
      expect(
        queryClient.getQueryState(["bot", "b2"])?.isInvalidated
      ).toBeFalsy();
    } finally {
      stop();
      queryClient.clear();
    }
  });

  test("a deleted Bot removes inactive caches without refetching an active Bot", async () => {
    const queryClient = new QueryClient();
    let fetches = 0;
    const observer = new QueryObserver(queryClient, {
      queryKey: ["bot", "b1"],
      queryFn: () => {
        fetches += 1;
        return Promise.resolve({ id: "b1" });
      },
    });
    const unsubscribe = observer.subscribe(() => {});
    queryClient.setQueryData(["capability-assignments"], { bots: [] });
    queryClient.setQueryData(["bot", "b2"], { id: "b2" });
    queryClient.setQueryData(["bot-skills", "b2"], {});
    queryClient.setQueryData(["bot-mcp-status", "b2"], {});

    await vi.waitFor(() => {
      expect(queryClient.getQueryState(["bot", "b1"])?.data).toStrictEqual({
        id: "b1",
      });
    });

    invalidateBots(queryClient, { action: "deleted", botId: "b1" });
    invalidateBots(queryClient, { action: "deleted", botId: "b2" });

    expect(fetches).toBe(1);
    expect({
      activeInvalidated: queryClient.getQueryState(["bot", "b1"])
        ?.isInvalidated,
      activeData: queryClient.getQueryState(["bot", "b1"])?.data,
      bot: queryClient.getQueryState(["bot", "b2"]),
      skills: queryClient.getQueryState(["bot-skills", "b2"]),
      mcp: queryClient.getQueryState(["bot-mcp-status", "b2"]),
      assignmentsInvalidated: queryClient.getQueryState([
        "capability-assignments",
      ])?.isInvalidated,
    }).toStrictEqual({
      activeInvalidated: false,
      activeData: { id: "b1" },
      bot: undefined,
      skills: undefined,
      mcp: undefined,
      assignmentsInvalidated: true,
    });

    unsubscribe();
    queryClient.clear();
  });
});
