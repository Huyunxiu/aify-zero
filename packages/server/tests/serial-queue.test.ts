import { describe, expect, test } from "vitest";

import { SerialQueue, serialQueueOf } from "../src/memory/serial-queue";

/** A gate a test can open to let one queued task continue. */
const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { opened, open };
};

describe("the serial queue", () => {
  test("runs one task at a time, in the order they arrived", async () => {
    const queue = new SerialQueue();
    const events: string[] = [];
    const first = gate();

    const one = queue.run(async () => {
      events.push("one:start");
      await first.opened;
      events.push("one:end");
    });
    const two = queue.run(() => {
      events.push("two:start");
      events.push("two:end");
    });

    // The second task must not start while the first is still running.
    await Promise.resolve();
    expect(events).toStrictEqual(["one:start"]);

    first.open();
    await Promise.all([one, two]);

    expect(events).toStrictEqual([
      "one:start",
      "one:end",
      "two:start",
      "two:end",
    ]);
  });

  test("a failed task does not stop the next one", async () => {
    const queue = new SerialQueue();
    const ran: string[] = [];

    const failed = queue.run(() => {
      ran.push("failed");
      throw new Error("boom");
    });
    const next = queue.run(() => {
      ran.push("next");
      return "ok";
    });

    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
    expect(ran).toStrictEqual(["failed", "next"]);
  });

  test("one Bot keeps one queue", () => {
    expect(serialQueueOf("bot-a")).toBe(serialQueueOf("bot-a"));
    expect(serialQueueOf("bot-a")).not.toBe(serialQueueOf("bot-b"));
  });
});
