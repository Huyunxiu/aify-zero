import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { saveArtifactSnapshot } from "@workspace/agent";
import {
  ARTIFACT_UI_SDK_WEB_VERSION,
  artifactUiSdkWebUrls,
} from "@workspace/agent-client";
import { session_table } from "@workspace/db";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { UI_SDK_WEB_VERSION } from "../src/artifact/ui-sdk-web.generated";
import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let server: TestServer;

function artifactUrl(
  sessionId: string,
  revisionId: string,
  relativePath: string,
  download = false
): string {
  const encodedPath = relativePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const base = `/api/artifact/${encodeURIComponent(sessionId)}/${encodeURIComponent(revisionId)}/${encodedPath}`;
  return download ? `${base}?download=1` : base;
}

describe("artifact byte route", () => {
  const sessionId = "art-route-s1";
  let workspaceDir = "";
  let sessionDir = "";
  let htmlRevisionId = "";
  let videoRevisionId = "";
  let artifactId = "";
  const videoBytes = Buffer.from("0123456789abcdef");

  beforeAll(async () => {
    server = await createTestServer("aify-artifact-route-");
    workspaceDir = path.join(server.dir, "ws");
    sessionDir = server.runtime.paths.getSessionDir(sessionId);
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(sessionDir, { recursive: true });

    await server.db.insert(session_table).values({
      id: sessionId,
      title: "Artifact Route Session",
      botId: "default",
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
    const snap = await saveArtifactSnapshot({
      paths: ["site"],
      sessionDir,
      allowedRoots: [workspaceDir, sessionDir],
      primaryProjectDir: workspaceDir,
    });
    const presentedHtml = await server.runtime.artifactStore.present({
      sessionId,
      botId: "default",
      key: "demo-site",
      title: "Demo Site",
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
      toolCallId: "tc-html",
    });
    htmlRevisionId = presentedHtml.artifact.currentRevision.id;
    artifactId = presentedHtml.artifact.id;

    writeFileSync(path.join(workspaceDir, "clip.mp4"), videoBytes);
    const videoSnap = await saveArtifactSnapshot({
      paths: ["clip.mp4"],
      sessionDir,
      allowedRoots: [workspaceDir, sessionDir],
      primaryProjectDir: workspaceDir,
    });
    const presentedVideo = await server.runtime.artifactStore.present({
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
    videoRevisionId = presentedVideo.artifact.currentRevision.id;
  });

  afterAll(async () => {
    await server.close();
  });

  test("serves whitelisted HTML bundle bytes with opaque-sandbox preview headers", async () => {
    const res = await server.app.request(
      artifactUrl(sessionId, htmlRevisionId, "index.html")
    );
    const body = await res.text();

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect({
      csp: res.headers.get("content-security-policy"),
      nosniff: res.headers.get("x-content-type-options"),
      acao: res.headers.get("access-control-allow-origin"),
      cache: res.headers.get("cache-control"),
    }).toStrictEqual({
      csp: expect.stringContaining("sandbox allow-scripts;"),
      nosniff: "nosniff",
      acao: "*",
      cache: "private, max-age=31536000, immutable",
    });
    expect(res.headers.get("content-security-policy")).toContain(
      "form-action 'none'"
    );
    expect(body).toContain("assets/app.js");
  });

  test("omits sandbox directive for downloads and non-document assets", async () => {
    const jsRes = await server.app.request(
      artifactUrl(sessionId, htmlRevisionId, "assets/app.js"),
      { method: "HEAD" }
    );
    const dlRes = await server.app.request(
      artifactUrl(sessionId, htmlRevisionId, "index.html", true)
    );
    const videoRes = await server.app.request(
      artifactUrl(sessionId, videoRevisionId, "clip.mp4"),
      { method: "HEAD" }
    );

    expect({
      jsCsp: jsRes.headers.get("content-security-policy"),
      dlCsp: dlRes.headers.get("content-security-policy"),
      videoCsp: videoRes.headers.get("content-security-policy"),
    }).toStrictEqual({
      jsCsp: expect.not.stringContaining("sandbox allow-scripts"),
      dlCsp: expect.not.stringContaining("sandbox allow-scripts"),
      videoCsp: expect.not.stringContaining("sandbox allow-scripts"),
    });
  });

  test("serves nested bundle assets and supports HEAD and download disposition", async () => {
    const jsRes = await server.app.request(
      artifactUrl(sessionId, htmlRevisionId, "assets/app.js"),
      { method: "HEAD" }
    );
    const dlRes = await server.app.request(
      artifactUrl(sessionId, htmlRevisionId, "index.html", true)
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
      artifactUrl(sessionId, videoRevisionId, "clip.mp4"),
      { headers: { range: "bytes=2-5" } }
    );
    const slice = Buffer.from(await partial.arrayBuffer()).toString("utf-8");
    const invalid = await server.app.request(
      artifactUrl(sessionId, videoRevisionId, "clip.mp4"),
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
      `/api/artifact/${sessionId}/${htmlRevisionId}/..%2Fsecret.txt`
    );
    const missing = await server.app.request(
      artifactUrl(sessionId, htmlRevisionId, "does-not-exist.txt")
    );

    await server.runtime.artifactStore.deleteRevision({
      artifactId,
      revisionId: htmlRevisionId,
    });
    const afterDelete = await server.app.request(
      artifactUrl(sessionId, htmlRevisionId, "index.html")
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

  test("serves version-pinned @ui-sdk/web runtime assets unauthenticated with immutable CORS headers", async () => {
    expect(UI_SDK_WEB_VERSION).toBe(ARTIFACT_UI_SDK_WEB_VERSION);
    const urls = artifactUiSdkWebUrls();

    const jsRes = await server.app.request(urls.scriptUrl);
    const cssRes = await server.app.request(urls.styleUrl);
    const chunkRes = await server.app.request(`${urls.baseUrl}tabs.js`);
    const headRes = await server.app.request(urls.scriptUrl, {
      method: "HEAD",
    });

    const [jsText, cssText, chunkText, headBytes] = await Promise.all([
      jsRes.text(),
      cssRes.text(),
      chunkRes.text(),
      headRes.arrayBuffer(),
    ]);

    expect({
      jsStatus: jsRes.status,
      jsType: jsRes.headers.get("content-type"),
      jsCors: jsRes.headers.get("access-control-allow-origin"),
      jsCache: jsRes.headers.get("cache-control"),
      jsNoSniff: jsRes.headers.get("x-content-type-options"),
      jsHasUi: jsText.includes("ui-"),
      cssStatus: cssRes.status,
      cssType: cssRes.headers.get("content-type"),
      cssHasUi: cssText.includes("ui-"),
      chunkStatus: chunkRes.status,
      chunkType: chunkRes.headers.get("content-type"),
      chunkHasTabs: chunkText.includes("ui-tabs"),
      headStatus: headRes.status,
      headByteLength: headBytes.byteLength,
    }).toStrictEqual({
      jsStatus: 200,
      jsType: "text/javascript; charset=utf-8",
      jsCors: "*",
      jsCache: "public, max-age=31536000, immutable",
      jsNoSniff: "nosniff",
      jsHasUi: true,
      cssStatus: 200,
      cssType: "text/css; charset=utf-8",
      cssHasUi: true,
      chunkStatus: 200,
      chunkType: "text/javascript; charset=utf-8",
      chunkHasTabs: true,
      headStatus: 200,
      headByteLength: 0,
    });

    const wrongVersion = await server.app.request(
      "/api/artifact-assets/ui-sdk-web@0.0.0-wrong/web.js"
    );
    const traversal = await server.app.request(
      `/api/artifact-assets/ui-sdk-web@${ARTIFACT_UI_SDK_WEB_VERSION}/..%2Fsecret.js`
    );
    expect({
      wrongVersionStatus: wrongVersion.status,
      traversalStatus: traversal.status,
    }).toStrictEqual({
      wrongVersionStatus: 404,
      traversalStatus: 404,
    });
  });
});
