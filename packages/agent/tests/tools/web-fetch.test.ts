import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, test } from "vitest";

import type { AgentContext } from "../../src/agent-context";
import { createWebFetchTool } from "../../src/tools/web-fetch";

const servers: Server[] = [];

async function startServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void
): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

async function fetchUrl(url: string) {
  const tool = createWebFetchTool({
    agentContext: {} as unknown as AgentContext,
  });
  const execute = tool.execute as unknown as (
    input: { url: string },
    options: unknown
  ) => Promise<{ output: string; code: string; metadata: { url: string } }>;

  return await execute({ url }, { toolCallId: "call-1", messages: [] });
}

describe("web-fetch redirects", () => {
  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          })
      )
    );
  });

  test("follows a redirect that stays on the requested host", async () => {
    let landedHits = 0;
    const base = await startServer((request, response) => {
      if (request.url === "/start") {
        response.writeHead(302, { location: "/landed" });
        response.end();
        return;
      }
      if (request.url === "/landed") {
        landedHits += 1;
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("landed");
        return;
      }
      response.writeHead(404);
      response.end();
    });

    const result = await fetchUrl(`${base}/start`);

    expect(result).toMatchObject({ code: "ok", output: "landed" });
    expect(result.metadata.url).toBe(`${base}/landed`);
    expect(landedHits).toBe(1);
  });

  test("stops a redirect to a non-http scheme", async () => {
    const base = await startServer((_request, response) => {
      response.writeHead(302, { location: "file:///etc/passwd" });
      response.end();
    });

    const result = await fetchUrl(`${base}/start`);

    expect(result.code).toBe("error");
    expect(result.output).toContain("unsafe redirect");
    expect(result.output).toContain("file:///etc/passwd");
  });

  test("stops after the redirect limit", async () => {
    let hits = 0;
    const base = await startServer((_request, response) => {
      hits += 1;
      response.writeHead(302, { location: "/loop" });
      response.end();
    });

    const result = await fetchUrl(`${base}/loop`);

    expect(result.code).toBe("error");
    expect(result.output).toContain("Too many redirects");
    expect(hits).toBe(6);
  });

  test("reports a redirect without a location as an error", async () => {
    const base = await startServer((_request, response) => {
      response.writeHead(302);
      response.end();
    });

    const result = await fetchUrl(`${base}/start`);

    expect(result.code).toBe("error");
    expect(result.output).toContain("status code: 302");
  });

  test("stops a redirect that leaves the requested host", async () => {
    let landedHits = 0;
    const base = await startServer((request, response) => {
      const port = request.headers.host?.split(":")[1] ?? "";
      if (request.url === "/start") {
        response.writeHead(302, {
          location: `http://localhost:${port}/landed`,
        });
        response.end();
        return;
      }
      landedHits += 1;
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("landed");
    });

    const result = await fetchUrl(`${base}/start`);

    expect(result.code).toBe("error");
    expect(result.output).toContain("unsafe redirect");
    expect(result.output).toContain("localhost");
    expect(landedHits).toBe(0);
  });
});
