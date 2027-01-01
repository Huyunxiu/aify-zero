import { describe, expect, it, vi } from "vitest";

import {
  assertPublicHttpUrl,
  DeepSeekToolsError,
  fetchWebPage,
  searchImages,
  searchWeb,
} from "../src/client";
import type { DeepSeekFetchLike } from "../src/client";
import {
  createDeepSeekToolsTransport,
  DEEPSEEK_TOOL_DEFINITIONS,
  handleDeepSeekToolsRpc,
} from "../src/mcp-server";
import { createStdioClientConfig } from "../src/stdio";

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

describe("DeepSeek Tools HTTP client", () => {
  it("runs text web search and preserves source metadata", async () => {
    const mockFetch = vi.fn<DeepSeekFetchLike>().mockResolvedValue(
      jsonResponse({
        results: [
          {
            title: "DeepSeek API Docs",
            url: "https://api-docs.deepseek.com/zh-cn/guides/search/",
            snippet: "Official search guide.",
            site_name: "DeepSeek",
            site_icon: "https://api-docs.deepseek.com/favicon.ico",
            published_at: "2026-10-01",
            authority_score: 0.98,
          },
        ],
      })
    );

    const hits = await searchWeb(
      {
        apiKey: "sk-ds-test",
        baseURL: "https://api.deepseek.com/",
        localization: "1.2.3.4",
        fetch: mockFetch,
      },
      { query: "DeepSeek search API", count: 5, needContent: false }
    );

    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(url).toBe("https://api.deepseek.com/v1/tools/search");
    expect(init?.headers).toMatchObject({
      Authorization: "Bearer sk-ds-test",
    });
    const rawBody = typeof init?.body === "string" ? init.body : "";
    expect(JSON.parse(rawBody)).toStrictEqual({
      type: "text",
      query: "DeepSeek search API",
      count: 5,
      need_content: false,
      localization: "1.2.3.4",
    });
    expect(hits).toStrictEqual([
      {
        title: "DeepSeek API Docs",
        url: "https://api-docs.deepseek.com/zh-cn/guides/search/",
        snippet: "Official search guide.",
        siteName: "DeepSeek",
        siteIcon: "https://api-docs.deepseek.com/favicon.ico",
        publishedAt: "2026-10-01",
        authorityScore: 0.98,
        content: null,
      },
    ]);
  });

  it("supports text_to_image and image_to_image searches and rejects private SSRF image URLs", async () => {
    const mockFetch = vi.fn<DeepSeekFetchLike>().mockResolvedValue(
      jsonResponse({
        results: [
          {
            title: "Sample Image",
            url: "https://example.com/gallery/1",
            image_url: "https://cdn.example.com/1.png",
            snippet: "A sample image.",
          },
        ],
      })
    );

    const hits = await searchImages(
      { apiKey: "sk-ds-test", fetch: mockFetch },
      {
        mode: "image_to_image",
        imageUrl: "https://example.com/ref.png",
        count: 3,
      }
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.imageUrl).toBe("https://cdn.example.com/1.png");

    await expect(
      searchImages(
        { apiKey: "sk-ds-test", fetch: mockFetch },
        {
          mode: "image_to_image",
          imageUrl: "http://127.0.0.1:8080/internal.png",
        }
      )
    ).rejects.toThrow(DeepSeekToolsError);
  });

  it("fetches public web pages and rejects non-HTTP(S) and loopback SSRF targets", async () => {
    const mockFetch = vi.fn<DeepSeekFetchLike>().mockResolvedValue(
      jsonResponse({
        title: "Example Page",
        url: "https://example.com/post",
        content: "# Heading\n\nBody text.",
        published_at: "2026-11-01",
      })
    );

    const page = await fetchWebPage(
      { apiKey: "sk-ds-test", fetch: mockFetch },
      { url: "https://example.com/post" }
    );
    expect(page).toStrictEqual({
      url: "https://example.com/post",
      title: "Example Page",
      content: "# Heading\n\nBody text.",
      publishedAt: "2026-11-01",
    });

    expect(() => assertPublicHttpUrl("file:///etc/passwd")).toThrow(
      /Unsupported URL protocol/
    );
    expect(() => assertPublicHttpUrl("http://localhost:3000/secret")).toThrow(
      /Blocked private or loopback host/
    );
    expect(() => assertPublicHttpUrl("http://192.168.1.1/admin")).toThrow(
      /Blocked private or loopback host/
    );
  });

  it("surfaces HTTP 429 and AbortSignal errors cleanly", async () => {
    const rateLimitedFetch = vi
      .fn<DeepSeekFetchLike>()
      .mockResolvedValue(
        jsonResponse({ error: { message: "Rate limit exceeded" } }, 429)
      );
    await expect(
      searchWeb(
        { apiKey: "sk-ds-test", fetch: rateLimitedFetch },
        { query: "hello" }
      )
    ).rejects.toThrow("DeepSeek API error (429): Rate limit exceeded");

    const controller = new AbortController();
    controller.abort();
    const abortingFetch = vi
      .fn<DeepSeekFetchLike>()
      .mockRejectedValue(new DOMException("Aborted", "AbortError"));
    await expect(
      searchWeb(
        { apiKey: "sk-ds-test", fetch: abortingFetch },
        { query: "hello", signal: controller.signal }
      )
    ).rejects.toThrow("DeepSeek API request was aborted.");
  });
});

describe("@aify/deepseek-tools MCP server & stdio config", () => {
  it("declares all three tools with readOnlyHint: true and handles MCP JSON-RPC calls", async () => {
    expect(DEEPSEEK_TOOL_DEFINITIONS).toHaveLength(3);
    for (const def of DEEPSEEK_TOOL_DEFINITIONS) {
      expect(def.annotations.readOnlyHint).toBeTruthy();
    }

    const mockFetch = vi.fn<DeepSeekFetchLike>().mockResolvedValue(
      jsonResponse({
        results: [
          {
            title: "Result 1",
            url: "https://example.com/1",
            snippet: "Summary 1",
          },
        ],
      })
    );

    const transport = createDeepSeekToolsTransport({
      context: {
        sessionId: "sess-1",
        ancestorSessionIds: [],
        botId: "default",
        workspaceDir: "/tmp/ds",
        config: { baseURL: "https://api.deepseek.com" },
        secrets: { apiKey: "sk-ds-secret" },
      },
      fetch: mockFetch,
    });

    const replies: Record<string, unknown>[] = [];
    Object.assign(transport, {
      onmessage: (msg: unknown) => {
        replies.push(msg as Record<string, unknown>);
      },
    });
    await transport.start();
    await transport.send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    await transport.send({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "deepseek_web_search",
        arguments: { query: "aify zero" },
      },
    });

    await vi.waitFor(() => {
      expect(replies).toHaveLength(2);
    });
    const listResult = replies[0]?.result as { tools?: unknown[] } | undefined;
    const callResult = replies[1]?.result as
      | {
          isError?: boolean;
          content?: { text: string }[];
          structuredContent?: { results: unknown[] };
        }
      | undefined;
    expect({
      toolCount: listResult?.tools?.length,
      isError: callResult?.isError,
      text: callResult?.content?.[0]?.text,
      resultCount: callResult?.structuredContent?.results.length,
    }).toMatchObject({
      toolCount: 3,
      isError: undefined,
      text: expect.stringContaining(
        "[Result 1](https://example.com/1)"
      ) as string,
      resultCount: 1,
    });
    await transport.close();
  });

  it("reads standalone stdio environment variables for future external Registry distribution", async () => {
    const config = createStdioClientConfig({
      DEEPSEEK_API_KEY: "sk-stdio-key",
      DEEPSEEK_BASE_URL: "https://custom.deepseek.test",
      DEEPSEEK_LOCALIZATION: "8.8.8.8",
    });
    expect(config).toStrictEqual({
      apiKey: "sk-stdio-key",
      baseURL: "https://custom.deepseek.test",
      localization: "8.8.8.8",
    });

    const initReply = await handleDeepSeekToolsRpc(config, {
      jsonrpc: "2.0",
      id: 10,
      method: "initialize",
    });
    expect(initReply).toMatchObject({
      id: 10,
      result: {
        serverInfo: { name: "deepseek-tools" },
      },
    });
  });
});
