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
});
