/**
 * 一条终端会话：WebSocket 和 PTY 之间的双向泵。
 *
 * 这一层不认 `ws`，只认 `TerminalTransport`。现在它由 `/api/terminal` 的
 * 升级路径提供；以后如果多个二进制功能合到一条多路复用连接上，只需要换一个
 * 传输适配器，协议解析、背压和 PTY 生命周期都不用重写。
 */
import { logger } from "@workspace/shared/logger";
import {
  decodeTerminalFrame,
  encodeTerminalServerControl,
} from "@workspace/shared/terminal-protocol";
import type { TerminalServerControl } from "@workspace/shared/terminal-protocol";

import type { SpawnShellPty, TerminalPty, TerminalSubscription } from "./pty";

/** 会话层需要的传输能力。 */
export interface TerminalTransport {
  /** 已经排队但还没写进 socket 的字节数。 */
  readonly bufferedAmount: number;
  close(code: number, reason: string): void;
  onClose(listener: () => void): void;
  onMessage(listener: (data: Uint8Array, isBinary: boolean) => void): void;
  send(data: Uint8Array | string): void;
}

/** 建立一条终端会话需要的参数。 */
export interface TerminalSessionOptions {
  readonly cols: number;
  readonly cwd: string;
  readonly rows: number;
  readonly spawn: SpawnShellPty;
}

/** 会话句柄；关闭流程重复调用是安全的。 */
export interface TerminalSessionHandle {
  dispose(): void;
}

/** 输出积压到这个量就暂停 PTY，避免内存随输出一起涨。 */
const OUTPUT_HIGH_WATER = 1024 * 1024;

/** 降到这个量以下再恢复 PTY。 */
const OUTPUT_LOW_WATER = 256 * 1024;

/** 检查积压的间隔；16 ms 约等于一帧。 */
const OUTPUT_RESUME_INTERVAL_MS = 16;

/** Maximum queued client frames before an async PTY finishes opening. */
const MAX_PENDING_FRAMES = 256;

/** Maximum queued client bytes before an async PTY finishes opening. */
const MAX_PENDING_BYTES = 1024 * 1024;

/**
 * 接管一条已经升级的连接，并在给定的工作目录里启动 shell。
 *
 * @param transport - 连接适配器。
 * @param options - 尺寸、目录和 PTY 工厂。
 * @returns 手动关闭会话的句柄；连接自己关闭时也会走同一套清理。
 */
export function acceptTerminal(
  transport: TerminalTransport,
  options: TerminalSessionOptions
): TerminalSessionHandle {
  let disposed = false;
  let pty: TerminalPty | null = null;
  let resumeTimer: NodeJS.Timeout | null = null;
  const subscriptions: TerminalSubscription[] = [];
  const pendingFrames: ReturnType<typeof decodeTerminalFrame>[] = [];
  let pendingBytes = 0;

  const clearResumeTimer = (): void => {
    if (resumeTimer !== null) {
      clearInterval(resumeTimer);
      resumeTimer = null;
    }
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }

    disposed = true;
    pendingFrames.length = 0;
    pendingBytes = 0;
    clearResumeTimer();

    for (const subscription of subscriptions.splice(0)) {
      try {
        subscription.dispose();
      } catch {
        // Ignore disposal errors from already-closed streams.
      }
    }

    const processPty = pty;
    pty = null;

    try {
      processPty?.kill();
    } catch {
      // Ignore kill errors when the process has already exited.
    }
  };

  const sendControl = (control: TerminalServerControl): void => {
    if (disposed) {
      return;
    }

    try {
      transport.send(encodeTerminalServerControl(control));
    } catch (error) {
      logger.warn("[terminal] control message was not sent", error);
    }
  };

  const applyFrame = (
    targetPty: TerminalPty,
    frame: ReturnType<typeof decodeTerminalFrame>
  ): void => {
    if (frame.kind === "input") {
      if (frame.data.byteLength === 0) {
        return;
      }

      try {
        targetPty.write(frame.data);
      } catch (error) {
        logger.warn("[terminal] input could not be written", error);
        transport.close(1011, "input failed");
      }

      return;
    }

    try {
      targetPty.resize(frame.control.cols, frame.control.rows);
    } catch (error) {
      logger.warn("[terminal] resize failed", error);
      transport.close(1011, "resize failed");
    }
  };

  const failSpawn = (error: unknown): void => {
    if (disposed) {
      return;
    }
    logger.warn("[terminal] shell could not start", error);
    sendControl({
      message: error instanceof Error ? error.message : String(error),
      type: "error",
    });
    dispose();
    transport.close(1011, "shell failed");
  };

  const attachPty = (processPty: TerminalPty): void => {
    if (disposed) {
      try {
        processPty.kill();
      } catch {
        // Ignore kill errors for a closed session.
      }
      return;
    }

    pty = processPty;

    subscriptions.push(
      processPty.onData((data) => {
        if (disposed) {
          return;
        }

        try {
          transport.send(data);
        } catch (error) {
          logger.warn("[terminal] output could not be sent", error);
          dispose();
          transport.close(1011, "output failed");

          return;
        }

        if (
          resumeTimer === null &&
          transport.bufferedAmount > OUTPUT_HIGH_WATER
        ) {
          processPty.pause();
          resumeTimer = setInterval(() => {
            if (disposed) {
              return;
            }

            if (transport.bufferedAmount <= OUTPUT_LOW_WATER) {
              clearResumeTimer();
              processPty.resume();
            }
          }, OUTPUT_RESUME_INTERVAL_MS);
          resumeTimer.unref();
        }
      })
    );

    subscriptions.push(
      processPty.onExit(({ exitCode }) => {
        if (disposed) {
          return;
        }

        sendControl({ exitCode, type: "exit" });
        dispose();
        transport.close(1000, "Process exited");
      })
    );

    sendControl({ cwd: options.cwd, pid: processPty.pid, type: "ready" });

    pendingBytes = 0;
    for (const queued of pendingFrames.splice(0)) {
      if (disposed) {
        break;
      }
      applyFrame(processPty, queued);
    }
  };

  /** 连接自己关闭时，先杀掉 shell，避免留下孤儿进程。 */
  transport.onClose(dispose);

  transport.onMessage((data, isBinary) => {
    if (disposed) {
      return;
    }

    if (!isBinary) {
      transport.close(1003, "binary frames required");

      return;
    }

    if (data.byteLength === 0) {
      return;
    }

    let frame: ReturnType<typeof decodeTerminalFrame>;

    try {
      frame = decodeTerminalFrame(data);
    } catch (error) {
      logger.warn(
        `[terminal] invalid frame: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
      transport.close(1008, "invalid terminal frame");

      return;
    }

    if (pty === null) {
      const frameBytes = frame.kind === "input" ? frame.data.byteLength : 0;
      if (
        pendingFrames.length >= MAX_PENDING_FRAMES ||
        pendingBytes + frameBytes > MAX_PENDING_BYTES
      ) {
        dispose();
        transport.close(1008, "terminal input buffer overflow");
        return;
      }
      pendingFrames.push(frame);
      pendingBytes += frameBytes;
      return;
    }

    applyFrame(pty, frame);
  });

  try {
    const opened = options.spawn({
      cols: options.cols,
      cwd: options.cwd,
      rows: options.rows,
    });
    if (opened instanceof Promise) {
      void opened.then(attachPty).catch(failSpawn);
    } else {
      attachPty(opened);
    }
  } catch (error) {
    failSpawn(error);
  }

  return { dispose };
}
