/**
 * Workspace route assembly tests using real app, real database, and real filesystem.
 */
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createTestServer } from "./helpers";
import type { TestServer } from "./helpers";

let authHeaders: { readonly authorization: string };

let server: TestServer;
let root: string;

const openapi = async (pathAndQuery: string): Promise<Response> =>
  await server.app.request(`/api/openapi${pathAndQuery}`, {
    headers: authHeaders,
  });

describe("workspace routes", () => {
  beforeAll(async () => {
    server = await createTestServer("aify-workspace-route-");
    ({ authHeaders } = server);
    root = path.join(server.dir, "project");
    mkdirSync(path.join(root, "sub"), { recursive: true });
    writeFileSync(path.join(root, "hello.txt"), "hello\nworld\n");
    writeFileSync(path.join(root, "AGENTS.md"), "agents\n");
    symlinkSync(path.join(root, "AGENTS.md"), path.join(root, "CLAUDE.md"));
    writeFileSync(path.join(server.dir, "outside.txt"), "outside\n");

    const project = await server.runtime.projectRepo.create({
      name: "Workspace",
      primaryDir: root,
      additionalDirs: [],
    });
    await server.runtime.store.saveSession({
      id: "s1",
      title: "Workspace",
      metadata: {},
      projectId: project?.id ?? null,
    });
  });

  afterAll(async () => {
    await server.close();
  });

  test("lists entries over the OpenAPI surface", async () => {
    const response = await openapi("/workspace/entries?sessionId=s1&path=.");
    const body = (await response.json()) as {
      path: string;
      entries: { name: string }[];
    };

    expect(response.status).toBe(200);
    expect(body.path).toBe("");
    expect(body.entries.map((entry) => entry.name)).toStrictEqual(
      expect.arrayContaining(["hello.txt", "sub"])
    );
  });

  test("reads one page with numeric query parameters", async () => {
    const response = await openapi(
      "/workspace/read?sessionId=s1&path=hello.txt&offset=2&limit=1"
    );
    const body = (await response.json()) as {
      kind: string;
      text: string;
      lines: number;
      eof: boolean;
      offset: number;
    };

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      kind: "text",
      text: "world",
      lines: 1,
      offset: 2,
    });
    expect(body.eof).toBeTruthy();
  });

  test("reads a linked file such as CLAUDE.md", async () => {
    const response = await openapi(
      "/workspace/read?sessionId=s1&path=CLAUDE.md"
    );
    const body = (await response.json()) as {
      text: string;
      absolutePath: string;
      bytes: number;
    };

    expect(response.status).toBe(200);
    expect(body.text).toBe("agents");
    expect(body.bytes).toBe("agents\n".length);
    expect(
      body.absolutePath.endsWith(path.join("project", "AGENTS.md"))
    ).toBeTruthy();
  });

  test("answers stat with a version", async () => {
    const response = await openapi(
      "/workspace/stat?sessionId=s1&path=hello.txt"
    );
    const body = (await response.json()) as { version: string; bytes: number };

    expect(response.status).toBe(200);
    expect(body.version).toStrictEqual(expect.any(String));
    expect(body.bytes).toBe("hello\nworld\n".length);
  });

  test("answers an unknown session with the typed error", async () => {
    const response = await openapi("/workspace/entries?sessionId=nope&path=.");
    const body = (await response.json()) as { code: string };

    expect(response.status).toBe(404);
    expect(body.code).toBe("SESSION_NOT_FOUND");
  });

  test("protects the file route with the same bearer token", async () => {
    const response = await server.app.request(
      "/api/workspace/file?sessionId=s1&path=hello.txt"
    );

    expect(response.status).toBe(401);
  });

  test("serves the file route with a redirect then the bytes", async () => {
    const statResponse = await openapi(
      "/workspace/stat?sessionId=s1&path=hello.txt"
    );
    const stat = (await statResponse.json()) as { version: string };

    const redirect = await server.app.request(
      "/api/workspace/file?sessionId=s1&path=hello.txt",
      { headers: authHeaders }
    );
    expect(redirect.status).toBe(302);
    const location = redirect.headers.get("location") ?? "";
    expect(location).toContain(`v=${encodeURIComponent(stat.version)}`);

    const served = await server.app.request(location, { headers: authHeaders });
    expect(served.status).toBe(200);
    await expect(served.text()).resolves.toBe("hello\nworld\n");
  });

  test("refuses a file outside the project", async () => {
    const outside = path.join(server.dir, "outside.txt");
    const response = await server.app.request(
      `/api/workspace/file?sessionId=s1&path=${encodeURIComponent(outside)}`,
      { headers: authHeaders }
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toStrictEqual({
      error: "WORKSPACE_OUTSIDE",
    });
  });

  test("locates workspace root, subdirectories, and files over HTTP", async () => {
    const realRoot = realpathSync(root);

    const rootRes = await openapi("/workspace/locate?sessionId=s1&path=.");
    expect(rootRes.status).toBe(200);
    await expect(rootRes.json()).resolves.toStrictEqual({
      absolutePath: realRoot,
      kind: "directory",
    });

    const fileRes = await openapi(
      "/workspace/locate?sessionId=s1&path=hello.txt"
    );
    expect(fileRes.status).toBe(200);
    await expect(fileRes.json()).resolves.toStrictEqual({
      absolutePath: path.join(realRoot, "hello.txt"),
      kind: "file",
    });
  });
});
