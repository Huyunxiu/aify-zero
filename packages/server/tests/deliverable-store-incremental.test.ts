import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

import {
  deliverableObjectPath,
  saveDeliverableSnapshot,
} from "@workspace/agent";
import { project_table, session_table } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;

describe("deliverable store incremental updates and optimistic concurrency", () => {
  let projectDir = "";

  beforeAll(async () => {
    server = await createTestServer("aify-deliverable-inc-");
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
    return sessionDir;
  }

  test("enforces baseRevision on create, matching update, and stale conflict", async () => {
    const sessionId = "s-base-rev";
    const sessionDir = await ensureSession(sessionId);
    writeFileSync(path.join(projectDir, "doc.md"), "# v1", "utf-8");
    const snap1 = await saveDeliverableSnapshot({
      paths: ["doc.md"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });

    await expect(
      server.runtime.deliverableStore.present({
        sessionId,
        botId: "default",
        key: "doc",
        title: "Doc",
        kind: "document",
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

    const v1 = await server.runtime.deliverableStore.present({
      sessionId,
      botId: "default",
      key: "doc",
      title: "Doc",
      kind: "document",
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
    expect(v1.deliverable.latestRevision).toBe(1);

    await expect(
      server.runtime.deliverableStore.present({
        sessionId,
        botId: "default",
        key: "doc",
        title: "Doc",
        kind: "document",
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

    const carried = await server.runtime.deliverableStore.present({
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
      entryPath: carried.deliverable.currentRevision.entryPath,
      latestRevision: carried.deliverable.latestRevision,
      paths: carried.deliverable.currentRevision.files.map(
        (file) => file.relativePath
      ),
    }).toStrictEqual({
      entryPath: "doc.md",
      latestRevision: 2,
      paths: ["doc.md"],
    });
  });

  test("merges carried files, removes paths strictly, and recomputes OS kind and entryPath", async () => {
    const sessionId = "s-carry-merge";
    const sessionDir = await ensureSession(sessionId);
    const siteDir = path.join(projectDir, "site-inc");
    mkdirSync(path.join(siteDir, "styles"), { recursive: true });
    writeFileSync(path.join(siteDir, "index.html"), "<h1>v1</h1>", "utf-8");
    writeFileSync(path.join(siteDir, "styles", "main.css"), "a{}", "utf-8");

    const snap1 = await saveDeliverableSnapshot({
      paths: ["site-inc"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const v1 = await server.runtime.deliverableStore.present({
      sessionId,
      botId: "default",
      key: "site-inc",
      title: "Site",
      kind: "bundle",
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
    expect(v1.deliverable.kind).toBe("bundle");

    writeFileSync(
      path.join(siteDir, "styles", "main.css"),
      "a{color:red}",
      "utf-8"
    );
    writeFileSync(path.join(siteDir, "app.js"), "console.log(2);", "utf-8");
    const snap2 = await saveDeliverableSnapshot({
      paths: ["site-inc/styles/main.css", "site-inc/app.js"],
      baseSourcePath: v1.deliverable.currentRevision.sourcePath,
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const v2 = await server.runtime.deliverableStore.present({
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
      kind: v2.deliverable.kind,
      entryPath: v2.deliverable.currentRevision.entryPath,
      sourcePath: v2.deliverable.currentRevision.sourcePath,
      paths: v2.deliverable.currentRevision.files
        .map((f) => f.relativePath)
        .toSorted(),
    }).toStrictEqual({
      kind: "document",
      entryPath: "index.html",
      sourcePath: "site-inc",
      paths: ["app.js", "index.html", "styles/main.css"],
    });

    await expect(
      server.runtime.deliverableStore.present({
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

    const v3 = await server.runtime.deliverableStore.present({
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
      kind: v3.deliverable.kind,
      entryPath: v3.deliverable.currentRevision.entryPath,
      paths: v3.deliverable.currentRevision.files
        .map((f) => f.relativePath)
        .toSorted(),
    }).toStrictEqual({
      kind: "bundle",
      entryPath: null,
      paths: ["app.js", "styles/main.css"],
    });

    await expect(
      server.runtime.deliverableStore.present({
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

    const snap1 = await saveDeliverableSnapshot({
      paths: ["fork-site"],
      sessionDir: sourceDir,
      allowedRoots: [projectDir, sourceDir],
      primaryProjectDir: projectDir,
    });
    const htmlSha = snap1.files.find(
      (f) => f.relativePath === "index.html"
    )!.sha256;
    const srcPresented = await server.runtime.deliverableStore.present({
      sessionId: sourceId,
      botId: "default",
      key: "fork-site",
      title: "Fork Site",
      kind: "bundle",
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
    await server.runtime.deliverableStore.copyForFork({
      sourceSessionId: sourceId,
      targetSessionId: forkId,
      targetBotId: "default",
      upToTurnIds: new Set(["t1"]),
      forkedAt: Date.now(),
    });

    const forkList = await server.client.deliverable.list({
      sessionId: forkId,
    });
    const forkedDlv = forkList.deliverables[0]!;

    writeFileSync(
      path.join(bundleDir, "styles", "main.css"),
      "p{color:green}",
      "utf-8"
    );
    const snap2 = await saveDeliverableSnapshot({
      paths: ["fork-site/styles/main.css"],
      baseSourcePath: forkedDlv.currentRevision.sourcePath,
      sessionDir: forkDir,
      allowedRoots: [projectDir, forkDir],
      primaryProjectDir: projectDir,
    });
    const cssShaV2 = snap2.files[0]!.sha256;
    const forkV2 = await server.runtime.deliverableStore.present({
      sessionId: forkId,
      botId: "default",
      key: "fork-site",
      title: "Fork Site",
      kind: "bundle",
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

    const htmlRes = await server.app.request(
      `/api/deliverable/${forkId}/${forkV2.deliverable.currentRevision.id}/index.html`
    );
    const cssRes = await server.app.request(
      `/api/deliverable/${forkId}/${forkV2.deliverable.currentRevision.id}/styles/main.css`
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

    writeFileSync(path.join(bundleDir, "index.html"), "corrupted", "utf-8");
    writeFileSync(
      path.join(bundleDir, "styles", "main.css"),
      "corrupted",
      "utf-8"
    );
    await server.client.deliverable.restore({
      deliverableId: forkV2.deliverable.id,
      revisionId: forkV2.deliverable.currentRevision.id,
    });
    expect({
      html: readFileSync(path.join(bundleDir, "index.html"), "utf-8"),
      css: readFileSync(path.join(bundleDir, "styles", "main.css"), "utf-8"),
    }).toStrictEqual({
      html: "<h1>from-src</h1>",
      css: "p{color:green}",
    });

    await server.client.deliverable.delete({
      deliverableId: srcPresented.deliverable.id,
    });
    await server.client.deliverable.deleteRevision({
      deliverableId: forkV2.deliverable.id,
      revisionId: forkedDlv.currentRevision.id,
    });
    await expect(
      stat(deliverableObjectPath(sourceDir, htmlSha))
    ).resolves.toBeDefined();

    await server.client.deliverable.delete({
      deliverableId: forkV2.deliverable.id,
    });
    await expect(
      stat(deliverableObjectPath(sourceDir, htmlSha))
    ).rejects.toThrow(/ENOENT/i);
    await expect(
      stat(deliverableObjectPath(forkDir, cssShaV2))
    ).rejects.toThrow(/ENOENT/i);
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

    const childSnap = await saveDeliverableSnapshot({
      paths: ["sub-widget"],
      sessionDir: childDir,
      allowedRoots: [projectDir, childDir],
      primaryProjectDir: projectDir,
    });
    const htmlSha = childSnap.files.find(
      (f) => f.relativePath === "index.html"
    )!.sha256;
    const childPresented = await server.runtime.deliverableStore.present({
      sessionId: childId,
      botId: "default",
      key: "widget",
      title: "Widget",
      kind: "bundle",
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
    const adopted = await server.runtime.deliverableStore.adoptFromSubagent({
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

    await expect(
      server.runtime.deliverableStore.adoptFromSubagent({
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

    writeFileSync(
      path.join(widgetDir, "js", "app.js"),
      "console.log(2)",
      "utf-8"
    );
    const parentSnap = await saveDeliverableSnapshot({
      paths: ["sub-widget/js/app.js"],
      baseSourcePath: adopted.deliverable.currentRevision.sourcePath,
      sessionDir: parentDir,
      allowedRoots: [projectDir, parentDir],
      primaryProjectDir: projectDir,
    });
    const parentV2 = await server.runtime.deliverableStore.present({
      sessionId: parentId,
      botId: "default",
      key: "widget",
      title: "Widget",
      kind: "bundle",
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

    await server.client.deliverable.delete({
      deliverableId: childPresented.deliverable.id,
    });
    await server.client.deliverable.deleteRevision({
      deliverableId: parentV2.deliverable.id,
      revisionId: adopted.deliverable.currentRevision.id,
    });
    await expect(
      stat(deliverableObjectPath(childDir, htmlSha))
    ).resolves.toBeDefined();

    const htmlRes = await server.app.request(
      `/api/deliverable/${parentId}/${parentV2.deliverable.currentRevision.id}/index.html`
    );
    expect(htmlRes.status).toBe(200);
    await expect(htmlRes.text()).resolves.toBe("<div>sub</div>");

    await server.client.deliverable.delete({
      deliverableId: parentV2.deliverable.id,
    });
    await expect(
      stat(deliverableObjectPath(childDir, htmlSha))
    ).rejects.toThrow(/ENOENT/i);
  });
});
