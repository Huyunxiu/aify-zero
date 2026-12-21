import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

import { artifactObjectPath, saveArtifactSnapshot } from "@workspace/agent";
import { project_table, session_table } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;

describe("artifact store incremental updates and optimistic concurrency", () => {
  let projectDir = "";

  beforeAll(async () => {
    server = await createTestServer("aify-artifact-inc-");
    projectDir = path.join(server.dir, "proj");
    mkdirSync(projectDir, { recursive: true });
    await server.db.insert(project_table).values({
      id: "proj-inc",
      name: "Incremental Project",
      primaryDir: projectDir,
    });
  });

  afterAll(async () => {
    await server.close();
  });

  async function ensureSession(sessionId: string) {
    const existing = await server.runtime.store.findSessionRow(sessionId);
    if (!existing) {
      await server.db.insert(session_table).values({
        id: sessionId,
        title: `Session ${sessionId}`,
        botId: "default",
        projectId: "proj-inc",
        kind: "main",
        status: "idle",
        createdAt: new Date(1000),
        updatedAt: new Date(1000),
      });
    }
    const sessionDir = server.runtime.paths.getSessionDir(sessionId);
    mkdirSync(sessionDir, { recursive: true });
    const sessionRow = await server.runtime.store.findSessionRow(sessionId);
    expect(sessionRow?.id).toBe(sessionId);
    const sessionDirStat = await stat(sessionDir);
    expect(sessionDirStat.isDirectory()).toBeTruthy();
    return sessionDir;
  }

  test("enforces baseRevision on create, matching update, and stale conflict", async () => {
    const sessionId = "s-base-rev";
    const sessionDir = await ensureSession(sessionId);
    writeFileSync(path.join(projectDir, "doc.md"), "# v1", "utf-8");
    const snap1 = await saveArtifactSnapshot({
      paths: ["doc.md"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });

    await expect(
      server.runtime.artifactStore.present({
        sessionId,
        botId: "default",
        key: "doc",
        title: "Doc",
        kind: "markdown",
        files: snap1.files,
        entryPath: snap1.entryPath,
        sourcePath: snap1.sourcePath,
        totalBytes: snap1.totalBytes,
        fileCount: snap1.fileCount,
        blobOwnerSessionId: sessionId,
        description: null,
        baseRevision: 1,
        turnId: "t0",
        stepId: "s0",
        toolCallId: "tc-bad-new",
      })
    ).rejects.toThrow(/does not exist yet.*v0/i);

    const v1 = await server.runtime.artifactStore.present({
      sessionId,
      botId: "default",
      key: "doc",
      title: "Doc",
      kind: "markdown",
      files: snap1.files,
      entryPath: snap1.entryPath,
      sourcePath: snap1.sourcePath,
      totalBytes: snap1.totalBytes,
      fileCount: snap1.fileCount,
      blobOwnerSessionId: sessionId,
      description: null,
      baseRevision: 0,
      turnId: "t1",
      stepId: "s1",
      toolCallId: "tc-v1",
    });
    expect(v1.artifact.latestRevision).toBe(1);

    await expect(
      server.runtime.artifactStore.present({
        sessionId,
        botId: "default",
        key: "doc",
        title: "Doc",
        kind: "markdown",
        files: snap1.files,
        entryPath: snap1.entryPath,
        sourcePath: snap1.sourcePath,
        totalBytes: snap1.totalBytes,
        fileCount: snap1.fileCount,
        blobOwnerSessionId: sessionId,
        description: null,
        baseRevision: 0,
        turnId: "t2",
        stepId: "s2",
        toolCallId: "tc-conflict",
      })
    ).rejects.toThrow(/revision conflict.*expected baseRevision v0.*v1/i);

    const carried = await server.runtime.artifactStore.present({
      sessionId,
      botId: "default",
      key: "doc",
      title: "Doc",
      kind: "file",
      files: [],
      entryPath: null,
      sourcePath: null,
      totalBytes: 0,
      fileCount: 0,
      blobOwnerSessionId: sessionId,
      description: "metadata only",
      baseRevision: 1,
      carryFromPrevious: true,
      turnId: "t3",
      stepId: "s3",
      toolCallId: "tc-carry-only",
    });
    expect({
      entryPath: carried.artifact.currentRevision.entryPath,
      latestRevision: carried.artifact.latestRevision,
      paths: carried.artifact.currentRevision.files.map(
        (file) => file.relativePath
      ),
    }).toStrictEqual({
      entryPath: "doc.md",
      latestRevision: 2,
      paths: ["doc.md"],
    });
  });

  test("merges carried files, removes paths strictly, and recomputes kind and entryPath", async () => {
    const sessionId = "s-carry-merge";
    const sessionDir = await ensureSession(sessionId);
    const siteDir = path.join(projectDir, "site-inc");
    mkdirSync(path.join(siteDir, "styles"), { recursive: true });
    writeFileSync(path.join(siteDir, "index.html"), "<h1>v1</h1>", "utf-8");
    writeFileSync(path.join(siteDir, "styles", "main.css"), "a{}", "utf-8");

    const snap1 = await saveArtifactSnapshot({
      paths: ["site-inc"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const v1 = await server.runtime.artifactStore.present({
      sessionId,
      botId: "default",
      key: "site-inc",
      title: "Site",
      kind: "html",
      files: snap1.files,
      entryPath: snap1.entryPath,
      sourcePath: snap1.sourcePath,
      totalBytes: snap1.totalBytes,
      fileCount: snap1.fileCount,
      blobOwnerSessionId: sessionId,
      description: null,
      turnId: "t1",
      stepId: "s1",
      toolCallId: "tc-site-1",
    });
    expect(v1.artifact.kind).toBe("html");

    // Partial update of styles/main.css + adding app.js while carrying index.html.
    writeFileSync(
      path.join(siteDir, "styles", "main.css"),
      "a{color:red}",
      "utf-8"
    );
    writeFileSync(path.join(siteDir, "app.js"), "console.log(2);", "utf-8");
    const snap2 = await saveArtifactSnapshot({
      paths: ["site-inc/styles/main.css", "site-inc/app.js"],
      baseSourcePath: v1.artifact.currentRevision.sourcePath,
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const v2 = await server.runtime.artifactStore.present({
      sessionId,
      botId: "default",
      key: "site-inc",
      title: "Site",
      kind: "bundle",
      files: snap2.files,
      entryPath: null,
      sourcePath: snap2.sourcePath,
      totalBytes: snap2.totalBytes,
      fileCount: snap2.fileCount,
      blobOwnerSessionId: sessionId,
      description: "updated css and added js",
      baseRevision: 1,
      carryFromPrevious: true,
      turnId: "t2",
      stepId: "s2",
      toolCallId: "tc-site-2",
    });

    expect({
      kind: v2.artifact.kind,
      entryPath: v2.artifact.currentRevision.entryPath,
      sourcePath: v2.artifact.currentRevision.sourcePath,
      paths: v2.artifact.currentRevision.files
        .map((f) => f.relativePath)
        .toSorted(),
    }).toStrictEqual({
      kind: "html",
      entryPath: "index.html",
      sourcePath: "site-inc",
      paths: ["app.js", "index.html", "styles/main.css"],
    });

    // Reject missing removePaths explicitly.
    await expect(
      server.runtime.artifactStore.present({
        sessionId,
        botId: "default",
        key: "site-inc",
        title: "Site",
        kind: "file",
        files: [],
        entryPath: null,
        sourcePath: null,
        totalBytes: 0,
        fileCount: 0,
        blobOwnerSessionId: sessionId,
        description: null,
        carryFromPrevious: true,
        removePaths: ["does-not-exist.js"],
        turnId: "t3",
        stepId: "s3",
        toolCallId: "tc-site-bad-rm",
      })
    ).rejects.toThrow(/does-not-exist\.js/);

    // Delete-only update removing index.html recomputes kind -> bundle.
    const v3 = await server.runtime.artifactStore.present({
      sessionId,
      botId: "default",
      key: "site-inc",
      title: "Site",
      kind: "file",
      files: [],
      entryPath: null,
      sourcePath: null,
      totalBytes: 0,
      fileCount: 0,
      blobOwnerSessionId: sessionId,
      description: "drop html entry",
      baseRevision: 2,
      carryFromPrevious: true,
      removePaths: ["index.html"],
      turnId: "t4",
      stepId: "s4",
      toolCallId: "tc-site-3",
    });
    expect({
      kind: v3.artifact.kind,
      entryPath: v3.artifact.currentRevision.entryPath,
      paths: v3.artifact.currentRevision.files
        .map((f) => f.relativePath)
        .toSorted(),
    }).toStrictEqual({
      kind: "bundle",
      entryPath: null,
      paths: ["app.js", "styles/main.css"],
    });

    // Refuses removing all remaining files.
    await expect(
      server.runtime.artifactStore.present({
        sessionId,
        botId: "default",
        key: "site-inc",
        title: "Site",
        kind: "file",
        files: [],
        entryPath: null,
        sourcePath: null,
        totalBytes: 0,
        fileCount: 0,
        blobOwnerSessionId: sessionId,
        description: null,
        carryFromPrevious: true,
        removePaths: ["app.js", "styles/main.css"],
        turnId: "t5",
        stepId: "s5",
        toolCallId: "tc-site-rm-all",
      })
    ).rejects.toThrow(/cannot remove all files/i);
  });

  test("preserves per-file blob ownership across fork incremental updates and GC", async () => {
    const sourceId = "s-fork-inc-src";
    const sourceDir = await ensureSession(sourceId);
    const bundleDir = path.join(projectDir, "fork-site");
    mkdirSync(path.join(bundleDir, "styles"), { recursive: true });
    writeFileSync(
      path.join(bundleDir, "index.html"),
      "<h1>from-src</h1>",
      "utf-8"
    );
    writeFileSync(
      path.join(bundleDir, "styles", "main.css"),
      "p{color:blue}",
      "utf-8"
    );

    const snap1 = await saveArtifactSnapshot({
      paths: ["fork-site"],
      sessionDir: sourceDir,
      allowedRoots: [projectDir, sourceDir],
      primaryProjectDir: projectDir,
    });
    const htmlSha = snap1.files.find(
      (f) => f.relativePath === "index.html"
    )!.sha256;
    const srcPresented = await server.runtime.artifactStore.present({
      sessionId: sourceId,
      botId: "default",
      key: "fork-site",
      title: "Fork Site",
      kind: "html",
      files: snap1.files,
      entryPath: snap1.entryPath,
      sourcePath: snap1.sourcePath,
      totalBytes: snap1.totalBytes,
      fileCount: snap1.fileCount,
      blobOwnerSessionId: sourceId,
      description: null,
      turnId: "t1",
      stepId: "s1",
      toolCallId: "tc-fork-src",
    });

    const forkId = "s-fork-inc-child";
    const forkDir = await ensureSession(forkId);
    await server.runtime.artifactStore.copyForFork({
      sourceSessionId: sourceId,
      targetSessionId: forkId,
      targetBotId: "default",
      upToTurnIds: new Set(["t1"]),
      forkedAt: Date.now(),
    });

    const forkList = await server.client.artifact.list({ sessionId: forkId });
    const forkedArt = forkList.artifacts[0]!;

    // Fork modifies styles/main.css incrementally while carrying index.html from sourceId.
    writeFileSync(
      path.join(bundleDir, "styles", "main.css"),
      "p{color:green}",
      "utf-8"
    );
    const snap2 = await saveArtifactSnapshot({
      paths: ["fork-site/styles/main.css"],
      baseSourcePath: forkedArt.currentRevision.sourcePath,
      sessionDir: forkDir,
      allowedRoots: [projectDir, forkDir],
      primaryProjectDir: projectDir,
    });
    const cssShaV2 = snap2.files[0]!.sha256;
    const forkV2 = await server.runtime.artifactStore.present({
      sessionId: forkId,
      botId: "default",
      key: "fork-site",
      title: "Fork Site",
      kind: "html",
      files: snap2.files,
      entryPath: null,
      sourcePath: snap2.sourcePath,
      totalBytes: snap2.totalBytes,
      fileCount: snap2.fileCount,
      blobOwnerSessionId: forkId,
      description: "fork tweak",
      baseRevision: 1,
      carryFromPrevious: true,
      turnId: "t2",
      stepId: "s2",
      toolCallId: "tc-fork-v2",
    });

    // Both files serve properly from their respective session object stores.
    const htmlRes = await server.app.request(
      `/api/artifact/${forkId}/${forkV2.artifact.currentRevision.id}/index.html`
    );
    const cssRes = await server.app.request(
      `/api/artifact/${forkId}/${forkV2.artifact.currentRevision.id}/styles/main.css`
    );
    const [htmlBody, cssBody] = await Promise.all([
      htmlRes.text(),
      cssRes.text(),
    ]);
    expect({
      htmlStatus: htmlRes.status,
      htmlBody,
      cssStatus: cssRes.status,
      cssBody,
    }).toStrictEqual({
      htmlStatus: 200,
      htmlBody: "<h1>from-src</h1>",
      cssStatus: 200,
      cssBody: "p{color:green}",
    });

    // Restore overwrites workspace using both sourceId and forkId blobs.
    writeFileSync(path.join(bundleDir, "index.html"), "corrupted", "utf-8");
    writeFileSync(
      path.join(bundleDir, "styles", "main.css"),
      "corrupted",
      "utf-8"
    );
    await server.client.artifact.restore({
      artifactId: forkV2.artifact.id,
      revisionId: forkV2.artifact.currentRevision.id,
    });
    expect({
      html: readFileSync(path.join(bundleDir, "index.html"), "utf-8"),
      css: readFileSync(path.join(bundleDir, "styles", "main.css"), "utf-8"),
    }).toStrictEqual({
      html: "<h1>from-src</h1>",
      css: "p{color:green}",
    });

    // Delete source artifact AND fork v1: index.html blob in sourceDir MUST survive because fork v2 carries it!
    await server.client.artifact.delete({
      artifactId: srcPresented.artifact.id,
    });
    await server.client.artifact.deleteRevision({
      artifactId: forkV2.artifact.id,
      revisionId: forkedArt.currentRevision.id,
    });
    await expect(
      stat(artifactObjectPath(sourceDir, htmlSha))
    ).resolves.toBeDefined();

    // Now delete fork artifact: both sourceDir/htmlSha and forkDir/cssShaV2 must be unlinked.
    await server.client.artifact.delete({
      artifactId: forkV2.artifact.id,
    });
    await expect(stat(artifactObjectPath(sourceDir, htmlSha))).rejects.toThrow(
      /ENOENT/i
    );
    await expect(stat(artifactObjectPath(forkDir, cssShaV2))).rejects.toThrow(
      /ENOENT/i
    );
  });

  test("preserves per-file blob ownership after subagent adoption and enforces adopt baseRevision", async () => {
    const childId = "s-sub-inc-child";
    const childDir = await ensureSession(childId);
    const widgetDir = path.join(projectDir, "sub-widget");
    mkdirSync(path.join(widgetDir, "js"), { recursive: true });
    writeFileSync(
      path.join(widgetDir, "index.html"),
      "<div>sub</div>",
      "utf-8"
    );
    writeFileSync(
      path.join(widgetDir, "js", "app.js"),
      "console.log(1)",
      "utf-8"
    );

    const childSnap = await saveArtifactSnapshot({
      paths: ["sub-widget"],
      sessionDir: childDir,
      allowedRoots: [projectDir, childDir],
      primaryProjectDir: projectDir,
    });
    const htmlSha = childSnap.files.find(
      (f) => f.relativePath === "index.html"
    )!.sha256;
    const childPresented = await server.runtime.artifactStore.present({
      sessionId: childId,
      botId: "default",
      key: "widget",
      title: "Widget",
      kind: "html",
      files: childSnap.files,
      entryPath: childSnap.entryPath,
      sourcePath: childSnap.sourcePath,
      totalBytes: childSnap.totalBytes,
      fileCount: childSnap.fileCount,
      blobOwnerSessionId: childId,
      description: null,
      turnId: "t1",
      stepId: "s1",
      toolCallId: "tc-sub-1",
    });

    const parentId = "s-sub-inc-parent";
    const parentDir = await ensureSession(parentId);
    const adopted = await server.runtime.artifactStore.adoptFromSubagent({
      targetSessionId: parentId,
      targetBotId: "default",
      targetKey: "widget",
      targetTitle: "Widget",
      description: null,
      baseRevision: 0,
      subagentSessionId: childId,
      sourceKey: "widget",
      turnId: "t1",
      stepId: "s1",
      toolCallId: "tc-parent-adopt-1",
    });

    // Adopting again onto the same key with stale baseRevision: 0 fails.
    await expect(
      server.runtime.artifactStore.adoptFromSubagent({
        targetSessionId: parentId,
        targetBotId: "default",
        targetKey: "widget",
        targetTitle: "Widget",
        description: null,
        baseRevision: 0,
        subagentSessionId: childId,
        sourceKey: "widget",
        turnId: "t2",
        stepId: "s2",
        toolCallId: "tc-parent-adopt-conflict",
      })
    ).rejects.toThrow(/revision conflict/i);

    // Parent updates js/app.js incrementally while carrying index.html from childId.
    writeFileSync(
      path.join(widgetDir, "js", "app.js"),
      "console.log(2)",
      "utf-8"
    );
    const parentSnap = await saveArtifactSnapshot({
      paths: ["sub-widget/js/app.js"],
      baseSourcePath: adopted.artifact.currentRevision.sourcePath,
      sessionDir: parentDir,
      allowedRoots: [projectDir, parentDir],
      primaryProjectDir: projectDir,
    });
    const parentV2 = await server.runtime.artifactStore.present({
      sessionId: parentId,
      botId: "default",
      key: "widget",
      title: "Widget",
      kind: "html",
      files: parentSnap.files,
      entryPath: null,
      sourcePath: parentSnap.sourcePath,
      totalBytes: parentSnap.totalBytes,
      fileCount: parentSnap.fileCount,
      blobOwnerSessionId: parentId,
      description: "updated js",
      baseRevision: 1,
      carryFromPrevious: true,
      turnId: "t3",
      stepId: "s3",
      toolCallId: "tc-parent-v2",
    });

    // Delete child artifact and parent v1: carried index.html in childDir survives until parent v2 is deleted.
    await server.client.artifact.delete({
      artifactId: childPresented.artifact.id,
    });
    await server.client.artifact.deleteRevision({
      artifactId: parentV2.artifact.id,
      revisionId: adopted.artifact.currentRevision.id,
    });
    await expect(
      stat(artifactObjectPath(childDir, htmlSha))
    ).resolves.toBeDefined();

    const htmlRes = await server.app.request(
      `/api/artifact/${parentId}/${parentV2.artifact.currentRevision.id}/index.html`
    );
    expect(htmlRes.status).toBe(200);
    await expect(htmlRes.text()).resolves.toBe("<div>sub</div>");

    await server.client.artifact.delete({ artifactId: parentV2.artifact.id });
    await expect(stat(artifactObjectPath(childDir, htmlSha))).rejects.toThrow(
      /ENOENT/i
    );
  });
});
