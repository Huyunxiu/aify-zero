import {
  isLoopbackOrPrivateHost,
  isSafeSecretTransportUrl,
} from "@workspace/shared/plugin";

export const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";
export const DEFAULT_DEEPSEEK_TIMEOUT_MS = 30_000;

export type DeepSeekFetchLike = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

export interface DeepSeekClientConfig {
  readonly apiKey: string;
  readonly baseURL?: string;
  readonly localization?: string;
  readonly timeoutMs?: number;
  readonly fetch?: DeepSeekFetchLike;
}

export interface DeepSeekWebSearchParams {
  readonly query: string;
  readonly count?: number;
  readonly needContent?: boolean;
  readonly oriQuestion?: string;
  readonly localization?: string;
  readonly signal?: AbortSignal;
}

export interface DeepSeekImageSearchParams {
  readonly mode: "text_to_image" | "image_to_image";
  readonly query?: string;
  readonly imageUrl?: string;
  readonly count?: number;
  readonly localization?: string;
  readonly signal?: AbortSignal;
}

export interface DeepSeekWebFetchParams {
  readonly url: string;
  readonly signal?: AbortSignal;
}

/** Normalized web search hit. */
export interface DeepSeekWebSearchHit {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly siteName: string | null;
  readonly siteIcon: string | null;
  readonly publishedAt: string | null;
  readonly authorityScore: number | null;
  readonly content: string | null;
}

/** Normalized image search hit. */
export interface DeepSeekImageSearchHit {
  readonly title: string;
  readonly url: string;
  readonly imageUrl: string | null;
  readonly snippet: string;
  readonly siteName: string | null;
  readonly siteIcon: string | null;
  readonly publishedAt: string | null;
}

/** Normalized web fetch result. */
export interface DeepSeekWebFetchResult {
  readonly url: string;
  readonly title: string | null;
  readonly content: string;
  readonly publishedAt: string | null;
}

export class DeepSeekToolsError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "DeepSeekToolsError";
    if (status !== undefined) {
      this.status = status;
    }
  }
}

/** Validate a public HTTP(S) URL and reject loopback/private hosts to prevent SSRF. */
export function assertPublicHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new DeepSeekToolsError(`Invalid URL: "${rawUrl}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new DeepSeekToolsError(
      `Unsupported URL protocol "${parsed.protocol}": only http and https are allowed.`
    );
  }
  if (isLoopbackOrPrivateHost(parsed.hostname)) {
    throw new DeepSeekToolsError(
      `Blocked private or loopback host "${parsed.hostname}". Use kernel web-fetch for local targets.`
    );
  }
  return parsed;
}

function normalizeBaseURL(rawBaseURL: string | undefined): string {
  const trimmed = (rawBaseURL ?? DEFAULT_DEEPSEEK_BASE_URL)
    .trim()
    .replace(/\/+$/u, "");
  return trimmed.length > 0 ? trimmed : DEFAULT_DEEPSEEK_BASE_URL;
}

function firstString(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function firstNumber(
  record: Readonly<Record<string, unknown>>,
  keys: readonly string[]
): number | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

function extractResultRecords(
  payload: unknown
): readonly Record<string, unknown>[] {
  if (payload === null || typeof payload !== "object") {
    return [];
  }
  const obj = payload as Record<string, unknown>;
  const candidates = [
    obj.results,
    obj.data,
    obj.items,
    (obj.data as Record<string, unknown> | undefined)?.results,
  ];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter(
        (entry): entry is Record<string, unknown> =>
          entry !== null && typeof entry === "object"
      );
    }
  }
  return [];
}

function deriveSiteName(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./u, "") || null;
  } catch {
    return null;
  }
}

async function readApiErrorMessage(response: Response): Promise<string> {
  const fallback = response.statusText || `HTTP ${response.status}`;
  const raw = await response.text().catch(() => "");
  if (raw.trim().length === 0) {
    return fallback;
  }
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: unknown };
      message?: unknown;
    };
    if (typeof parsed.error?.message === "string" && parsed.error.message) {
      return parsed.error.message;
    }
    if (typeof parsed.message === "string" && parsed.message) {
      return parsed.message;
    }
  } catch {
    // Non-JSON error body falls through to raw slice.
  }
  return raw.slice(0, 300);
}

async function postJson(
  config: DeepSeekClientConfig,
  endpointPath: string,
  body: Readonly<Record<string, unknown>>,
  signal?: AbortSignal
): Promise<unknown> {
  const apiKey = config.apiKey.trim();
  if (apiKey.length === 0) {
    throw new DeepSeekToolsError(
      "DeepSeek API key is missing. Configure apiKey in Capabilities -> DeepSeek Tools."
    );
  }

  const baseURL = normalizeBaseURL(config.baseURL);
  if (!isSafeSecretTransportUrl(baseURL)) {
    throw new DeepSeekToolsError(
      `Refusing to send DeepSeek API key over insecure baseURL "${baseURL}". Use https:// or a loopback localhost URL.`
    );
  }
  const url = `${baseURL}${endpointPath}`;
  const timeoutMs = config.timeoutMs ?? DEFAULT_DEEPSEEK_TIMEOUT_MS;
  const fetchFn = config.fetch ?? globalThis.fetch;

  const controller = new AbortController();
  const onParentAbort = () => {
    controller.abort(signal?.reason);
  };
  if (signal !== undefined) {
    if (signal.aborted) {
      controller.abort(signal.reason);
    } else {
      signal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    controller.abort(
      new DeepSeekToolsError(`Request timed out after ${timeoutMs}ms.`)
    );
  }, timeoutMs);

  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = await readApiErrorMessage(response);
      throw new DeepSeekToolsError(
        `DeepSeek API error (${response.status}): ${detail}`,
        response.status
      );
    }
    return await response.json();
  } catch (error) {
    if (error instanceof DeepSeekToolsError) {
      throw error;
    }
    if (controller.signal.aborted) {
      const { reason } = controller.signal;
      if (reason instanceof DeepSeekToolsError) {
        throw reason;
      }
      throw new DeepSeekToolsError("DeepSeek API request was aborted.");
    }
    throw new DeepSeekToolsError(
      `DeepSeek API request failed: ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    clearTimeout(timer);
    if (signal !== undefined) {
      signal.removeEventListener("abort", onParentAbort);
    }
  }
}

/** Run DeepSeek `/v1/tools/search` for web text search. */
export async function searchWeb(
  config: DeepSeekClientConfig,
  params: DeepSeekWebSearchParams
): Promise<DeepSeekWebSearchHit[]> {
  const query = params.query.trim();
  if (query.length === 0) {
    throw new DeepSeekToolsError("query must not be empty.");
  }
  const count = Math.min(Math.max(Math.floor(params.count ?? 10), 1), 20);
  const localization =
    params.localization?.trim() || config.localization?.trim() || "";

  const payload = await postJson(
    config,
    "/v1/tools/search",
    {
      type: "text",
      query,
      count,
      need_content: params.needContent === true,
      ...(params.oriQuestion?.trim()
        ? { ori_question: params.oriQuestion.trim() }
        : {}),
      ...(localization.length > 0 ? { localization } : {}),
    },
    params.signal
  );

  const hits: DeepSeekWebSearchHit[] = [];
  for (const record of extractResultRecords(payload)) {
    const url = firstString(record, ["url", "link"]) ?? "";
    if (url.length === 0) {
      continue;
    }
    const title = firstString(record, ["title", "name"]) ?? url;
    const snippet =
      firstString(record, ["snippet", "summary", "long_snippet", "abstract"]) ??
      "";
    const siteName =
      firstString(record, ["site_name", "siteName", "source"]) ??
      deriveSiteName(url);
    const siteIcon = firstString(record, ["site_icon", "siteIcon", "favicon"]);
    const publishedAt = firstString(record, [
      "published_at",
      "publishedAt",
      "page_age",
      "date",
    ]);
    const authorityScore = firstNumber(record, [
      "authority_score",
      "authorityScore",
      "score",
    ]);
    const content = firstString(record, ["content", "markdown", "body"]);

    hits.push({
      title,
      url,
      snippet,
      siteName,
      siteIcon,
      publishedAt,
      authorityScore,
      content,
    });
  }
  return hits;
}

/** Run DeepSeek `/v1/tools/search` for text-to-image or image-to-image search. */
export async function searchImages(
  config: DeepSeekClientConfig,
  params: DeepSeekImageSearchParams
): Promise<DeepSeekImageSearchHit[]> {
  const query = params.query?.trim() ?? "";
  const imageUrl = params.imageUrl?.trim() ?? "";

  if (params.mode === "text_to_image" && query.length === 0) {
    throw new DeepSeekToolsError("query is required for text_to_image search.");
  }
  if (params.mode === "image_to_image") {
    if (imageUrl.length === 0) {
      throw new DeepSeekToolsError(
        "image_url is required for image_to_image search."
      );
    }
    assertPublicHttpUrl(imageUrl);
  }

  const count = Math.min(Math.max(Math.floor(params.count ?? 5), 1), 10);
  const localization =
    params.localization?.trim() || config.localization?.trim() || "";

  const payload = await postJson(
    config,
    "/v1/tools/search",
    {
      type: params.mode,
      ...(query.length > 0 ? { query } : {}),
      ...(imageUrl.length > 0 ? { image_url: imageUrl } : {}),
      count,
      ...(localization.length > 0 ? { localization } : {}),
    },
    params.signal
  );

  const hits: DeepSeekImageSearchHit[] = [];
  for (const record of extractResultRecords(payload)) {
    const url = firstString(record, ["url", "page_url", "link"]) ?? "";
    const resolvedImageUrl = firstString(record, [
      "image_url",
      "imageUrl",
      "thumbnail_url",
    ]);
    if (url.length === 0 && resolvedImageUrl === null) {
      continue;
    }
    const targetUrl = url.length > 0 ? url : resolvedImageUrl!;
    hits.push({
      title: firstString(record, ["title", "name"]) ?? targetUrl,
      url: targetUrl,
      imageUrl: resolvedImageUrl,
      snippet: firstString(record, ["snippet", "summary", "description"]) ?? "",
      siteName:
        firstString(record, ["site_name", "siteName"]) ??
        deriveSiteName(targetUrl),
      siteIcon: firstString(record, ["site_icon", "siteIcon"]),
      publishedAt: firstString(record, [
        "published_at",
        "publishedAt",
        "page_age",
      ]),
    });
  }
  return hits;
}

/** Run DeepSeek `/v1/tools/fetch` to extract clean Markdown from a public URL. */
export async function fetchWebPage(
  config: DeepSeekClientConfig,
  params: DeepSeekWebFetchParams
): Promise<DeepSeekWebFetchResult> {
  const parsed = assertPublicHttpUrl(params.url);
  const payload = await postJson(
    config,
    "/v1/tools/fetch",
    { url: parsed.toString() },
    params.signal
  );

  if (payload === null || typeof payload !== "object") {
    throw new DeepSeekToolsError("DeepSeek Fetch API returned an empty body.");
  }
  const root = payload as Record<string, unknown>;
  const nested =
    root.data !== null && typeof root.data === "object"
      ? (root.data as Record<string, unknown>)
      : root;

  const content =
    firstString(nested, ["content", "markdown", "text", "body"]) ?? "";
  if (content.length === 0) {
    throw new DeepSeekToolsError(
      `DeepSeek Fetch API returned no readable content for ${parsed.toString()}.`
    );
  }
  return {
    url: firstString(nested, ["url"]) ?? parsed.toString(),
    title: firstString(nested, ["title"]),
    content,
    publishedAt: firstString(nested, ["published_at", "publishedAt", "date"]),
  };
}
