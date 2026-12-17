import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

import { artifactObjectPath, saveArtifactSnapshot } from "@workspace/agent";
import { project_table, session_table } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;

describe("artifact oRPC router & store lifecycle", () => {
  let projectDir = "";

  beforeAll(async () => {
    server = await createTestServer("aify-artifact-router-");
    projectDir = path.join(server.dir, "proj");
    mkdirSync(projectDir, { recursive: true });
    await server.db.insert(project_table).values({
      id: "proj-art",
      name: "Artifact Project",
      primaryDir: projectDir,
    });
  });

  afterAll(async () => {
    await server.close();
  });

  async function seedSessionArtifact(input: {
    sessionId: string;
    botId?: string;
    kind?: "main" | "automation";
    key: string;
    title: string;
    relPath: string;
    content: string;
    turnId: string;
    deletedSession?: boolean;
  }) {
    const botId = input.botId ?? "default";
    const existingSession = await server.runtime.store.findSessionRow(
      input.sessionId
    );
    if (!existingSession) {
      await server.db.insert(session_table).values({
        id: input.sessionId,
        title: `Session ${input.sessionId}`,
        botId,
        projectId: "proj-art",
        kind: input.kind ?? "main",
        status: "idle",
        deletedAt: input.deletedSession ? new Date(500) : null,
        createdAt: new Date(1000),
        updatedAt: new Date(1000),
      });
    }

    const sessionDir = server.runtime.paths.getSessionDir(input.sessionId);
    mkdirSync(sessionDir, { recursive: true });
    const fullFile = path.join(projectDir, input.relPath);
    mkdirSync(path.dirname(fullFile), { recursive: true });
    writeFileSync(fullFile, input.content, "utf-8");

    const snap = await saveArtifactSnapshot({
      paths: [input.relPath],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });

    const presented = await server.runtime.artifactStore.present({
      sessionId: input.sessionId,
      botId,
      key: input.key,
      title: input.title,
      kind: snap.files[0]?.mediaType.startsWith("text/markdown")
        ? "markdown"
        : "csv",
      files: snap.files,
      entryPath: snap.entryPath,
      sourcePath: snap.sourcePath,
      totalBytes: snap.totalBytes,
      fileCount: snap.fileCount,
      blobOwnerSessionId: input.sessionId,
      description: `rev for ${input.key}`,
      turnId: input.turnId,
      stepId: `step-${input.turnId}`,
      toolCallId: `tc-${input.sessionId}-${input.key}-${input.turnId}`,
    });

    return {
      sessionDir,
      sha256: snap.files[0]?.sha256 ?? "",
      presented,
    };
  }

  test("lists newest-first, supports archive filtering, and returns ascending revisions", async () => {
    const first = await seedSessionArtifact({
      sessionId: "s-list",
      key: "nav",
      title: "Nav Preview",
      relPath: "nav.md",
      content: "# nav v1",
      turnId: "t1",
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 15);
    });
    await seedSessionArtifact({
      sessionId: "s-list",
      key: "header",
      title: "Header Preview",
      relPath: "header.md",
      content: "# header v1",
      turnId: "t2",
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 15);
    });
    await seedSessionArtifact({
      sessionId: "s-list",
      key: "nav",
      title: "Nav Preview",
      relPath: "nav.md",
      content: "# nav v2",
      turnId: "t3",
    });

    const active = await server.client.artifact.list({ sessionId: "s-list" });
    expect(
      active.artifacts.map((a) => `${a.key}:v${a.latestRevision}`)
    ).toStrictEqual(["nav:v2", "header:v1"]);

    const detail = await server.client.artifact.get({
      artifactId: first.presented.artifact.id,
    });
    expect(detail.revisions.map((r) => r.revisionNumber)).toStrictEqual([1, 2]);
    expect(detail.localEntryPaths[detail.revisions[0]!.id]).toContain(
      first.sha256
    );

    await server.client.artifact.archive({
      artifactId: first.presented.artifact.id,
      archived: true,
    });
    const afterArchive = await server.client.artifact.list({
      sessionId: "s-list",
    });
    const withArchived = await server.client.artifact.list({
      sessionId: "s-list",
      includeArchived: true,
    });
    expect(afterArchive.artifacts.map((a) => a.key)).toStrictEqual(["header"]);
    expect(withArchived.artifacts).toHaveLength(2);
  });

  test("listByBot aggregates active automation and main sessions while excluding deleted sessions", async () => {
    const { bot } = await server.client.bot.create({ name: "Portfolio Bot" });
    await seedSessionArtifact({
      sessionId: "s-bot-main",
      botId: bot.id,
      kind: "main",
      key: "report",
      title: "Monthly Report",
      relPath: "bot-report.md",
      content: "# report",
      turnId: "t1",
    });
    await seedSessionArtifact({
      sessionId: "s-bot-auto",
      botId: bot.id,
      kind: "automation",
      key: "metrics",
      title: "Daily Metrics",
      relPath: "bot-metrics.csv",
      content: "a,b\n1,2\n",
      turnId: "t1",
    });
    await seedSessionArtifact({
      sessionId: "s-bot-deleted",
      botId: bot.id,
      kind: "main",
      key: "ghost",
      title: "Deleted Session Artifact",
      relPath: "ghost.md",
      content: "# gone",
      turnId: "t1",
      deletedSession: true,
    });

    const all = await server.client.artifact.listByBot({ botId: bot.id });
    const csvOnly = await server.client.artifact.listByBot({
      botId: bot.id,
      kind: "csv",
    });

    expect(
      all.artifacts.map((item) => ({
        key: item.key,
        sessionKind: item.sessionKind,
      }))
    ).toStrictEqual([
      { key: "metrics", sessionKind: "automation" },
      { key: "report", sessionKind: "main" },
    ]);
    expect(csvOnly.artifacts.map((item) => item.key)).toStrictEqual([
      "metrics",
    ]);
  });

  test("inherits pre-fork artifacts zero-copy and preserves shared blobs when deleting only one session", async () => {
    const src = await seedSessionArtifact({
      sessionId: "s-fork-src",
      key: "spec",
      title: "Shared Spec",
      relPath: "spec.md",
      content: "fork shared body",
      turnId: "t-pre",
    });
    await seedSessionArtifact({
      sessionId: "s-fork-src",
      key: "post",
      title: "Post Fork",
      relPath: "post.md",
      content: "post body",
      turnId: "t-post",
    });

    await server.db.insert(session_table).values({
      id: "s-fork-child",
      title: "Fork Child",
      botId: "default",
      projectId: "proj-art",
      kind: "main",
      status: "idle",
      forkedFromSessionId: "s-fork-src",
      createdAt: new Date(2000),
      updatedAt: new Date(2000),
    });

    await server.runtime.artifactStore.copyForFork({
      sourceSessionId: "s-fork-src",
      targetSessionId: "s-fork-child",
      targetBotId: "default",
      upToTurnIds: new Set(["t-pre"]),
      forkedAt: 1500,
    });

    const forkedList = await server.client.artifact.list({
      sessionId: "s-fork-child",
    });
    expect(forkedList.artifacts.map((a) => a.key)).toStrictEqual(["spec"]);

    // Deleting the fork copy keeps the source's object file on disk.
    await server.client.artifact.delete({
      artifactId: forkedList.artifacts[0]!.id,
    });
    const objectFile = artifactObjectPath(src.sessionDir, src.sha256);
    await expect(stat(objectFile)).resolves.toBeDefined();

    // Deleting the last reference removes the object file immediately.
    await server.client.artifact.delete({
      artifactId: src.presented.artifact.id,
    });
    await expect(stat(objectFile)).rejects.toThrow(/ENOENT/i);
  });

  test("restores snapshot to workspace and refuses escaping paths", async () => {
    const created = await seedSessionArtifact({
      sessionId: "s-restore",
      key: "draft",
      title: "Draft",
      relPath: "nested/draft.md",
      content: "immutable content",
      turnId: "t1",
    });

    // Modify workspace file after snapshot, then restore original snapshot.
    writeFileSync(path.join(projectDir, "nested/draft.md"), "mutated", "utf-8");
    const restored = await server.client.artifact.restore({
      artifactId: created.presented.artifact.id,
      revisionId: created.presented.artifact.currentRevision.id,
    });

    expect(restored.restoredPath).toBe("nested/draft.md");
    expect(
      readFileSync(path.join(projectDir, "nested/draft.md"), "utf-8")
    ).toBe("immutable content");

    await expect(
      server.client.artifact.restore({
        artifactId: created.presented.artifact.id,
        revisionId: created.presented.artifact.currentRevision.id,
        targetPath: "../outside.md",
      })
    ).rejects.toThrow(/outside/i);
  });

  test("adoptIntoSession creates a new main session zero-copy from a Bot artifact", async () => {
    const source = await seedSessionArtifact({
      sessionId: "s-adopt-src",
      key: "portfolio-doc",
      title: "Portfolio Doc",
      relPath: "portfolio.md",
      content: "carry me forward",
      turnId: "t1",
    });

    const adopted = await server.client.artifact.adoptIntoSession({
      sourceArtifactId: source.presented.artifact.id,
      sourceRevisionId: source.presented.artifact.currentRevision.id,
    });
    const targetList = await server.client.artifact.list({
      sessionId: adopted.sessionId,
    });

    expect(adopted.sessionId).not.toBe("s-adopt-src");
    expect(targetList.artifacts.map((a) => a.key)).toStrictEqual([
      "portfolio-doc",
    ]);
    await expect(
      server.app.request(
        `/api/artifact/${adopted.sessionId}/${adopted.artifact.currentRevision.id}/portfolio.md`
      )
    ).resolves.toHaveProperty("status", 200);
  });

  test("presents one revision when the same tool call is retried", async () => {
    const sessionId = "s-idempotent";
    await server.db.insert(session_table).values({
      id: sessionId,
      title: "Retry Session",
      botId: "default",
      projectId: "proj-art",
      kind: "main",
      status: "idle",
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });
    const sessionDir = server.runtime.paths.getSessionDir(sessionId);
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(path.join(projectDir, "retry.md"), "# Retry", "utf-8");
    const snap = await saveArtifactSnapshot({
      paths: ["retry.md"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const input = {
      sessionId,
      botId: "default",
      key: "retry",
      title: "Retry",
      kind: "markdown" as const,
      files: snap.files,
      entryPath: snap.entryPath,
      sourcePath: snap.sourcePath,
      totalBytes: snap.totalBytes,
      fileCount: snap.fileCount,
      blobOwnerSessionId: sessionId,
      description: null,
      turnId: "t1",
      stepId: "st1",
      toolCallId: "tc-retry",
    };

    const first = await server.runtime.artifactStore.present(input);
    const second = await server.runtime.artifactStore.present(input);
    const detail = await server.client.artifact.get({
      artifactId: first.artifact.id,
    });

    expect(second.artifact.id).toBe(first.artifact.id);
    expect(second.artifact.currentRevision.id).toBe(
      first.artifact.currentRevision.id
    );
    expect(
      detail.revisions.map((revision) => revision.revisionNumber)
    ).toStrictEqual([1]);
  });

  test("adopts a subagent artifact and serves the source bytes", async () => {
    const child = await seedSessionArtifact({
      sessionId: "s-adopt-child",
      key: "chart",
      title: "Chart",
      relPath: "adopt-chart.md",
      content: "child bytes",
      turnId: "t-child",
    });
    const parentSessionId = "s-adopt-parent";
    await server.db.insert(session_table).values({
      id: parentSessionId,
      title: "Parent Session",
      botId: "default",
      projectId: "proj-art",
      kind: "main",
      status: "idle",
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });

    const adopted = await server.runtime.artifactStore.adoptFromSubagent({
      targetSessionId: parentSessionId,
      targetBotId: "default",
      targetKey: "chart-copy",
      targetTitle: "Chart Copy",
      description: "adopted from the subagent",
      subagentSessionId: "s-adopt-child",
      sourceKey: "chart",
      revisionNumber: 1,
      turnId: "t-parent",
      stepId: "st-parent",
      toolCallId: "tc-adopt",
    });

    expect(adopted.artifact.sessionId).toBe(parentSessionId);
    expect(adopted.artifact.currentRevision.files[0]?.sha256).toBe(
      child.sha256
    );
    const response = await server.app.request(
      `/api/artifact/${parentSessionId}/${adopted.artifact.currentRevision.id}/adopt-chart.md`
    );
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("child bytes");
  });

  test("restores a multi-file bundle snapshot to the workspace", async () => {
    const sessionId = "s-restore-bundle";
    await server.db.insert(session_table).values({
      id: sessionId,
      title: "Bundle Restore Session",
      botId: "default",
      projectId: "proj-art",
      kind: "main",
      status: "idle",
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });
    const sessionDir = server.runtime.paths.getSessionDir(sessionId);
    mkdirSync(sessionDir, { recursive: true });
    const bundleDir = path.join(projectDir, "bundle-restore");
    mkdirSync(path.join(bundleDir, "assets"), { recursive: true });
    writeFileSync(
      path.join(bundleDir, "index.html"),
      "<h1>original</h1>",
      "utf-8"
    );
    writeFileSync(
      path.join(bundleDir, "assets", "app.js"),
      "console.log('original');",
      "utf-8"
    );
    const snap = await saveArtifactSnapshot({
      paths: ["bundle-restore"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const presented = await server.runtime.artifactStore.present({
      sessionId,
      botId: "default",
      key: "site",
      title: "Site",
      kind: "html",
      files: snap.files,
      entryPath: snap.entryPath,
      sourcePath: snap.sourcePath,
      totalBytes: snap.totalBytes,
      fileCount: snap.fileCount,
      blobOwnerSessionId: sessionId,
      description: null,
      turnId: "t1",
      stepId: "st1",
      toolCallId: "tc-bundle",
    });

    writeFileSync(path.join(bundleDir, "index.html"), "mutated", "utf-8");
    writeFileSync(path.join(bundleDir, "assets", "app.js"), "mutated", "utf-8");

    const restored = await server.client.artifact.restore({
      artifactId: presented.artifact.id,
      revisionId: presented.artifact.currentRevision.id,
    });

    expect(restored).toStrictEqual({
      restoredPath: "bundle-restore",
      fileCount: 2,
    });
    expect(readFileSync(path.join(bundleDir, "index.html"), "utf-8")).toBe(
      "<h1>original</h1>"
    );
    expect(
      readFileSync(path.join(bundleDir, "assets", "app.js"), "utf-8")
    ).toBe("console.log('original');");
  });

  test("deleting one revision keeps the other bytes and raises the latest revision", async () => {
    const first = await seedSessionArtifact({
      sessionId: "s-rev-delete",
      key: "draft",
      title: "Draft",
      relPath: "draft.md",
      content: "revision one",
      turnId: "t1",
    });
    const second = await seedSessionArtifact({
      sessionId: "s-rev-delete",
      key: "draft",
      title: "Draft",
      relPath: "draft.md",
      content: "revision two",
      turnId: "t2",
    });
    const artifactId = first.presented.artifact.id;
    const detail = await server.client.artifact.get({ artifactId });
    const [revisionOne] = detail.revisions;
    if (!revisionOne) {
      throw new Error("expected a first artifact revision");
    }

    await server.client.artifact.deleteRevision({
      artifactId,
      revisionId: revisionOne.id,
    });

    await expect(
      stat(artifactObjectPath(first.sessionDir, first.sha256))
    ).rejects.toThrow(/ENOENT/i);
    await expect(
      stat(artifactObjectPath(second.sessionDir, second.sha256))
    ).resolves.toBeDefined();
    const afterFirstDelete = await server.client.artifact.get({ artifactId });
    expect({
      revisions: afterFirstDelete.revisions.map(
        (revision) => revision.revisionNumber
      ),
      latest: afterFirstDelete.latestRevision,
    }).toStrictEqual({ revisions: [2], latest: 2 });
  });

  test("deleting the last revision soft-deletes the artifact", async () => {
    const only = await seedSessionArtifact({
      sessionId: "s-last-rev",
      key: "draft",
      title: "Draft",
      relPath: "draft.md",
      content: "only revision",
      turnId: "t1",
    });
    const artifactId = only.presented.artifact.id;

    await server.client.artifact.deleteRevision({
      artifactId,
      revisionId: only.presented.artifact.currentRevision.id,
    });

    await expect(
      stat(artifactObjectPath(only.sessionDir, only.sha256))
    ).rejects.toThrow(/ENOENT/i);
    await expect(
      server.client.artifact.get({ artifactId })
    ).rejects.toMatchObject({ code: "ARTIFACT_NOT_FOUND" });
    await expect(
      server.client.artifact.list({ sessionId: "s-last-rev" })
    ).resolves.toStrictEqual({ artifacts: [] });
  });

  test("prepareLocalOpen materializes named files with real extensions and cleans them on delete", async () => {
    const seeded = await seedSessionArtifact({
      sessionId: "s-local-open",
      key: "brief",
      title: "Architecture Brief",
      relPath: "docs/architecture-brief.md",
      content: "# Architecture\n\nReady to open.",
      turnId: "t1",
    });
    const artifactId = seeded.presented.artifact.id;
    const revisionId = seeded.presented.artifact.currentRevision.id;

    const first = await server.client.artifact.prepareLocalOpen({
      artifactId,
      revisionId,
    });
    const second = await server.client.artifact.prepareLocalOpen({
      artifactId,
      revisionId,
    });

    expect(first.path).toBe(second.path);
    expect(first.path.endsWith("/architecture-brief.md")).toBeTruthy();
    expect(readFileSync(first.path, "utf-8")).toBe(
      "# Architecture\n\nReady to open."
    );

    await server.client.artifact.delete({ artifactId });
    await expect(stat(first.path)).rejects.toThrow(/ENOENT/i);
    await expect(
      stat(artifactObjectPath(seeded.sessionDir, seeded.sha256))
    ).rejects.toThrow(/ENOENT/i);
  });
});
