import type {
  DeepSeekImageSearchHit,
  DeepSeekWebFetchResult,
  DeepSeekWebSearchHit,
} from "./client";

const MAX_TEXT_BYTES = 48 * 1024;
const MAX_INLINE_CONTENT_CHARS = 4000;

function capUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf-8");
  if (buf.byteLength <= maxBytes) {
    return text;
  }
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1;
  }
  const sliced = buf.subarray(0, end).toString("utf-8");
  return `${sliced}\n\n[Truncated at ${Math.round(maxBytes / 1024)} KB.]`;
}

/** Format web search results into concise Markdown for the model. */
export function formatWebSearchResults(
  query: string,
  hits: readonly DeepSeekWebSearchHit[]
): string {
  if (hits.length === 0) {
    return `No results found for "${query}".`;
  }
  const blocks = hits.map((hit, index) => {
    const meta = [hit.siteName, hit.publishedAt].filter(Boolean).join(" · ");
    const lines = [
      `${index + 1}. [${hit.title}](${hit.url})${meta ? ` (${meta})` : ""}`,
    ];
    if (hit.snippet.length > 0) {
      lines.push(`   ${hit.snippet}`);
    }
    if (hit.content !== null && hit.content.length > 0) {
      const body =
        hit.content.length > MAX_INLINE_CONTENT_CHARS
          ? `${hit.content.slice(0, MAX_INLINE_CONTENT_CHARS)}...`
          : hit.content;
      lines.push(`   Content: ${body}`);
    }
    return lines.join("\n");
  });
  return capUtf8(blocks.join("\n\n"), MAX_TEXT_BYTES);
}

/** Format image search results into concise Markdown for the model. */
export function formatImageSearchResults(
  hits: readonly DeepSeekImageSearchHit[]
): string {
  if (hits.length === 0) {
    return "No image results found.";
  }
  const blocks = hits.map((hit, index) => {
    const lines = [`${index + 1}. [${hit.title}](${hit.url})`];
    if (hit.imageUrl !== null) {
      lines.push(`   Image URL: ${hit.imageUrl}`);
    }
    if (hit.snippet.length > 0) {
      lines.push(`   ${hit.snippet}`);
    }
    return lines.join("\n");
  });
  return capUtf8(blocks.join("\n\n"), MAX_TEXT_BYTES);
}

/** Format fetched web page Markdown with title header and byte ceiling. */
export function formatWebFetchResult(result: DeepSeekWebFetchResult): string {
  const headerLines = [
    result.title ? `# ${result.title}` : `# ${result.url}`,
    `Source: ${result.url}`,
    ...(result.publishedAt ? [`Published: ${result.publishedAt}`] : []),
    "",
  ];
  return capUtf8(`${headerLines.join("\n")}${result.content}`, MAX_TEXT_BYTES);
}
