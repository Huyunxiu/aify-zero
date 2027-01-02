/**
 * The WebSocket layer: upgrade, authenticate, and hand over.
 *
 * Two paths:
 *
 * - `/api/ws`: the application channel of `{ type, data }` text messages.
 * - `/api/terminal`: a terminal session, binary input and output plus text control
 *   messages. It starts a real shell.
 *
 * A browser cannot set a header on a WebSocket upgrade, so the Access Token
 * travels as a subprotocol: the client offers `["bearer", <token>]` and the server
 * answers with `bearer`. The upgrade is refused before it becomes a socket, so a
 * request without a working token never reaches a handler.
 *
 * `serve()` from `@hono/node-server` returns the node `http.Server`, but it only
 * registers a listener for ordinary requests. The upgrade event is taken over
 * here.
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";

import { WS_AUTH_SUBPROTOCOL } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { TERMINAL_MAX_DIMENSION } from "@workspace/shared/terminal-protocol";
import {
  createWebSocketTransport,
  WORKER_WEBSOCKET_PATH,
} from "@workspace/worker";
import type { NodeWsLike } from "@workspace/worker";
import { WebSocketServer } from "ws";
import type { RawData, WebSocket } from "ws";

import { ApiError } from "./errors";
import type { ServerRuntime } from "./runtime";
import type { SpawnShellPty } from "./terminal/pty";
import { acceptTerminal } from "./terminal/session";
import type { TerminalTransport } from "./terminal/session";
import { upgradeChannel } from "./ws-channel";

/** 应用通道。 */
export const WEBSOCKET_CHANNEL_PATH = "/api/ws";

/** 终端通道。 */
export const TERMINAL_WEBSOCKET_PATH = "/api/terminal";

export { WORKER_WEBSOCKET_PATH };

/** Maximum Worker RPC frame size: 32 MiB for binary file transfers. */
const WORKER_FRAME_LIMIT = 32 * 1024 * 1024;

/** 一条终端帧的上限：1 MiB 输入加 1 字节标签。 */
const TERMINAL_FRAME_LIMIT = 1024 * 1024 + 1;

/** 默认最多同时保留 8 个终端 shell。 */
const DEFAULT_MAX_TERMINAL_SESSIONS = 8;

/** `ws` 的 OPEN 状态码；只比较数字，避免在类型层引入运行时值。 */
const WEBSOCKET_OPEN = 1;

/** 终端升级选项。 */
export interface TerminalWebSocketOptions {
  /** 并发上限；测试可以调小。 */
  readonly maxSessions?: number;
  /** 会话工作目录解析；测试注入固定目录。 */
  readonly resolveCwd?: (sessionId: string) => Promise<string>;
  /** PTY 工厂；测试注入假实现。 */
  readonly spawn?: SpawnShellPty;
}

/** Options for both channels. */
export interface WebSocketOptions {
  /** Server runtime owning outbox channels, identity, and workspace resolution. */
  readonly runtime: ServerRuntime;
  /** Terminal channel injection points. */
  readonly terminal?: TerminalWebSocketOptions;
  /** Optional peer-address guard enforced when LAN access is toggled off at runtime. */
  readonly allowRemoteAddress?: (remoteAddress: string | undefined) => boolean;
}

/** The result of one upgrade authentication: allowed, or the status to answer. */
type UpgradeAuth =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 401 };

/**
 * Read the Access Token the client offered as a subprotocol.
 *
 * The client sends `Sec-WebSocket-Protocol: bearer, <token>`. Only the `bearer`
 * scheme is accepted; anything else is no credential at all.
 *
 * @param request - The upgrade request.
 */
const readSubprotocolToken = (request: IncomingMessage): string | undefined => {
  const raw = request.headers["sec-websocket-protocol"];
  const offered = (Array.isArray(raw) ? raw.join(",") : (raw ?? ""))
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

  const [scheme, token] = offered;

  return scheme === WS_AUTH_SUBPROTOCOL && token !== undefined
    ? token
    : undefined;
};

/**
 * Build the headers the identity service reads.
 *
 * The token arrives as a subprotocol, so it is moved into `Authorization` before
 * the check. HTTP and upgrade then run the same rule, and a client that can call
 * the API can always open a channel.
 *
 * @param request - The upgrade request.
 */
const toWebHeaders = (request: IncomingMessage): Headers => {
  const headers = new Headers();
  const token = readSubprotocolToken(request);

  if (token !== undefined) {
    headers.set("authorization", `Bearer ${token}`);
  }

  return headers;
};

/**
 * Read a Computer Token offered by a Worker over either `Authorization: Bearer`
 * or `Sec-WebSocket-Protocol: bearer, <token>`.
 */
const readWorkerUpgradeToken = (
  request: IncomingMessage
): string | undefined => {
  const authHeader = request.headers.authorization;
  if (typeof authHeader === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const headerToken = match?.[1]?.trim();
    if (headerToken !== undefined && headerToken.length > 0) {
      return headerToken;
    }
  }
  return readSubprotocolToken(request);
};

/**
 * Choose the subprotocol to answer with.
 *
 * The browser aborts the handshake unless the server echoes one of the protocols
 * it offered, so the scheme name goes back and the token does not.
 *
 * @param protocols - The protocols the client offered.
 */
const selectSubprotocol = (protocols: Set<string>): string | false =>
  protocols.has(WS_AUTH_SUBPROTOCOL) ? WS_AUTH_SUBPROTOCOL : false;

/**
 * Authenticate one upgrade.
 *
 * @param request - The upgrade request.
 * @param options - The runtime that owns the identity service.
 * @returns Allowed, or the status to answer.
 */
const authorizeUpgrade = async (
  request: IncomingMessage,
  options: WebSocketOptions
): Promise<UpgradeAuth> => {
  const identity = await options.runtime.auth.resolve(toWebHeaders(request));

  return identity === undefined ? { ok: false, status: 401 } : { ok: true };
};

/**
 * 手写一个 HTTP 拒绝响应。此时 socket 还没有交给 `ws`，只能自己回话。
 *
 * @param socket - 尚未升级的 TCP 连接。
 * @param status - 拒绝状态码。
 */
const rejectUpgrade = (socket: Duplex, status: number): void => {
  const reasons: Record<number, string> = {
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    409: "Conflict",
    429: "Too Many Requests",
    500: "Internal Server Error",
    501: "Not Implemented",
  };

  socket.end(
    [
      `HTTP/1.1 ${String(status)} ${reasons[status] ?? "Error"}`,
      "Connection: close",
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n")
  );
};

/**
 * 解析一个尺寸查询参数。
 *
 * @param raw - 查询参数原值。
 * @param fallback - 缺省值。
 * @returns 合法尺寸；非法时为 `null`。
 */
const parseDimension = (
  raw: string | null,
  fallback: number
): number | null => {
  if (raw === null || raw === "") {
    return fallback;
  }

  const value = Number(raw);

  return Number.isInteger(value) &&
    value >= 1 &&
    value <= TERMINAL_MAX_DIMENSION
    ? value
    : null;
};

/** `ws` 交过来的帧数据可能是 Buffer、ArrayBuffer，也可能是一串 Buffer。 */
const toBytes = (data: RawData): Uint8Array => {
  if (Array.isArray(data)) {
    return Buffer.concat(data);
  }

  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }

  return data;
};

/**
 * 把 `ws` 包成会话层认识的传输接口。
 *
 * @param websocket - 已经升级的连接。
 * @returns 终端会话使用的适配器。
 */
const toTerminalTransport = (websocket: WebSocket): TerminalTransport => ({
  get bufferedAmount() {
    return websocket.bufferedAmount;
  },
  close(code: number, reason: string): void {
    websocket.close(code, reason);
  },
  onClose(listener: () => void): void {
    websocket.on("close", () => {
      listener();
    });
  },
  onMessage(listener: (data: Uint8Array, isBinary: boolean) => void): void {
    websocket.on("message", (data, isBinary) => {
      listener(toBytes(data), isBinary);
    });
  },
  send(data: Uint8Array | string): void {
    if (websocket.readyState === WEBSOCKET_OPEN) {
      websocket.send(data);
    }
  },
});

/**
 * 关闭一个已经挂好的 WebSocketServer。
 *
 * 关闭流程里没有等待的余地：连接不主动退出就硬断，否则会拖住进程退出。
 *
 * @param websocketServer - 要关闭的 server。
 */
const closeWebSocketServer = async (
  websocketServer: WebSocketServer
): Promise<void> => {
  for (const client of websocketServer.clients) {
    client.terminate();
  }

  await new Promise<void>((resolve, reject) => {
    websocketServer.close((error) => {
      if (error) {
        reject(error);

        return;
      }

      resolve();
    });
  });
};

/**
 * 把应用通道挂到一个已经监听的 HTTP server 上。
 *
 * @param server - `@hono/node-server` 启动的那个 server。
 * @param options - 令牌来源和终端注入点；默认读进程配置。
 * @returns 关闭通道并等到所有连接退出的函数。
 */
export const attachWebSocket = (
  server: Server,
  options: WebSocketOptions
): (() => Promise<void>) => {
  const { runtime, terminal = {} } = options;
  const channelServer = new WebSocketServer({
    handleProtocols: selectSubprotocol,
    noServer: true,
  });
  const terminalServer = new WebSocketServer({
    handleProtocols: selectSubprotocol,
    maxPayload: TERMINAL_FRAME_LIMIT,
    noServer: true,
  });
  const workerServer = new WebSocketServer({
    handleProtocols: selectSubprotocol,
    maxPayload: WORKER_FRAME_LIMIT,
    noServer: true,
  });
  const terminalClients = new Set<WebSocket>();
  const maxSessions = terminal.maxSessions ?? DEFAULT_MAX_TERMINAL_SESSIONS;

  const handleTerminalUpgrade = async (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    url: URL
  ): Promise<void> => {
    const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";

    if (sessionId === "" || sessionId.length > 128) {
      rejectUpgrade(socket, 400);

      return;
    }

    const cols = parseDimension(url.searchParams.get("cols"), 80);
    const rows = parseDimension(url.searchParams.get("rows"), 24);

    if (cols === null || rows === null) {
      rejectUpgrade(socket, 400);

      return;
    }

    if (terminalClients.size >= maxSessions) {
      rejectUpgrade(socket, 429);

      return;
    }

    let cwd: string;
    let spawn: SpawnShellPty;

    try {
      if (terminal.resolveCwd !== undefined && terminal.spawn !== undefined) {
        cwd = await terminal.resolveCwd(sessionId);
        ({ spawn } = terminal);
      } else {
        const workspace = await runtime.resolveSessionWorkspace(sessionId);
        cwd =
          terminal.resolveCwd === undefined
            ? workspace.primaryDir
            : await terminal.resolveCwd(sessionId);
        if (terminal.spawn !== undefined) {
          ({ spawn } = terminal);
        } else {
          const openPty = workspace.sandbox.openPty?.bind(workspace.sandbox);
          if (openPty === undefined) {
            rejectUpgrade(socket, 501);
            return;
          }
          spawn = (spawnOptions) => openPty(spawnOptions);
        }
      }
    } catch (error) {
      if (error instanceof ApiError) {
        rejectUpgrade(
          socket,
          error.status === 400 || error.status === 404 || error.status === 409
            ? error.status
            : 500
        );
      } else {
        logger.error("[ws] terminal workspace resolution failed", error);
        rejectUpgrade(socket, 500);
      }

      return;
    }

    if (socket.destroyed) {
      return;
    }

    terminalServer.handleUpgrade(request, socket, head, (websocket) => {
      terminalClients.add(websocket);
      websocket.once("close", () => {
        terminalClients.delete(websocket);
      });

      try {
        acceptTerminal(toTerminalTransport(websocket), {
          cols,
          cwd,
          rows,
          spawn,
        });
      } catch (error) {
        logger.error("[ws] terminal session failed", error);
        websocket.close(1011, "terminal failed");
      }
    });
  };

  server.on("upgrade", (request, socket, head) => {
    if (
      options.allowRemoteAddress !== undefined &&
      !options.allowRemoteAddress(request.socket.remoteAddress)
    ) {
      rejectUpgrade(socket, 403);
      return;
    }

    const url = new URL(request.url ?? "/", "http://aify.invalid");

    void (async () => {
      if (url.pathname === WORKER_WEBSOCKET_PATH) {
        const workerToken = readWorkerUpgradeToken(request);
        if (workerToken === undefined) {
          rejectUpgrade(socket, 401);
          return;
        }
        const computer =
          await runtime.computerService.authenticateWorkerToken(workerToken);
        if (computer === null) {
          rejectUpgrade(socket, 401);
          return;
        }
        if (socket.destroyed) {
          return;
        }
        workerServer.handleUpgrade(request, socket, head, (websocket) => {
          const transport = createWebSocketTransport(
            websocket as unknown as NodeWsLike
          );
          void runtime.computerHub
            .acceptWorkerConnection(computer.id, transport)
            .catch((error: unknown) => {
              logger.error(
                `[ws] worker connection failed for computer "${computer.id}"`,
                error
              );
              transport.close(1011, "worker handshake error");
            });
        });
        return;
      }

      if (
        url.pathname !== WEBSOCKET_CHANNEL_PATH &&
        url.pathname !== TERMINAL_WEBSOCKET_PATH
      ) {
        rejectUpgrade(socket, 404);

        return;
      }

      const auth = await authorizeUpgrade(request, options);

      if (!auth.ok) {
        rejectUpgrade(socket, auth.status);

        return;
      }

      if (socket.destroyed) {
        return;
      }

      if (url.pathname === WEBSOCKET_CHANNEL_PATH) {
        channelServer.handleUpgrade(request, socket, head, (websocket) => {
          try {
            upgradeChannel(
              websocket,
              runtime.outboxChannels,
              runtime.botsChanged,
              runtime.deliverablesChanged,
              runtime.workspaceTrustNotices
            );
          } catch (error) {
            logger.error("[ws] upgrade failed", error);
            websocket.close(1011, "upgrade failed");
          }
        });

        return;
      }

      await handleTerminalUpgrade(request, socket, head, url);
    })().catch((error: unknown) => {
      logger.error("[ws] upgrade failed", error);

      if (!socket.destroyed) {
        rejectUpgrade(socket, 500);
      }
    });
  });

  return async () => {
    await Promise.all([
      closeWebSocketServer(channelServer),
      closeWebSocketServer(terminalServer),
      closeWebSocketServer(workerServer),
    ]);
  };
};
