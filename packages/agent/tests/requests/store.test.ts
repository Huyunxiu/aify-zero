import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  readRequestObject,
  saveRequestObject,
} from "../../src/requests/store.js";

describe(saveRequestObject, () => {
  let sessionDir: string | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (sessionDir !== undefined) {
      await rm(sessionDir, { recursive: true, force: true });
      sessionDir = undefined;
    }
  });

  const makeDir = async (): Promise<string> => {
    sessionDir = await mkdtemp(join(tmpdir(), "aify-requests-"));
    return sessionDir;
  };

  test("two saves of one body in the same millisecond both land", async () => {
    const dir = await makeDir();
    // The two steps write at the same clock tick; only the temporary names
    // keep the second write from failing with EEXIST.
    vi.spyOn(Date, "now").mockReturnValue(1000);
    const text = '{"prompt":"the same body"}';

    const [first, second] = await Promise.all([
      saveRequestObject(dir, text),
      saveRequestObject(dir, text),
    ]);

    expect(first.sha256).toBe(second.sha256);
    await expect(readRequestObject(dir, first.sha256)).resolves.toBe(text);
  });

  test("one body is stored once and read back", async () => {
    const dir = await makeDir();

    const first = await saveRequestObject(dir, "one body");
    const second = await saveRequestObject(dir, "one body");

    expect(first).toStrictEqual(second);
    await expect(readRequestObject(dir, first.sha256)).resolves.toBe(
      "one body"
    );
  });

  test("refuses a name that is not a digest", async () => {
    const dir = await makeDir();

    await expect(readRequestObject(dir, "not-a-digest")).rejects.toThrow(
      "is not a digest"
    );
  });
});
