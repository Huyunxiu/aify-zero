import { describe, expect, test } from "vitest";

import { createSessionLocks } from "../../src/storage/session-lock";

describe(createSessionLocks, () => {
  test("runs one key in arrival order and keeps another registry independent", async () => {
    const first = createSessionLocks();
    const second = createSessionLocks();
    const order: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const blocked = first.run("scope", async () => {
      await gate;
      order.push(1);
    });
    const waiting = first.run("scope", () => {
      order.push(2);
    });
    await second.run("scope", () => {
      order.push(0);
    });
    release();
    await Promise.all([blocked, waiting]);

    expect(order).toStrictEqual([0, 1, 2]);
  });

  test("a failed task leaves the key usable for the next task", async () => {
    const locks = createSessionLocks();
    const failed = locks.run("scope", () =>
      Promise.reject(new Error("failed task"))
    );
    const failure = failed.catch(String);
    const next = locks.run("scope", () => "after failure");

    await expect(failure).resolves.toContain("failed task");
    await expect(next).resolves.toBe("after failure");
  });
});
