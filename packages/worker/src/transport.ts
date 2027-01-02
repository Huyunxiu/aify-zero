/**
 * Concrete `WorkerTransport` adapters for in-process pairs and WebSocket connections.
 */
import type { WorkerTransport } from "./protocol";

/**
 * Create a connected in-process transport pair.
 *
 * Delivers frames asynchronously via microtasks so local bindings and tests
 * exercise the exact same serialization and stream ordering as network sockets.
 */
export function createInProcessTransportPair(): [
  WorkerTransport,
  WorkerTransport,
] {
  let closed = false;
  const listenersA = new Set<(frame: Uint8Array) => void>();
  const listenersB = new Set<(frame: Uint8Array) => void>();
  const closeA = new Set<(reason?: string) => void>();
  const closeB = new Set<(reason?: string) => void>();

  const fireClose = (reason?: string): void => {
    if (closed) {
      return;
    }
    closed = true;
    for (const listener of closeA) {
      listener(reason);
    }
    for (const listener of closeB) {
      listener(reason);
    }
  };

  const makeSide = (
    ownFrames: Set<(frame: Uint8Array) => void>,
    peerFrames: Set<(frame: Uint8Array) => void>,
    ownClose: Set<(reason?: string) => void>
  ): WorkerTransport => ({
    send(frame: Uint8Array): void {
      if (closed) {
        return;
      }
      // Copy so callers reusing buffers cannot mutate queued frames.
      const copy = new Uint8Array(frame);
      queueMicrotask(() => {
        if (closed) {
          return;
        }
        for (const listener of peerFrames) {
          listener(copy);
        }
      });
    },
    onFrame(listener: (frame: Uint8Array) => void): () => void {
      ownFrames.add(listener);
      return () => {
        ownFrames.delete(listener);
      };
    },
    onClose(listener: (reason?: string) => void): () => void {
      ownClose.add(listener);
      return () => {
        ownClose.delete(listener);
      };
    },
    close(_code?: number, reason?: string): void {
      fireClose(reason);
    },
  });

  return [
    makeSide(listenersA, listenersB, closeA),
    makeSide(listenersB, listenersA, closeB),
  ];
}

/** Minimal interface matching Node's `ws` server/client sockets. */
export interface NodeWsLike {
  readonly readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  on(
    event: "message",
    listener: (data: unknown, isBinary?: boolean) => void
  ): void;
  on(event: "close", listener: (code: number, reason: Buffer) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
}

/** Minimal interface matching standard WHATWG / Node 22 built-in `WebSocket`. */
export interface WebSocketLike {
  readonly readyState: number;
  binaryType: string;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void
  ): void;
  addEventListener(
    type: "close",
    listener: (event: { code: number; reason: string }) => void
  ): void;
  addEventListener(type: "error", listener: () => void): void;
}

const WS_OPEN = 1;

function isNodeWs(socket: NodeWsLike | WebSocketLike): socket is NodeWsLike {
  return "on" in socket && typeof socket.on === "function";
}

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (Array.isArray(data)) {
    const buffers = data.filter(
      (chunk): chunk is Uint8Array => chunk instanceof Uint8Array
    );
    return Buffer.concat(buffers);
  }
  return null;
}

/** Adapt either a `ws` WebSocket or a Node 22 built-in `WebSocket` to `WorkerTransport`. */
export function createWebSocketTransport(
  socket: NodeWsLike | WebSocketLike
): WorkerTransport {
  const frameListeners = new Set<(frame: Uint8Array) => void>();
  const closeListeners = new Set<(reason?: string) => void>();
  let closed = false;

  const notifyClose = (reason?: string): void => {
    if (closed) {
      return;
    }
    closed = true;
    for (const listener of closeListeners) {
      listener(reason);
    }
  };

  let blobQueue: Promise<void> = Promise.resolve();

  const dispatchData = (raw: unknown): void => {
    if (typeof Blob !== "undefined" && raw instanceof Blob) {
      blobQueue = blobQueue
        .then(async () => {
          const buf = await raw.arrayBuffer();
          if (closed) {
            return;
          }
          const bytes = new Uint8Array(buf);
          for (const listener of frameListeners) {
            listener(bytes);
          }
        })
        .catch(() => undefined);
      return;
    }
    const bytes = toUint8Array(raw);
    if (bytes === null) {
      return;
    }
    for (const listener of frameListeners) {
      listener(bytes);
    }
  };

  if (isNodeWs(socket)) {
    socket.on("message", (data) => {
      dispatchData(data);
    });
    socket.on("close", (code, reason) => {
      const reasonText =
        Buffer.isBuffer(reason) && reason.byteLength > 0
          ? reason.toString("utf-8")
          : `closed (${String(code)})`;
      notifyClose(reasonText);
    });
    socket.on("error", (error) => {
      notifyClose(error.message);
    });
  } else {
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event) => {
      dispatchData(event.data);
    });
    socket.addEventListener("close", (event) => {
      const reasonText =
        event.reason.length > 0
          ? event.reason
          : `closed (${String(event.code)})`;
      notifyClose(reasonText);
    });
    socket.addEventListener("error", () => {
      notifyClose("websocket error");
    });
  }

  return {
    send(frame: Uint8Array): void {
      if (closed || socket.readyState !== WS_OPEN) {
        return;
      }
      socket.send(frame);
    },
    onFrame(listener: (frame: Uint8Array) => void): () => void {
      frameListeners.add(listener);
      return () => {
        frameListeners.delete(listener);
      };
    },
    onClose(listener: (reason?: string) => void): () => void {
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    close(code?: number, reason?: string): void {
      if (!closed && socket.readyState <= WS_OPEN) {
        try {
          socket.close(code, reason);
        } catch {
          // Ignore close errors on already-closing sockets.
        }
      }
      notifyClose(reason);
    },
  };
}
