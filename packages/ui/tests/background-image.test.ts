// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";

import { loadBackgroundImage } from "../src/theme/background-image";

describe("background image store", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("rejects when the transaction cannot start", async () => {
    const request = Object.assign(new EventTarget(), {
      result: {
        close: () => undefined,
        transaction() {
          throw new Error("closed");
        },
      },
    }) as unknown as IDBOpenDBRequest;
    vi.stubGlobal("indexedDB", {
      open: () => {
        queueMicrotask(() => {
          request.dispatchEvent(new Event("success"));
        });
        return request;
      },
    });

    await expect(loadBackgroundImage()).rejects.toThrow(
      "Cannot access the background image"
    );
  });
});
