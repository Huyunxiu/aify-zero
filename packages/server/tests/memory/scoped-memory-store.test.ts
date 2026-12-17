import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  MEMORY_INDEX_FILE,
  MEMORY_NOTE_MAX_BYTES,
  MEMORY_PINNED_FILE,
  MEMORY_READ_MAX_BYTES,
  MEMORY_SNAPSHOT_MAX_BYTES,
  OPERATOR_INDEX_MAX_LINES,
} from "@workspace/agent-client";
import type { MemoryScopeRef } from "@workspace/agent-client";
import { afterEach, describe, expect, test } from "vitest";

import { createDataPaths } from "../../src/config";
import {
  diffScopedHashes,
  MemoryFileExistsError,
  MemoryFileNotFoundError,
  PinnedMemoryProtectedError,
  ScopedMemoryStore,
} from "../../src/memory/markdown-dreaming/scoped-memory-store";
import { SerialQueue } from "../../src/memory/markdown-dreaming/serial-queue";

let tempDir: string | undefined;

const createStore = (): ScopedMemoryStore => {
  tempDir = mkdtempSync(path.join(tmpdir(), "aify-scoped-memory-"));
  const paths = createDataPaths(tempDir);
  return new ScopedMemoryStore({ paths });
};

const operatorRef: MemoryScopeRef = { scope: "operator", scopeId: "operator" };
const botRef: MemoryScopeRef = { scope: "bot", scopeId: "bot-1" };
const projectRef: MemoryScopeRef = { scope: "project", scopeId: "proj-1" };

describe(ScopedMemoryStore, () => {
  afterEach(() => {
    if (tempDir !== undefined) {
      rmSync(tempDir, { force: true, recursive: true });
      tempDir = undefined;
    }
  });

  test("rejects traversal, non-markdown paths, and escaping symlinks", () => {
    const store = createStore();

    expect(() => store.resolveFile(botRef, "../escape.md")).toThrow(
      /stay inside/
    );
    expect(() => store.resolveFile(botRef, "/etc/passwd.md")).toThrow(
      /relative/
    );
    expect(() => store.resolveFile(botRef, "notes.txt")).toThrow(/end in \.md/);

    const botDir = store.dirOf(botRef);
    mkdirSync(botDir, { recursive: true });
    const outside = path.join(path.dirname(botDir), "outside.md");
    writeFileSync(outside, "secret", "utf-8");
    symlinkSync(outside, path.join(botDir, "escape-link.md"));

    expect(() => store.resolveFile(botRef, "escape-link.md")).toThrow(
      /symlink/
    );
  });

  test("orders PINNED.md first, then MEMORY.md, then topic notes", async () => {
    const store = createStore();

    await store.write(operatorRef, {
      path: "zeta.md",
      content: "zeta",
      caller: "main",
    });
    await store.write(operatorRef, {
      path: MEMORY_INDEX_FILE,
      content: "# Operator Index",
      caller: "main",
    });
    await store.write(operatorRef, {
      path: MEMORY_PINNED_FILE,
      content: "- Always reply in Chinese.",
      caller: "main",
    });
    await store.write(operatorRef, {
      path: "topics/alpha.md",
      content: "alpha",
      caller: "main",
    });

    const entries = store.list(operatorRef);
    expect(entries.map((entry) => [entry.path, entry.kind])).toStrictEqual([
      ["PINNED.md", "pinned"],
      ["MEMORY.md", "index"],
      ["topics/alpha.md", "note"],
      ["zeta.md", "note"],
    ]);
  });

  test("enforces code-level write lock on PINNED.md for Dreaming caller", async () => {
    const store = createStore();

    await store.write(projectRef, {
      path: MEMORY_PINNED_FILE,
      content: "- Never modify migrations.",
      caller: "main",
    });

    await expect(
      store.write(projectRef, {
        path: MEMORY_PINNED_FILE,
        content: "overwritten",
        caller: "dream",
      })
    ).rejects.toBeInstanceOf(PinnedMemoryProtectedError);

    await expect(
      store.edit(projectRef, {
        path: MEMORY_PINNED_FILE,
        oldText: "Never",
        newText: "Always",
        caller: "dream",
      })
    ).rejects.toBeInstanceOf(PinnedMemoryProtectedError);

    await expect(
      store.remove(projectRef, {
        path: MEMORY_PINNED_FILE,
        caller: "dream",
      })
    ).rejects.toBeInstanceOf(PinnedMemoryProtectedError);

    // Operator and main callers can still update PINNED.md.
    await store.edit(projectRef, {
      path: MEMORY_PINNED_FILE,
      oldText: "Never modify migrations.",
      newText: "Never rewrite committed migrations.",
      caller: "operator",
    });
    expect(store.readWhole(projectRef, MEMORY_PINNED_FILE).content).toContain(
      "Never rewrite committed migrations."
    );

    // Dreaming can freely write MEMORY.md and topic notes.
    await store.write(projectRef, {
      path: "architecture.md",
      content: "# Architecture",
      caller: "dream",
    });
    expect(store.readWhole(projectRef, "architecture.md").content).toBe(
      "# Architecture"
    );
  });

  test("treats PINNED.md case aliases as the protected file for Dreaming", async () => {
    const store = createStore();
    await store.write(botRef, {
      path: "PINNED.md",
      content: "PROTECTED",
      caller: "operator",
    });

    await expect(
      store.write(botRef, {
        path: "pinned.md",
        content: "bypassed",
        caller: "dream",
      })
    ).rejects.toBeInstanceOf(PinnedMemoryProtectedError);
    await expect(
      store.edit(botRef, {
        path: "PINNED.MD",
        oldText: "PROTECTED",
        newText: "bypassed",
        caller: "dream",
      })
    ).rejects.toBeInstanceOf(PinnedMemoryProtectedError);
    await expect(
      store.remove(botRef, { path: "pinned.md", caller: "dream" })
    ).rejects.toBeInstanceOf(PinnedMemoryProtectedError);

    expect(store.readWhole(botRef, "PINNED.md").content).toBe("PROTECTED");
  });

  test("refuses a move over an existing destination and an exclusive create", async () => {
    const store = createStore();
    await store.write(botRef, {
      path: "source.md",
      content: "source",
      caller: "operator",
    });
    await store.write(projectRef, {
      path: "source.md",
      content: "destination",
      caller: "operator",
    });

    await expect(
      store.moveFile({
        from: botRef,
        fromPath: "source.md",
        to: projectRef,
        caller: "operator",
      })
    ).rejects.toBeInstanceOf(MemoryFileExistsError);
    expect(store.readWhole(botRef, "source.md").content).toBe("source");
    expect(store.readWhole(projectRef, "source.md").content).toBe(
      "destination"
    );

    await expect(
      store.write(projectRef, {
        path: "source.md",
        content: "",
        caller: "operator",
        exclusive: true,
      })
    ).rejects.toBeInstanceOf(MemoryFileExistsError);
    expect(store.readWhole(projectRef, "source.md").content).toBe(
      "destination"
    );
  });

  test("moves files across scopes without losing bytes or deadlocking", async () => {
    const store = createStore();

    await store.write(botRef, {
      path: "repo-rule.md",
      content: "Use Drizzle migrations.",
      caller: "operator",
    });

    const moved = await store.moveFile({
      from: botRef,
      fromPath: "repo-rule.md",
      to: projectRef,
      toPath: "rules/drizzle.md",
      caller: "operator",
    });

    expect(moved).toStrictEqual({
      fromScope: "bot",
      fromScopeId: "bot-1",
      fromPath: "repo-rule.md",
      toScope: "project",
      toScopeId: "proj-1",
      toPath: "rules/drizzle.md",
    });
    expect(() => store.readWhole(botRef, "repo-rule.md")).toThrow(
      MemoryFileNotFoundError
    );
    expect(store.readWhole(projectRef, "rules/drizzle.md").content).toBe(
      "Use Drizzle migrations."
    );
  });

  test("builds bounded multi-scope snapshots in operator -> bot -> project order", async () => {
    const store = createStore();

    await store.write(operatorRef, {
      path: MEMORY_PINNED_FILE,
      content: "- Operator rule",
      caller: "main",
    });
    await store.write(operatorRef, {
      path: MEMORY_INDEX_FILE,
      content: Array.from(
        { length: OPERATOR_INDEX_MAX_LINES + 15 },
        (_, i) => `- op line ${i + 1}`
      ).join("\n"),
      caller: "main",
    });
    await store.write(botRef, {
      path: MEMORY_INDEX_FILE,
      content: "- Bot index entry",
      caller: "main",
    });
    await store.write(projectRef, {
      path: MEMORY_INDEX_FILE,
      content: "- Project index entry",
      caller: "main",
    });

    const snapshot = store.buildSnapshot([operatorRef, botRef, projectRef]);
    expect(snapshot.text).not.toBeNull();
    const text = snapshot.text ?? "";
    expect(Buffer.byteLength(text, "utf-8")).toBeLessThanOrEqual(
      MEMORY_SNAPSHOT_MAX_BYTES + 256
    );
    expect([
      text.indexOf('scope="operator"') < text.indexOf('scope="bot"'),
      text.indexOf('scope="bot"') < text.indexOf('scope="project"'),
      text.includes("reached its size budget"),
    ]).toStrictEqual([true, true, true]);
    expect(
      Math.min(
        snapshot.breakdown.operatorTokens,
        snapshot.breakdown.botTokens,
        snapshot.breakdown.projectTokens
      )
    ).toBeGreaterThan(0);
  });

  test("caps paged reads by MEMORY_READ_MAX_BYTES and rejects oversized writes", async () => {
    const store = createStore();
    const bigLine = "x".repeat(MEMORY_READ_MAX_BYTES + 200);
    await store.write(botRef, {
      path: "wide.md",
      content: bigLine,
      caller: "main",
    });

    const page = store.read(botRef, { path: "wide.md" });
    expect(page.truncated).toBeTruthy();
    expect(Buffer.byteLength(page.content, "utf-8")).toBeLessThanOrEqual(
      MEMORY_READ_MAX_BYTES
    );

    const tooLarge = "a".repeat(MEMORY_NOTE_MAX_BYTES + 1);
    await expect(
      store.write(botRef, {
        path: "huge.md",
        content: tooLarge,
        caller: "main",
      })
    ).rejects.toThrow(/limit/);
    expect(existsSync(path.join(store.dirOf(botRef), "huge.md"))).toBeFalsy();
  });

  test("tracks content hashes and serializes concurrent queue tasks", async () => {
    const store = createStore();
    const queue = new SerialQueue();
    const order: number[] = [];

    await Promise.all([
      queue.run(async () => {
        await delay(10);
        order.push(1);
      }),
      queue.run(() => {
        order.push(2);
      }),
    ]);
    expect(order).toStrictEqual([1, 2]);

    const before = store.snapshotHashes([botRef]);
    await store.write(botRef, {
      path: "note.md",
      content: "hello",
      caller: "dream",
    });
    const after = store.snapshotHashes([botRef]);
    expect(diffScopedHashes(before, after)).toStrictEqual([
      "bot:bot-1/note.md",
    ]);
  });
});
