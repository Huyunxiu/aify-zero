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

describe("deliverable oRPC router & store lifecycle", () => {
  let projectDir = "";

  beforeAll(async () => {
    server = await createTestServer("aify-deliverable-router-");
    projectDir = path.join(server.dir, "proj");
    mkdirSync(projectDir, { recursive: true });
    await server.db.insert(project_table).values({
      id: "proj-dlv",
      name: "Deliverable Project",
      primaryDir: projectDir,
    });
  });

  afterAll(async () => {
    await server.close();
  });

  async function seedSessionDeliverable(input: {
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
        projectId: "proj-dlv",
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

    const snap = await saveDeliverableSnapshot({
      paths: [input.relPath],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });

    const presented = await server.runtime.deliverableStore.present({
      sessionId: input.sessionId,
      botId,
      key: input.key,
      title: input.title,
      kind: snap.files[0]?.mediaType.startsWith("text/markdown")
        ? "document"
        : "spreadsheet",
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
    const first = await seedSessionDeliverable({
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
    await seedSessionDeliverable({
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
    await seedSessionDeliverable({
      sessionId: "s-list",
      key: "nav",
      title: "Nav Preview",
      relPath: "nav.md",
      content: "# nav v2",
      turnId: "t3",
    });

    const active = await server.client.deliverable.list({
      sessionId: "s-list",
    });
    expect(
      active.deliverables.map((d) => `${d.key}:v${d.latestRevision}`)
    ).toStrictEqual(["nav:v2", "header:v1"]);

    const detail = await server.client.deliverable.get({
      deliverableId: first.presented.deliverable.id,
    });
    expect(detail.revisions.map((r) => r.revisionNumber)).toStrictEqual([1, 2]);
    expect(detail.localEntryPaths[detail.revisions[0]!.id]).toContain(
      first.sha256
    );

    await server.client.deliverable.archive({
      deliverableId: first.presented.deliverable.id,
      archived: true,
    });
    const afterArchive = await server.client.deliverable.list({
      sessionId: "s-list",
    });
    const withArchived = await server.client.deliverable.list({
      sessionId: "s-list",
      includeArchived: true,
    });
    expect(afterArchive.deliverables.map((d) => d.key)).toStrictEqual([
      "header",
    ]);
    expect(withArchived.deliverables).toHaveLength(2);
  });

  test("inherits pre-fork deliverables zero-copy and preserves shared blobs when deleting only one session", async () => {
    const src = await seedSessionDeliverable({
      sessionId: "s-fork-src",
      key: "spec",
      title: "Shared Spec",
      relPath: "spec.md",
      content: "fork shared body",
      turnId: "t-pre",
    });
    await seedSessionDeliverable({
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
      projectId: "proj-dlv",
      kind: "main",
      status: "idle",
      forkedFromSessionId: "s-fork-src",
      createdAt: new Date(2000),
      updatedAt: new Date(2000),
    });

    await server.runtime.deliverableStore.copyForFork({
      sourceSessionId: "s-fork-src",
      targetSessionId: "s-fork-child",
      targetBotId: "default",
      upToTurnIds: new Set(["t-pre"]),
      forkedAt: 1500,
    });

    const forkedList = await server.client.deliverable.list({
      sessionId: "s-fork-child",
    });
    expect(forkedList.deliverables.map((d) => d.key)).toStrictEqual(["spec"]);

    await server.client.deliverable.delete({
      deliverableId: forkedList.deliverables[0]!.id,
    });
    const objectFile = deliverableObjectPath(src.sessionDir, src.sha256);
    await expect(stat(objectFile)).resolves.toBeDefined();

    await server.client.deliverable.delete({
      deliverableId: src.presented.deliverable.id,
    });
    await expect(stat(objectFile)).rejects.toThrow(/ENOENT/i);
  });

  test("restores snapshot to workspace and refuses escaping paths", async () => {
    const created = await seedSessionDeliverable({
      sessionId: "s-restore",
      key: "draft",
      title: "Draft",
      relPath: "nested/draft.md",
      content: "immutable content",
      turnId: "t1",
    });

    writeFileSync(path.join(projectDir, "nested/draft.md"), "mutated", "utf-8");
    const restored = await server.client.deliverable.restore({
      deliverableId: created.presented.deliverable.id,
      revisionId: created.presented.deliverable.currentRevision.id,
    });

    expect(restored.restoredPath).toBe("nested/draft.md");
    expect(
      readFileSync(path.join(projectDir, "nested/draft.md"), "utf-8")
    ).toBe("immutable content");

    await expect(
      server.client.deliverable.restore({
        deliverableId: created.presented.deliverable.id,
        revisionId: created.presented.deliverable.currentRevision.id,
        targetPath: "../outside.md",
      })
    ).rejects.toThrow(/outside/i);
  });

  test("presents one revision when the same tool call is retried", async () => {
    const sessionId = "s-idempotent";
    await server.db.insert(session_table).values({
      id: sessionId,
      title: "Retry Session",
      botId: "default",
      projectId: "proj-dlv",
      kind: "main",
      status: "idle",
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });
    const sessionDir = server.runtime.paths.getSessionDir(sessionId);
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(path.join(projectDir, "retry.md"), "# Retry", "utf-8");
    const snap = await saveDeliverableSnapshot({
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
      kind: "document" as const,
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

    const first = await server.runtime.deliverableStore.present(input);
    const second = await server.runtime.deliverableStore.present(input);
    const detail = await server.client.deliverable.get({
      deliverableId: first.deliverable.id,
    });

    expect(second.deliverable.id).toBe(first.deliverable.id);
    expect(second.deliverable.currentRevision.id).toBe(
      first.deliverable.currentRevision.id
    );
    expect(
      detail.revisions.map((revision) => revision.revisionNumber)
    ).toStrictEqual([1]);
  });

  test("adopts a subagent deliverable and serves the source bytes", async () => {
    const child = await seedSessionDeliverable({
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
      projectId: "proj-dlv",
      kind: "main",
      status: "idle",
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });

    const adopted = await server.runtime.deliverableStore.adoptFromSubagent({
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

    expect(adopted.deliverable.sessionId).toBe(parentSessionId);
    expect(adopted.deliverable.currentRevision.files[0]?.sha256).toBe(
      child.sha256
    );
    const response = await server.app.request(
      `/api/deliverable/${parentSessionId}/${adopted.deliverable.currentRevision.id}/adopt-chart.md`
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
      projectId: "proj-dlv",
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
    const snap = await saveDeliverableSnapshot({
      paths: ["bundle-restore"],
      sessionDir,
      allowedRoots: [projectDir, sessionDir],
      primaryProjectDir: projectDir,
    });
    const presented = await server.runtime.deliverableStore.present({
      sessionId,
      botId: "default",
      key: "site",
      title: "Site",
      kind: "bundle",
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

    const restored = await server.client.deliverable.restore({
      deliverableId: presented.deliverable.id,
      revisionId: presented.deliverable.currentRevision.id,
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
    const first = await seedSessionDeliverable({
      sessionId: "s-rev-delete",
      key: "draft",
      title: "Draft",
      relPath: "draft.md",
      content: "revision one",
      turnId: "t1",
    });
    const second = await seedSessionDeliverable({
      sessionId: "s-rev-delete",
      key: "draft",
      title: "Draft",
      relPath: "draft.md",
      content: "revision two",
      turnId: "t2",
    });
    const deliverableId = first.presented.deliverable.id;
    const detail = await server.client.deliverable.get({ deliverableId });
    const [revisionOne] = detail.revisions;
    if (!revisionOne) {
      throw new Error("expected a first deliverable revision");
    }

    await server.client.deliverable.deleteRevision({
      deliverableId,
      revisionId: revisionOne.id,
    });

    await expect(
      stat(deliverableObjectPath(first.sessionDir, first.sha256))
    ).rejects.toThrow(/ENOENT/i);
    await expect(
      stat(deliverableObjectPath(second.sessionDir, second.sha256))
    ).resolves.toBeDefined();
    const afterFirstDelete = await server.client.deliverable.get({
      deliverableId,
    });
    expect({
      revisions: afterFirstDelete.revisions.map(
        (revision) => revision.revisionNumber
      ),
      latest: afterFirstDelete.latestRevision,
    }).toStrictEqual({ revisions: [2], latest: 2 });
  });

  test("deleting the last revision soft-deletes the deliverable", async () => {
    const only = await seedSessionDeliverable({
      sessionId: "s-last-rev",
      key: "draft",
      title: "Draft",
      relPath: "draft.md",
      content: "only revision",
      turnId: "t1",
    });
    const deliverableId = only.presented.deliverable.id;

    await server.client.deliverable.deleteRevision({
      deliverableId,
      revisionId: only.presented.deliverable.currentRevision.id,
    });

    await expect(
      stat(deliverableObjectPath(only.sessionDir, only.sha256))
    ).rejects.toThrow(/ENOENT/i);
    await expect(
      server.client.deliverable.get({ deliverableId })
    ).rejects.toMatchObject({ code: "DELIVERABLE_NOT_FOUND" });
    await expect(
      server.client.deliverable.list({ sessionId: "s-last-rev" })
    ).resolves.toStrictEqual({ deliverables: [] });
  });

  test("prepareLocalOpen materializes named files with real extensions and cleans them on delete", async () => {
    const seeded = await seedSessionDeliverable({
      sessionId: "s-local-open",
      key: "brief",
      title: "Architecture Brief",
      relPath: "docs/architecture-brief.md",
      content: "# Architecture\n\nReady to open.",
      turnId: "t1",
    });
    const deliverableId = seeded.presented.deliverable.id;
    const revisionId = seeded.presented.deliverable.currentRevision.id;

    const first = await server.client.deliverable.prepareLocalOpen({
      deliverableId,
      revisionId,
    });
    const second = await server.client.deliverable.prepareLocalOpen({
      deliverableId,
      revisionId,
    });

    expect(first.path).toBe(second.path);
    expect(first.path.endsWith("/architecture-brief.md")).toBeTruthy();
    expect(readFileSync(first.path, "utf-8")).toBe(
      "# Architecture\n\nReady to open."
    );

    await server.client.deliverable.delete({ deliverableId });
    await expect(stat(first.path)).rejects.toThrow(/ENOENT/i);
    await expect(
      stat(deliverableObjectPath(seeded.sessionDir, seeded.sha256))
    ).rejects.toThrow(/ENOENT/i);
  });
});
