import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { saveDeliverableSnapshot } from "@workspace/agent";
import { project_table, session_table } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;

function deliverableUrl(
  sessionId: string,
  revisionId: string,
  relativePath: string,
  download = false
): string {
  const encodedPath = relativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const base = `/api/deliverable/${encodeURIComponent(sessionId)}/${encodeURIComponent(revisionId)}/${encodedPath}`;
  return download ? `${base}?download=1` : base;
}

describe("deliverable byte route and static HTML sandbox proxy", () => {
  const sessionId = "dlv-route-s1";
  let workspaceDir = "";
  let sessionDir = "";
  let htmlRevisionId = "";
  let videoRevisionId = "";
  let deliverableId = "";
  const videoBytes = Buffer.from("0123456789abcdef");

  beforeAll(async () => {
    server = await createTestServer("aify-deliverable-route-");
    workspaceDir = path.join(server.dir, "ws");
    sessionDir = server.runtime.paths.getSessionDir(sessionId);
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(sessionDir, { recursive: true });

    await server.db.insert(project_table).values({
      id: "proj-dlv-route",
      name: "Deliverable Route Project",
      primaryDir: workspaceDir,
    });
    await server.db.insert(session_table).values({
      id: sessionId,
      title: "Deliverable Route Session",
      botId: "default",
      projectId: "proj-dlv-route",
      kind: "main",
      status: "idle",
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    });

    const bundleDir = path.join(workspaceDir, "site");
    mkdirSync(path.join(bundleDir, "assets"), { recursive: true });
    writeFileSync(
      path.join(bundleDir, "index.html"),
      "<html><body><script src='./assets/app.js'></script></body></html>",
      "utf-8"
    );
    writeFileSync(
      path.join(bundleDir, "assets", "app.js"),
      "window.__ok = true;",
      "utf-8"
    );
    const snap = await saveDeliverableSnapshot({
      paths: ["site"],
      sessionDir,
      allowedRoots: [workspaceDir, sessionDir],
      primaryProjectDir: workspaceDir,
    });
    const presentedHtml = await server.runtime.deliverableStore.present({
      sessionId,
      botId: "default",
      key: "demo-site",
      title: "Demo Site",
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
      toolCallId: "tc-html",
    });
    htmlRevisionId = presentedHtml.deliverable.currentRevision.id;
    deliverableId = presentedHtml.deliverable.id;

    writeFileSync(path.join(workspaceDir, "clip.mp4"), videoBytes);
    const videoSnap = await saveDeliverableSnapshot({
      paths: ["clip.mp4"],
      sessionDir,
      allowedRoots: [workspaceDir, sessionDir],
      primaryProjectDir: workspaceDir,
    });
    const presentedVideo = await server.runtime.deliverableStore.present({
      sessionId,
      botId: "default",
      key: "demo-video",
      title: "Demo Video",
      kind: "video",
      files: videoSnap.files,
      entryPath: videoSnap.entryPath,
      sourcePath: videoSnap.sourcePath,
      totalBytes: videoSnap.totalBytes,
      fileCount: videoSnap.fileCount,
      blobOwnerSessionId: sessionId,
      description: null,
      turnId: "t2",
      stepId: "st2",
      toolCallId: "tc-video",
    });
    videoRevisionId = presentedVideo.deliverable.currentRevision.id;
  });

  afterAll(async () => {
    await server.close();
  });

  test("serves direct HTML bytes with strict zero-script sandbox CSP", async () => {
    const res = await server.app.request(
      deliverableUrl(sessionId, htmlRevisionId, "index.html")
    );
    const body = await res.text();
    const csp = res.headers.get("content-security-policy") ?? "";

    expect({
      status: res.status,
      contentType: res.headers.get("content-type"),
      startsWithSandbox: csp.startsWith("sandbox; default-src 'none'"),
      allowsScripts: csp.includes("allow-scripts"),
      allowsSameOrigin: csp.includes("allow-same-origin"),
      nosniff: res.headers.get("x-content-type-options"),
      cache: res.headers.get("cache-control"),
      hasAssetRef: body.includes("assets/app.js"),
    }).toStrictEqual({
      status: 200,
      contentType: "text/html; charset=utf-8",
      startsWithSandbox: true,
      allowsScripts: false,
      allowsSameOrigin: false,
      nosniff: "nosniff",
      cache: "private, max-age=31536000, immutable",
      hasAssetRef: true,
    });
  });

  test("serves static HTML deliverables and workspace HTML reports through the Sandbox Proxy with untrusted-content CSP", async () => {
    const dlvTicket =
      await server.client.deliverable.createStaticHtmlPreviewTicket({
        source: "deliverable",
        sessionId,
        revisionId: htmlRevisionId,
        entryPath: "index.html",
      });
    const dlvRes = await server.app.request(dlvTicket.renderUrl);
    const dlvCsp = dlvRes.headers.get("content-security-policy") ?? "";
    const siblingRes = await server.app.request(
      `${dlvTicket.renderUrl}/assets/app.js`
    );

    writeFileSync(
      path.join(workspaceDir, "report.html"),
      "<h1>Static report</h1>",
      "utf-8"
    );
    const wsTicket =
      await server.client.deliverable.createStaticHtmlPreviewTicket({
        source: "workspace",
        sessionId,
        path: "report.html",
      });
    const wsRes = await server.app.request(wsTicket.renderUrl);
    const wsCsp = wsRes.headers.get("content-security-policy") ?? "";

    expect({
      dlvStatus: dlvRes.status,
      dlvSandbox: dlvCsp.includes("sandbox allow-scripts"),
      dlvNoConnect: dlvCsp.includes("connect-src 'none'"),
      dlvNoSameOrigin: !dlvCsp.includes("allow-same-origin"),
      siblingStatus: siblingRes.status,
      siblingText: await siblingRes.text(),
      wsStatus: wsRes.status,
      wsText: await wsRes.text(),
      wsNoConnect: wsCsp.includes("connect-src 'none'"),
    }).toStrictEqual({
      dlvStatus: 200,
      dlvSandbox: true,
      dlvNoConnect: true,
      dlvNoSameOrigin: true,
      siblingStatus: 200,
      siblingText: "window.__ok = true;",
      wsStatus: 200,
      wsText: "<h1>Static report</h1>",
      wsNoConnect: true,
    });
  });

  test("serves nested bundle assets and supports HEAD and download disposition", async () => {
    const jsRes = await server.app.request(
      deliverableUrl(sessionId, htmlRevisionId, "assets/app.js"),
      { method: "HEAD" }
    );
    const dlRes = await server.app.request(
      deliverableUrl(sessionId, htmlRevisionId, "index.html", true)
    );

    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-length")).toBe(
      String("window.__ok = true;".length)
    );
    await expect(jsRes.arrayBuffer()).resolves.toHaveProperty("byteLength", 0);
    expect(dlRes.headers.get("content-disposition")).toContain("attachment;");
    expect(dlRes.headers.get("content-disposition")).toContain("index.html");
  });

  test("supports HTTP Range requests (206) and rejects invalid ranges (416)", async () => {
    const partial = await server.app.request(
      deliverableUrl(sessionId, videoRevisionId, "clip.mp4"),
      { headers: { range: "bytes=2-5" } }
    );
    const slice = Buffer.from(await partial.arrayBuffer()).toString("utf-8");
    const invalid = await server.app.request(
      deliverableUrl(sessionId, videoRevisionId, "clip.mp4"),
      { headers: { range: "bytes=999-1000" } }
    );

    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe(
      `bytes 2-5/${videoBytes.byteLength}`
    );
    expect(slice).toBe("2345");
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("content-range")).toBe(
      `bytes */${videoBytes.byteLength}`
    );
  });

  test("rejects traversal and returns 404 for unlisted or deleted files", async () => {
    const traversal = await server.app.request(
      `/api/deliverable/${sessionId}/${htmlRevisionId}/..%2Fsecret.txt`
    );
    const missing = await server.app.request(
      deliverableUrl(sessionId, htmlRevisionId, "does-not-exist.txt")
    );

    await server.runtime.deliverableStore.deleteRevision({
      deliverableId,
      revisionId: htmlRevisionId,
    });
    const afterDelete = await server.app.request(
      deliverableUrl(sessionId, htmlRevisionId, "index.html")
    );

    expect(traversal.status).toBe(400);
    expect(missing.status).toBe(404);
    expect(afterDelete.status).toBe(404);
  });

  test("preserves strict sandbox CSP on /api/workspace/file", async () => {
    const sessionFile = path.join(sessionDir, "preview.html");
    writeFileSync(sessionFile, "<h1>ws</h1>", "utf-8");
    const res = await server.app.request(
      `/api/workspace/file?sessionId=${sessionId}&path=${encodeURIComponent(sessionFile)}&v=missing`,
      { headers: server.authHeaders }
    );

    expect(res.headers.get("content-security-policy")).toBe(
      "sandbox; default-src 'none'"
    );
  });
});
