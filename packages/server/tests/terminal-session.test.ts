/**
 * Unit tests for `acceptTerminal` async PTY spawn failure windows, early frame
 * buffering, and attachment error cleanup (AIFY0-334).
 */
import {
  encodeTerminalControl,
  encodeTerminalInput,
} from "@workspace/shared/terminal-protocol";
import { describe, expect, test } from "vitest";

import type { TerminalPty, TerminalSubscription } from "../src/terminal/pty";
import { acceptTerminal } from "../src/terminal/session";
import type { TerminalTransport } from "../src/terminal/session";

class FakeTransport implements TerminalTransport {
  bufferedAmount = 0;
  readonly sent: (Uint8Array | string)[] = [];
  closed: { code: number; reason: string } | null = null;
  readonly #closeListeners: (() => void)[] = [];
  readonly #messageListeners: ((
    data: Uint8Array,
    isBinary: boolean
  ) => void)[] = [];

  close(code: number, reason: string): void {
    this.closed = { code, reason };
  }
  onClose(listener: () => void): void {
    this.#closeListeners.push(listener);
  }
  onMessage(listener: (data: Uint8Array, isBinary: boolean) => void): void {
    this.#messageListeners.push(listener);
  }
  send(data: Uint8Array | string): void {
    this.sent.push(data);
  }
  emitMessage(data: Uint8Array, isBinary = true): void {
    for (const listener of this.#messageListeners) {
      listener(data, isBinary);
    }
  }
  emitClose(): void {
    for (const listener of this.#closeListeners) {
      listener();
    }
  }
}

class FakePty implements TerminalPty {
  readonly pid = 777;
  readonly written: string[] = [];
  readonly resized: [number, number][] = [];
  killed = false;
  throwOnData = false;

  write(data: Uint8Array): void {
    this.written.push(Buffer.from(data).toString("utf-8"));
  }
  resize(cols: number, rows: number): void {
    this.resized.push([cols, rows]);
  }
  pause(): void {}
  resume(): void {}
  kill(): void {
    this.killed = true;
  }
  onData(_listener: (data: Buffer) => void): TerminalSubscription {
    if (this.throwOnData) {
      throw new Error("attach data listener failed");
    }
    return { dispose() {} };
  }
  onExit(
    _listener: (event: { exitCode: number }) => void
  ): TerminalSubscription {
    return { dispose() {} };
  }
}

const flushMicrotasks = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 10);
  });
};

describe("acceptTerminal async spawn windows", () => {
  test("buffers early client frames until async PTY resolves and replays them after ready", async () => {
    const transport = new FakeTransport();
    const pty = new FakePty();
    let resolveSpawn!: (value: TerminalPty) => void;

    acceptTerminal(transport, {
      cols: 80,
      cwd: "/remote/app",
      rows: 24,
      spawn: () =>
        new Promise<TerminalPty>((resolve) => {
          resolveSpawn = resolve;
        }),
    });

    transport.emitMessage(encodeTerminalInput("ls\r"));
    transport.emitMessage(
      encodeTerminalControl({ cols: 100, rows: 30, type: "resize" })
    );

    expect(transport.sent).toHaveLength(0);

    resolveSpawn(pty);
    await flushMicrotasks();

    expect({
      sentControls: transport.sent.map(
        (item) => JSON.parse(String(item)) as unknown
      ),
      written: pty.written,
      resized: pty.resized,
    }).toStrictEqual({
      sentControls: [{ cwd: "/remote/app", pid: 777, type: "ready" }],
      written: ["ls\r"],
      resized: [[100, 30]],
    });
  });

  test("kills a late-resolved PTY without sending ready if disposed before spawn settles", async () => {
    const transport = new FakeTransport();
    const pty = new FakePty();
    let resolveSpawn!: (value: TerminalPty) => void;

    const handle = acceptTerminal(transport, {
      cols: 80,
      cwd: "/remote/app",
      rows: 24,
      spawn: () =>
        new Promise<TerminalPty>((resolve) => {
          resolveSpawn = resolve;
        }),
    });

    handle.dispose();
    resolveSpawn(pty);
    await flushMicrotasks();

    expect({
      killed: pty.killed,
      sentCount: transport.sent.length,
    }).toStrictEqual({
      killed: true,
      sentCount: 0,
    });
  });

  test("reports error and closes 1011 on delayed async spawn rejection, and stays silent if already disposed", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      // Case 1: rejection while active sends error and closes 1011.
      const activeTransport = new FakeTransport();
      let rejectActive!: (error: Error) => void;
      acceptTerminal(activeTransport, {
        cols: 80,
        cwd: "/remote/app",
        rows: 24,
        spawn: () =>
          new Promise<TerminalPty>((_resolve, reject) => {
            rejectActive = reject;
          }),
      });
      rejectActive(new Error("remote pty refused"));
      await flushMicrotasks();

      // Case 2: rejection after dispose stays silent.
      const closedTransport = new FakeTransport();
      let rejectClosed!: (error: Error) => void;
      const closedHandle = acceptTerminal(closedTransport, {
        cols: 80,
        cwd: "/remote/app",
        rows: 24,
        spawn: () =>
          new Promise<TerminalPty>((_resolve, reject) => {
            rejectClosed = reject;
          }),
      });
      closedHandle.dispose();
      rejectClosed(new Error("late failure"));
      await flushMicrotasks();

      expect({
        activeControl: JSON.parse(String(activeTransport.sent[0])),
        activeClosed: activeTransport.closed,
        closedSentCount: closedTransport.sent.length,
        unhandledCount: unhandled.length,
      }).toStrictEqual({
        activeControl: { message: "remote pty refused", type: "error" },
        activeClosed: { code: 1011, reason: "shell failed" },
        closedSentCount: 0,
        unhandledCount: 0,
      });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("catches attachPty errors after async spawn, kills the PTY, and avoids unhandledRejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const transport = new FakeTransport();
      const brokenPty = new FakePty();
      brokenPty.throwOnData = true;

      acceptTerminal(transport, {
        cols: 80,
        cwd: "/remote/app",
        rows: 24,
        spawn: () => Promise.resolve(brokenPty),
      });
      await flushMicrotasks();

      expect({
        killed: brokenPty.killed,
        control: JSON.parse(String(transport.sent[0])),
        closed: transport.closed,
        unhandledCount: unhandled.length,
      }).toStrictEqual({
        killed: true,
        control: { message: "attach data listener failed", type: "error" },
        closed: { code: 1011, reason: "shell failed" },
        unhandledCount: 0,
      });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
