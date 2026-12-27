import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DELIVERABLE_MAX_FILES,
  DELIVERABLE_MAX_FILE_BYTES,
} from "@workspace/agent-client";
import { afterEach, describe, expect, test } from "vitest";

import {
  deleteUnreferencedDeliverableObjects,
  deliverableObjectPath,
  inferDeliverableKind,
  saveDeliverableSnapshot,
} from "../../src/deliverables";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("deliverable snapshot store", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  test("snapshots a single file by digest and deduplicates identical content", async () => {
    const workspace = createTempDir("del-ws-");
    const sessionDir = createTempDir("del-sess-");
    writeFileSync(join(workspace, "a.html"), "<h1>Hello</h1>", "utf-8");
    writeFileSync(join(workspace, "b.html"), "<h1>Hello</h1>", "utf-8");

    const first = await saveDeliverableSnapshot({
      paths: ["a.html"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });
    const second = await saveDeliverableSnapshot({
      paths: ["b.html"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });

    expect(first.fileCount).toBe(1);
    expect(first.files[0]?.sha256).toBe(second.files[0]?.sha256);
    expect(inferDeliverableKind(first.files, first.entryPath)).toBe("document");
    const storedStat = await stat(
      deliverableObjectPath(sessionDir, first.files[0]?.sha256 ?? "")
    );
    expect(storedStat.isFile()).toBeTruthy();
  });

  test("bundles a directory while skipping .git and node_modules", async () => {
    const workspace = createTempDir("del-ws-");
    const sessionDir = createTempDir("del-sess-");
    const siteDir = join(workspace, "site");
    mkdirSync(join(siteDir, ".git"), { recursive: true });
    mkdirSync(join(siteDir, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(siteDir, "assets"), { recursive: true });
    writeFileSync(join(siteDir, "index.html"), "<script>1</script>");
    writeFileSync(join(siteDir, "assets", "app.js"), "console.log(1);");
    writeFileSync(join(siteDir, ".git", "HEAD"), "ref: refs/heads/main");
    writeFileSync(
      join(siteDir, "node_modules", "pkg", "index.js"),
      "module.exports = 1;"
    );

    const snapshot = await saveDeliverableSnapshot({
      paths: ["site"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });

    expect(snapshot.fileCount).toBe(2);
    expect(snapshot.files.map((f) => f.relativePath).toSorted()).toStrictEqual([
      "assets/app.js",
      "index.html",
    ]);
    expect(snapshot.entryPath).toBe("index.html");
    expect(snapshot.sourcePath).toBe("site");
    expect(inferDeliverableKind(snapshot.files, snapshot.entryPath)).toBe(
      "document"
    );
  });

  test("refuses symlink escaping allowed roots", async () => {
    const workspace = createTempDir("del-ws-");
    const outside = createTempDir("del-out-");
    const sessionDir = createTempDir("del-sess-");
    const secretFile = join(outside, "secret.txt");
    writeFileSync(secretFile, "top-secret");
    symlinkSync(secretFile, join(workspace, "leak.txt"));

    await expect(
      saveDeliverableSnapshot({
        paths: ["leak.txt"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
      })
    ).rejects.toThrow(/outside allowed roots/i);
  });

  test("enforces file count, single-file, and total revision size limits", async () => {
    const workspace = createTempDir("del-ws-");
    const sessionDir = createTempDir("del-sess-");
    const manyDir = join(workspace, "many");
    mkdirSync(manyDir);
    for (let i = 0; i <= DELIVERABLE_MAX_FILES; i += 1) {
      writeFileSync(join(manyDir, `f-${i}.txt`), "x");
    }

    await expect(
      saveDeliverableSnapshot({
        paths: ["many"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
      })
    ).rejects.toThrow(/file limit/i);

    writeFileSync(join(workspace, "tiny.bin"), "12345");
    await expect(
      saveDeliverableSnapshot({
        paths: ["tiny.bin"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
        limits: {
          maxFileBytes: 4,
          maxRevisionBytes: DELIVERABLE_MAX_FILE_BYTES,
        },
      })
    ).rejects.toThrow(/size limit/i);

    writeFileSync(join(workspace, "one.txt"), "1234");
    writeFileSync(join(workspace, "two.txt"), "5678");
    await expect(
      saveDeliverableSnapshot({
        paths: ["one.txt", "two.txt"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
        limits: { maxFileBytes: 10, maxRevisionBytes: 5 },
      })
    ).rejects.toThrow(/total size limit/i);
  });

  test("deletes only unreferenced digest objects", async () => {
    const workspace = createTempDir("del-ws-");
    const sessionDir = createTempDir("del-sess-");
    writeFileSync(join(workspace, "keep.txt"), "keep");
    writeFileSync(join(workspace, "drop.txt"), "drop");

    const keepSnap = await saveDeliverableSnapshot({
      paths: ["keep.txt"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });
    const dropSnap = await saveDeliverableSnapshot({
      paths: ["drop.txt"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });

    const keepSha = keepSnap.files[0]?.sha256 ?? "";
    const dropSha = dropSnap.files[0]?.sha256 ?? "";
    const deleted = await deleteUnreferencedDeliverableObjects(
      sessionDir,
      [keepSha, dropSha],
      new Set([keepSha])
    );

    expect(deleted).toBe(1);
    await expect(
      stat(deliverableObjectPath(sessionDir, keepSha))
    ).resolves.toBeDefined();
    await expect(
      stat(deliverableObjectPath(sessionDir, dropSha))
    ).rejects.toThrow(/ENOENT/i);
  });
});
