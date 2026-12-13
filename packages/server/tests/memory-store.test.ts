import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  MEMORY_NOTE_MAX_BYTES,
  MEMORY_READ_MAX_BYTES,
} from "@workspace/agent-client";
import { afterEach, describe, expect, test } from "vitest";

import { MemoryStore } from "../src/memory/memory-store";
import { SerialQueue } from "../src/memory/serial-queue";

let directory: string | undefined;

const createStore = (): MemoryStore => {
  directory = mkdtempSync(path.join(tmpdir(), "aify-memory-store-"));
  const memoryDir = path.join(directory, "memory");
  mkdirSync(memoryDir, { recursive: true });
  return new MemoryStore({ botId: "bot-1", dir: memoryDir });
};

describe("the Memory Directory", () => {
  afterEach(() => {
    if (directory !== undefined) {
      rmSync(directory, { force: true, recursive: true });
      directory = undefined;
    }
  });

  describe("the Memory Directory paths", () => {
    test("rejects a path that leaves the directory", () => {
      const store = createStore();

      expect(() => store.resolveFile("../escape.md")).toThrow(/stays inside/);
      expect(() => store.resolveFile("topics/../../escape.md")).toThrow(
        /stays inside/
      );
      expect(() => store.resolveFile("/etc/passwd.md")).toThrow(/relative/);
    });

    test("rejects a file that is not Markdown", () => {
      const store = createStore();

      expect(() => store.resolveFile("notes.txt")).toThrow(/ends in \.md/);
    });

    test("rejects a symlink that leaves the directory", () => {
      const store = createStore();
      const outside = path.join(path.dirname(store.dir), "outside.md");
      writeFileSync(outside, "secret", "utf-8");
      symlinkSync(outside, path.join(store.dir, "link.md"));

      expect(() => store.resolveFile("link.md")).toThrow(/through a link/);
    });
  });

  describe("the Memory Directory files", () => {
    test("writes atomically and leaves no temporary file", async () => {
      const store = createStore();

      await store.write({
        path: "topics/preferences.md",
        content: "short lines",
      });

      expect(store.read({ path: "topics/preferences.md" }).content).toBe(
        "short lines"
      );
      expect(readdirSync(path.join(store.dir, "topics"))).toStrictEqual([
        "preferences.md",
      ]);
    });

    test("reads a whole file for the settings page", async () => {
      const store = createStore();
      const body = Array.from(
        { length: 600 },
        (_, index) => `- line ${index}`
      ).join("\n");
      await store.write({ path: "long.md", content: body });

      expect(store.readWhole("long.md").content).toBe(body);
      expect(store.read({ path: "long.md" }).truncated).toBeTruthy();
    });

    test("bounds one read by bytes, not only by lines", async () => {
      const store = createStore();
      await store.write({ path: "wide.md", content: "a".repeat(32 * 1024) });
      await store.write({ path: "short.md", content: "short note" });

      const wide = store.read({ path: "wide.md" });
      const short = store.read({ path: "short.md" });

      // One line can hold the whole note: the page must stop at the byte budget.
      expect({
        withinBudget:
          Buffer.byteLength(wide.content, "utf-8") <= MEMORY_READ_MAX_BYTES,
        truncated: wide.truncated,
        totalBytes: wide.bytes,
        shortTruncated: short.truncated,
      }).toStrictEqual({
        withinBudget: true,
        truncated: true,
        totalBytes: 32 * 1024,
        shortTruncated: false,
      });
    });

    test("refuses a note larger than the budget and keeps the old file", async () => {
      const store = createStore();
      await store.write({ path: "note.md", content: "kept" });
      const tooLarge = "a".repeat(MEMORY_NOTE_MAX_BYTES + 1);

      await expect(
        store.write({ path: "note.md", content: tooLarge })
      ).rejects.toThrow(/limit is/);
      expect(store.read({ path: "note.md" }).content).toBe("kept");

      await expect(
        store.edit({ path: "note.md", newText: tooLarge, oldText: "kept" })
      ).rejects.toThrow(/limit is/);
      expect(store.read({ path: "note.md" }).content).toBe("kept");
    });

    test("refuses a write through a symlinked directory", async () => {
      const store = createStore();
      const outside = mkdtempSync(path.join(tmpdir(), "aify-memory-outside-"));
      symlinkSync(outside, path.join(store.dir, "sub"));

      try {
        await expect(
          store.write({ path: "sub/note.md", content: "no" })
        ).rejects.toThrow(/through a link/);
        expect(existsSync(path.join(outside, "note.md"))).toBeFalsy();
      } finally {
        rmSync(outside, { force: true, recursive: true });
      }
    });

    test("lists MEMORY.md first and every note after it", async () => {
      const store = createStore();
      await store.write({ path: "b.md", content: "b" });
      await store.write({ path: "MEMORY.md", content: "# Memory" });
      await store.write({ path: "a.md", content: "a" });

      expect(store.list().map((file) => file.path)).toStrictEqual([
        "MEMORY.md",
        "a.md",
        "b.md",
      ]);
      expect(store.list()[0]?.kind).toBe("index");
    });

    test("finds a file written after the directory appears behind a link", async () => {
      directory = mkdtempSync(path.join(tmpdir(), "aify-memory-link-"));
      const real = path.join(directory, "real");
      mkdirSync(real, { recursive: true });
      const link = path.join(directory, "link");
      // A junction needs no elevation on Windows; a directory symlink works
      // elsewhere. Either way the store sees a path that is not canonical.
      symlinkSync(
        real,
        link,
        process.platform === "win32" ? "junction" : "dir"
      );

      // The server builds the store before the Memory Directory exists: the
      // first write creates it. The real path must be resolved on each use,
      // not once at construction.
      const store = new MemoryStore({
        botId: "bot-link",
        dir: path.join(link, "memory"),
      });

      await store.write({ path: "preferences.md", content: "kept" });

      expect(store.list().map((file) => file.path)).toStrictEqual([
        "preferences.md",
      ]);
      expect([...store.snapshotHashes().keys()]).toStrictEqual([
        "preferences.md",
      ]);
      expect(store.read({ path: "preferences.md" }).content).toBe("kept");
    });

    test("sends every write through the Bot's queue", async () => {
      directory = mkdtempSync(path.join(tmpdir(), "aify-memory-store-"));
      const memoryDir = path.join(directory, "memory");
      mkdirSync(memoryDir, { recursive: true });

      class SpyQueue extends SerialQueue {
        calls = 0;

        override run<T>(task: () => T | Promise<T>): Promise<T> {
          this.calls += 1;
          return super.run(task);
        }
      }

      const queue = new SpyQueue();
      const store = new MemoryStore({ botId: "bot-1", dir: memoryDir, queue });

      await store.write({ path: "note.md", content: "a" });
      await store.edit({ path: "note.md", oldText: "a", newText: "b" });
      await store.remove({ path: "note.md" });

      expect(queue.calls).toBe(3);
    });
  });

  describe("the Memory Index snapshot", () => {
    test("returns null when MEMORY.md does not exist", () => {
      const store = createStore();

      expect(store.snapshotIndex()).toBeNull();
    });

    test("cuts a long index at 200 lines and adds one notice", async () => {
      const store = createStore();
      await store.write({
        path: "MEMORY.md",
        content: Array.from(
          { length: 250 },
          (_, index) => `- line ${index}`
        ).join("\n"),
      });

      const snapshot = store.snapshotIndex() ?? "";
      const lines = snapshot.split("\n");

      expect(lines).toHaveLength(201);
      expect(lines.at(-1)).toMatch(/size budget/);
    });

    test("cuts a large index by bytes and adds one notice", async () => {
      const store = createStore();
      await store.write({
        path: "MEMORY.md",
        content: "x".repeat(30 * 1024),
      });

      const snapshot = store.snapshotIndex() ?? "";

      expect(snapshot).toMatch(/size budget/);
      expect(Buffer.byteLength(snapshot, "utf-8")).toBeLessThan(26 * 1024);
    });
  });

  describe("editing a memory file", () => {
    test("replaces one exact string", async () => {
      const store = createStore();
      await store.write({ path: "note.md", content: "a\nb\nc" });

      const result = await store.edit({
        path: "note.md",
        oldText: "b",
        newText: "B",
      });

      expect(result.replacements).toBe(1);
      expect(store.read({ path: "note.md" }).content).toBe("a\nB\nc");
    });

    test("refuses a missing or ambiguous match", async () => {
      const store = createStore();
      await store.write({ path: "note.md", content: "same\nsame" });

      await expect(
        store.edit({ path: "note.md", oldText: "absent", newText: "x" })
      ).rejects.toThrow(/does not appear/);
      await expect(
        store.edit({ path: "note.md", oldText: "same", newText: "x" })
      ).rejects.toThrow(/appears 2 times/);
    });
  });
});
