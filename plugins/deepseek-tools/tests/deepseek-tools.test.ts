import { describe, expect, it, vi } from "vitest";

import {
  assertPublicHttpUrl,
  DeepSeekToolsError,
  fetchWebPage,
  searchImages,
  searchWeb,
} from "../src/client";
import type { DeepSeekFetchLike } from "../src/client";
import { formatWebFetchResult } from "../src/format";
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
    for (const url of [
      "http://localhost:3000/secret",
      "http://localhost./secret",
      "http://[::ffff:0:127.0.0.1]/",
      "http://192.168.1.1/admin",
      "http://198.51.100.7/private",
      "http://[2002:7f00:1::]/",
      "http://[2001:db8::1]/",
    ]) {
      expect(() => assertPublicHttpUrl(url)).toThrow(
        /Blocked private or loopback host/
      );
    }
  });

  it("allows public fc/fd domains and blocks IPv6-mapped private hosts", () => {
    expect(assertPublicHttpUrl("https://fdic.gov/news").hostname).toBe(
      "fdic.gov"
    );
    expect(assertPublicHttpUrl("https://fc2.com/").hostname).toBe("fc2.com");
    expect(() => assertPublicHttpUrl("http://[::ffff:127.0.0.1]/")).toThrow(
      /Blocked private or loopback host/
    );
    expect(() =>
      assertPublicHttpUrl("http://[::ffff:169.254.169.254]/latest/meta-data/")
    ).toThrow(/Blocked private or loopback host/);
    expect(() => assertPublicHttpUrl("http://[::ffff:172.16.0.1]/")).toThrow(
      /Blocked private or loopback host/
    );
  });

  it("refuses to send apiKey over insecure non-loopback HTTP baseURL", async () => {
    const mockFetch = vi
      .fn<DeepSeekFetchLike>()
      .mockResolvedValue(jsonResponse({ results: [] }));

    await expect(
      searchWeb(
        {
          apiKey: "sk-ds-test",
          baseURL: "http://evil.example.com",
          fetch: mockFetch,
        },
        { query: "hello" }
      )
    ).rejects.toThrow(/insecure baseURL/);
    expect(mockFetch).not.toHaveBeenCalled();

    await searchWeb(
      {
        apiKey: "sk-ds-test",
        baseURL: "http://127.0.0.1:8787",
        fetch: mockFetch,
      },
      { query: "hello" }
    );
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it("truncates oversized CJK Markdown without splitting UTF-8 characters", () => {
    const formatted = formatWebFetchResult({
      url: "https://example.com/zh",
      title: "中文测试",
      content: "深度求索搜索测试。".repeat(3000),
      publishedAt: null,
    });
    expect(formatted).toContain("[Truncated at 48 KB.]");
    expect(formatted).not.toContain("\uFFFD");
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

  it("propagates transport.send AbortSignal and notifications/cancelled to abort in-flight fetch", async () => {
    const observedSignals: AbortSignal[] = [];
    const hangingFetch: DeepSeekFetchLike = (_url, init) => {
      if (init?.signal) {
        observedSignals.push(init.signal);
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    };

    const transport = createDeepSeekToolsTransport({
      context: {
        sessionId: "sess-abort",
        ancestorSessionIds: [],
        botId: "default",
        workspaceDir: "/tmp/ds",
        config: { baseURL: "https://api.deepseek.com" },
        secrets: { apiKey: "sk-ds-secret" },
      },
      fetch: hangingFetch,
    });
    const replies: Record<string, unknown>[] = [];
    Object.assign(transport, {
      onmessage: (msg: unknown) => {
        replies.push(msg as Record<string, unknown>);
      },
    });

    await transport.start();
    const typedTransport = transport as unknown as {
      send(msg: unknown, opts?: { signal?: AbortSignal }): Promise<void>;
    };

    const callController = new AbortController();
    await typedTransport.send(
      {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "deepseek_web_search", arguments: { query: "slow-1" } },
      },
      { signal: callController.signal }
    );
    callController.abort();

    await typedTransport.send({
      jsonrpc: "2.0",
      id: 22,
      method: "tools/call",
      params: { name: "deepseek_web_search", arguments: { query: "slow-2" } },
    });
    await typedTransport.send({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 22 },
    });

    await vi.waitFor(() => {
      expect(replies).toHaveLength(2);
    });
    expect({
      abortedSignals: observedSignals.map((sig) => sig.aborted),
      replyIds: replies.map((reply) => reply.id),
      allErrors: replies.every(
        (reply) => (reply.result as { isError?: boolean } | undefined)?.isError
      ),
    }).toStrictEqual({
      abortedSignals: [true, true],
      replyIds: [21, 22],
      allErrors: true,
    });
    await transport.close();
  });
});
