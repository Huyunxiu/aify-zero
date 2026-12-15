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
  ARTIFACT_MAX_FILES,
  ARTIFACT_MAX_FILE_BYTES,
} from "@workspace/agent-client";
import { afterEach, describe, expect, test } from "vitest";

import {
  artifactObjectPath,
  deleteUnreferencedArtifactObjects,
  inferArtifactKind,
  saveArtifactSnapshot,
} from "../../src/artifacts";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("artifact snapshot store", () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
  test("snapshots a single file by digest and deduplicates identical content", async () => {
    const workspace = createTempDir("art-ws-");
    const sessionDir = createTempDir("art-sess-");
    const fileA = join(workspace, "a.html");
    const fileB = join(workspace, "b.html");
    writeFileSync(fileA, "<h1>Hello</h1>", "utf-8");
    writeFileSync(fileB, "<h1>Hello</h1>", "utf-8");

    const first = await saveArtifactSnapshot({
      paths: ["a.html"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });
    const second = await saveArtifactSnapshot({
      paths: ["b.html"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });

    expect(first.fileCount).toBe(1);
    expect(first.files[0]?.sha256).toBe(second.files[0]?.sha256);
    expect(inferArtifactKind(first.files, first.entryPath)).toBe("html");
    const storedStat = await stat(
      artifactObjectPath(sessionDir, first.files[0]?.sha256 ?? "")
    );
    expect(storedStat.isFile()).toBeTruthy();
  });

  test("bundles a directory while skipping .git and node_modules", async () => {
    const workspace = createTempDir("art-ws-");
    const sessionDir = createTempDir("art-sess-");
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

    const snapshot = await saveArtifactSnapshot({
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
    expect(inferArtifactKind(snapshot.files, snapshot.entryPath)).toBe("html");
  });

  test("refuses symlink escaping allowed roots", async () => {
    const workspace = createTempDir("art-ws-");
    const outside = createTempDir("art-out-");
    const sessionDir = createTempDir("art-sess-");
    const secretFile = join(outside, "secret.txt");
    writeFileSync(secretFile, "top-secret");
    symlinkSync(secretFile, join(workspace, "leak.txt"));

    await expect(
      saveArtifactSnapshot({
        paths: ["leak.txt"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
      })
    ).rejects.toThrow(/outside allowed roots/i);
  });

  test("enforces file count and single-file byte limits", async () => {
    const workspace = createTempDir("art-ws-");
    const sessionDir = createTempDir("art-sess-");
    const manyDir = join(workspace, "many");
    mkdirSync(manyDir);
    for (let i = 0; i <= ARTIFACT_MAX_FILES; i += 1) {
      writeFileSync(join(manyDir, `f-${i}.txt`), "x");
    }

    await expect(
      saveArtifactSnapshot({
        paths: ["many"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
      })
    ).rejects.toThrow(/file limit/i);

    const smallFile = join(workspace, "tiny.bin");
    writeFileSync(smallFile, "12345");
    await expect(
      saveArtifactSnapshot({
        paths: ["tiny.bin"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
        limits: { maxFileBytes: 4, maxRevisionBytes: ARTIFACT_MAX_FILE_BYTES },
      })
    ).rejects.toThrow(/size limit/i);
  });

  test("enforces the total revision size limit", async () => {
    const workspace = createTempDir("art-ws-");
    const sessionDir = createTempDir("art-sess-");
    writeFileSync(join(workspace, "one.txt"), "1234");
    writeFileSync(join(workspace, "two.txt"), "5678");

    await expect(
      saveArtifactSnapshot({
        paths: ["one.txt", "two.txt"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
        limits: { maxFileBytes: 10, maxRevisionBytes: 5 },
      })
    ).rejects.toThrow(/total size limit/i);
  });

  test("deletes only unreferenced digest objects", async () => {
    const workspace = createTempDir("art-ws-");
    const sessionDir = createTempDir("art-sess-");
    writeFileSync(join(workspace, "keep.txt"), "keep");
    writeFileSync(join(workspace, "drop.txt"), "drop");

    const keepSnap = await saveArtifactSnapshot({
      paths: ["keep.txt"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });
    const dropSnap = await saveArtifactSnapshot({
      paths: ["drop.txt"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });

    const keepSha = keepSnap.files[0]?.sha256 ?? "";
    const dropSha = dropSnap.files[0]?.sha256 ?? "";
    const deleted = await deleteUnreferencedArtifactObjects(
      sessionDir,
      [keepSha, dropSha],
      new Set([keepSha])
    );

    expect(deleted).toBe(1);
    await expect(
      stat(artifactObjectPath(sessionDir, keepSha))
    ).resolves.toBeDefined();
    await expect(stat(artifactObjectPath(sessionDir, dropSha))).rejects.toThrow(
      /ENOENT/i
    );
  });

  test("skips a symlink cycle in a bundle", async () => {
    const workspace = createTempDir("art-ws-");
    const sessionDir = createTempDir("art-sess-");
    const bundleDir = join(workspace, "bundle");
    mkdirSync(bundleDir);
    writeFileSync(join(bundleDir, "index.html"), "<p>cycle</p>");
    symlinkSync(".", join(bundleDir, "loop"));

    const snapshot = await saveArtifactSnapshot({
      paths: ["bundle"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });

    expect(snapshot.files.map((file) => file.relativePath)).toStrictEqual([
      "index.html",
    ]);
    expect(snapshot.entryPath).toBe("index.html");
  }, 2000);
  test("skips top-level and symlinked .git and node_modules", async () => {
    const workspace = createTempDir("art-ws-");
    const outside = createTempDir("art-out-");
    const sessionDir = createTempDir("art-sess-");
    mkdirSync(join(workspace, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(workspace, "node_modules", "dep", "index.js"), "x");

    await expect(
      saveArtifactSnapshot({
        paths: ["node_modules"],
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
      })
    ).rejects.toThrow(/zero files/i);

    const bundleDir = join(workspace, "bundle");
    mkdirSync(bundleDir);
    writeFileSync(join(bundleDir, "app.html"), "<p>ok</p>");
    mkdirSync(join(outside, "ext-nm"));
    writeFileSync(join(outside, "ext-nm", "secret.js"), "secret");
    symlinkSync(join(outside, "ext-nm"), join(bundleDir, "node_modules"));

    const snapshot = await saveArtifactSnapshot({
      paths: ["bundle"],
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });

    expect(snapshot.fileCount).toBe(1);
    expect(snapshot.files[0]?.relativePath).toBe("app.html");
  });

  test("aligns nested files and subdirectories relative to baseSourcePath", async () => {
    const workspace = createTempDir("art-ws-");
    const sessionDir = createTempDir("art-sess-");
    const siteDir = join(workspace, "site");
    mkdirSync(join(siteDir, "styles"), { recursive: true });
    mkdirSync(join(siteDir, "assets", "icons"), { recursive: true });
    writeFileSync(join(siteDir, "index.html"), "<h1>home</h1>");
    writeFileSync(join(siteDir, "styles", "main.css"), "body{}");
    writeFileSync(join(siteDir, "assets", "icons", "logo.svg"), "<svg/>");

    const single = await saveArtifactSnapshot({
      paths: ["site/styles/main.css"],
      baseSourcePath: "site",
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });
    expect(single.files.map((f) => f.relativePath)).toStrictEqual([
      "styles/main.css",
    ]);

    const subDir = await saveArtifactSnapshot({
      paths: ["site/assets"],
      baseSourcePath: "site",
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });
    expect(subDir.files.map((f) => f.relativePath)).toStrictEqual([
      "assets/icons/logo.svg",
    ]);

    const fileBase = await saveArtifactSnapshot({
      paths: ["site/styles/main.css"],
      baseSourcePath: "site/index.html",
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });
    expect(fileBase.files.map((f) => f.relativePath)).toStrictEqual([
      "styles/main.css",
    ]);

    await expect(
      saveArtifactSnapshot({
        paths: ["site/styles/main.css"],
        baseSourcePath: "missing-site",
        primaryProjectDir: workspace,
        allowedRoots: [workspace, sessionDir],
        sessionDir,
      })
    ).rejects.toThrow(/base source path "missing-site" is unavailable/i);

    const rootBase = await saveArtifactSnapshot({
      paths: ["site/styles/main.css"],
      baseSourcePath: "",
      primaryProjectDir: workspace,
      allowedRoots: [workspace, sessionDir],
      sessionDir,
    });
    expect(rootBase.files.map((f) => f.relativePath)).toStrictEqual([
      "site/styles/main.css",
    ]);
  });
});
