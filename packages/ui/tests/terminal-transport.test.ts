/**
 * The terminal's socket, as the page opens it.
 *
 * A browser cannot set a header on an upgrade, so the Access Token has to travel
 * as a subprotocol. This adapter exists because `@wterm/core`'s transport cannot
 * offer one; if it stopped offering it, the terminal would answer 401 only in a
 * running app, where no other test looks.
 */
import { WS_AUTH_SUBPROTOCOL } from "@workspace/shared/constants";
import { afterEach, describe, expect, test } from "vitest";

import { TerminalTransport } from "../src/blocks/session-panel/terminal-transport";

type Listener = (event: unknown) => void;

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static readonly instances: FakeSocket[] = [];

  readonly closed: (number | undefined)[] = [];
  readonly protocols: readonly string[] | undefined;
  readonly sent: (ArrayBuffer | string)[] = [];
  readonly url: string;
  readonly #listeners = new Map<string, Set<Listener>>();
  binaryType = "blob";
  readyState = FakeSocket.CONNECTING;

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

  send(data: ArrayBuffer | string): void {
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closed.push(code);
    this.readyState = FakeSocket.CLOSED;
  }

  /** Simulate one event on the underlying connection. */
  emit(type: string, event: unknown = {}): void {
    if (type === "open") {
      this.readyState = FakeSocket.OPEN;
    }

    if (type === "close") {
      this.readyState = FakeSocket.CLOSED;
    }

    for (const listener of this.#listeners.get(type) ?? []) {
      listener({ ...(event as object), type });
    }
  }
}

const originalWebSocket = globalThis.WebSocket;

const install = (): void => {
  FakeSocket.instances.length = 0;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    value: FakeSocket,
  });
};

/** The one socket the transport opened. */
const socketOf = (): FakeSocket => {
  const socket = FakeSocket.instances.at(-1);

  if (socket === undefined) {
    throw new Error("the transport opened no socket");
  }

  return socket;
};

describe("terminal transport", () => {
  afterEach(() => {
    Object.defineProperty(globalThis, "WebSocket", {
      configurable: true,
      value: originalWebSocket,
    });
  });

  test("offers no credential while the caller has none", () => {
    install();

    new TerminalTransport({
      url: "ws://127.0.0.1:3000/api/terminal",
    }).connect();

    // An empty subprotocol makes the constructor throw, so it must be absent.
    expect(socketOf().protocols).toBeUndefined();
  });

  test("offers the token as a subprotocol and asks for bytes", () => {
    install();

    new TerminalTransport({
      token: "token-1",
      url: "ws://127.0.0.1:3000/api/terminal",
    }).connect();

    const socket = socketOf();

    expect(socket.url).toBe("ws://127.0.0.1:3000/api/terminal");
    expect(socket.protocols).toStrictEqual([WS_AUTH_SUBPROTOCOL, "token-1"]);
    expect(socket.binaryType).toBe("arraybuffer");
  });

  test("holds a frame until the socket opens, then sends it in order", () => {
    install();

    const transport = new TerminalTransport({
      token: "token-1",
      url: "ws://127.0.0.1:3000/api/terminal",
    });

    transport.connect();

    const socket = socketOf();

    transport.send("first");
    transport.send(new Uint8Array([1, 2, 3]));

    expect(socket.sent).toHaveLength(0);

    socket.emit("open");

    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[0]).toBe("first");
    expect(new Uint8Array(socket.sent[1] as ArrayBuffer)).toStrictEqual(
      new Uint8Array([1, 2, 3])
    );
  });

  test("hands text and bytes to the caller", () => {
    install();

    const received: (string | Uint8Array)[] = [];

    new TerminalTransport({
      onData: (data) => {
        received.push(data);
      },
      token: "token-1",
      url: "ws://127.0.0.1:3000/api/terminal",
    }).connect();

    const socket = socketOf();

    socket.emit("message", { data: "control" });
    socket.emit("message", { data: new Uint8Array([7, 8]).buffer });

    expect(received[0]).toBe("control");
    expect(received[1]).toStrictEqual(new Uint8Array([7, 8]));
  });

  test("drops what it held when the caller closes", () => {
    install();

    const transport = new TerminalTransport({
      token: "token-1",
      url: "ws://127.0.0.1:3000/api/terminal",
    });

    transport.connect();

    const socket = socketOf();

    transport.send("held");
    transport.close();

    expect(socket.closed).toHaveLength(1);

    socket.emit("open");

    // A closed terminal must not flush a frame it produced before the close.
    expect(socket.sent).toHaveLength(0);
  });

  test("reports a failed connection", () => {
    install();

    let failed = false;

    new TerminalTransport({
      onError: () => {
        failed = true;
      },
      token: "token-1",
      url: "ws://127.0.0.1:3000/api/terminal",
    }).connect();

    socketOf().emit("error");

    expect(failed).toBeTruthy();
  });
});
