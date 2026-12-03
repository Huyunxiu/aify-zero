/**
 * The terminal's WebSocket, carrying the Access Token as a subprotocol.
 *
 * A browser cannot set a header on a WebSocket upgrade, so the token travels as a
 * subprotocol — the same rule the application channel uses. `@wterm/core`'s own
 * transport has no way to offer one, so this adapter provides the small surface the
 * terminal view needs: connect, send, close, and four callbacks.
 *
 * Frames sent before the socket opens are queued and flushed in order, because the
 * terminal sends its initial size immediately after `connect()`.
 */
import { WS_AUTH_SUBPROTOCOL } from "@workspace/shared/constants";

export interface TerminalTransportOptions {
  readonly url: string;
  /** The Access Token to offer; absent when this device holds none. */
  readonly token?: string;
  readonly onData?: (data: Uint8Array | string) => void;
  readonly onOpen?: () => void;
  readonly onClose?: () => void;
  readonly onError?: () => void;
}

/** Bytes or text, in the order the terminal produced them. */
type QueuedFrame = ArrayBuffer | string;

export class TerminalTransport {
  readonly #options: TerminalTransportOptions;
  readonly #queued: QueuedFrame[] = [];
  #socket: WebSocket | undefined;

  public constructor(options: TerminalTransportOptions) {
    this.#options = options;
  }

  /** Open the socket. Safe to call once. */
  public connect(): void {
    const { token, url } = this.#options;
    // An empty subprotocol is invalid, so a device with no token offers none.
    const socket =
      token === undefined
        ? new WebSocket(url)
        : new WebSocket(url, [WS_AUTH_SUBPROTOCOL, token]);

    socket.binaryType = "arraybuffer";

    socket.addEventListener("open", () => {
      for (const frame of this.#queued.splice(0)) {
        socket.send(frame);
      }

      this.#options.onOpen?.();
    });

    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      const { data } = event;

      if (typeof data === "string") {
        this.#options.onData?.(data);

        return;
      }

      if (data instanceof ArrayBuffer) {
        this.#options.onData?.(new Uint8Array(data));
      }
    });

    socket.addEventListener("close", () => {
      this.#options.onClose?.();
    });

    socket.addEventListener("error", () => {
      this.#options.onError?.();
    });

    this.#socket = socket;
  }

  /**
   * Send one frame, or hold it until the socket opens.
   *
   * @param data - Control text or terminal bytes.
   */
  public send(data: Uint8Array | string): void {
    const frame: QueuedFrame =
      typeof data === "string" ? data : new Uint8Array(data).slice().buffer;
    const socket = this.#socket;

    if (socket === undefined || socket.readyState === WebSocket.CONNECTING) {
      this.#queued.push(frame);

      return;
    }

    if (socket.readyState === WebSocket.OPEN) {
      socket.send(frame);
    }
  }

  /** Close the socket and drop anything still queued. */
  public close(): void {
    this.#queued.length = 0;
    this.#socket?.close();
    this.#socket = undefined;
  }
}
