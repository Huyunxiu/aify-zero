/**
 * The `bots.changed` broadcast.
 *
 * A Bot write commits before it notifies, so one broken listener must not reach
 * the writer or hide the change from the other listeners.
 */
import { describe, expect, test, vi } from "vitest";

import { createBotsChangedChannel } from "../src/ws-channel";

describe("the bots.changed channel", () => {
  test("a failing listener does not stop the others or reach the sender", () => {
    const channel = createBotsChangedChannel();
    const seen: (string | undefined)[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A new listener arrives after the failing one, so the loop must continue.
    channel.add(() => {
      throw new Error("broken listener");
    });
    channel.add((data) => {
      seen.push(data.botId);
    });

    expect(() => {
      channel.emit({ action: "updated", botId: "b1" });
    }).not.toThrow();
    expect(seen).toStrictEqual(["b1"]);
    expect(warn).toHaveBeenCalledWith(
      "[ws] a bots.changed listener failed",
      expect.any(Error)
    );

    warn.mockRestore();
  });

  test("a removed listener hears no later change", () => {
    const channel = createBotsChangedChannel();
    const seen: (string | undefined)[] = [];
    const unsubscribe = channel.add((data) => {
      seen.push(data.botId);
    });

    channel.emit({ action: "updated", botId: "first" });
    unsubscribe();
    channel.emit({ action: "updated", botId: "second" });

    expect(seen).toStrictEqual(["first"]);
  });
});
