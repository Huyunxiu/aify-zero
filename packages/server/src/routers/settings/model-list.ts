import { randomUUID } from "node:crypto";

import { withOpencodeHeaders } from "@workspace/agent/providers";
import type { ModelProtocol } from "@workspace/shared/model";

import { readProviderKey } from "./provider-key";
import type { ModalityName } from "./settings.schema";

/** 供应商列表接口返回的一条模型。能力字段拿不到就留空，由用户填。 */
export interface ListedModel {
  id: string;
  name: string;
  context?: number;
  input?: ModalityName[];
  output?: ModalityName[];
  reasoning?: boolean;
}

export interface FetchModelListInput {
  /** The protocol of the provider. Each protocol has its own list endpoint and auth. */
  protocol: ModelProtocol;
  baseURL: string;
  /** The key itself; empty when a variable is named instead. */
  apiKey?: string;
  /** Read the key from an environment variable; `apiKey` is then ignored. */
  apiKeyEnv?: string;
  headers?: Record<string, string>;
}

/** 列表读不回来。`reason` 是给用户看的一句话，来自状态码或异常。 */
export class ModelListError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "ModelListError";
    this.reason = reason;
  }
}

const KNOWN_MODALITIES = new Set<ModalityName>([
  "text",
  "audio",
  "image",
  "video",
  "pdf",
]);

const ANTHROPIC_VERSION = "2023-06-01";
const MODEL_LIST_PAGE_SIZE = 1000;
const MAX_MODEL_LIST_PAGES = 10;

/**
 * 模态的写法有两种：直接的五个名字，或者 MIME 类型。
 *
 * OpenCode 用 `audio/wav`、`image/jpeg`、`application/pdf` 这种写法，
 * 按第一段收敛成界面用的名字。
 */
function toModality(value: unknown): ModalityName | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.toLowerCase();
  if (normalized === "application/pdf") {
    return "pdf";
  }
  const [family] = normalized.split("/");
  return family && KNOWN_MODALITIES.has(family as ModalityName)
    ? (family as ModalityName)
    : undefined;
}

function modalityList(input: unknown): ModalityName[] | undefined {
  if (!Array.isArray(input)) {
    return undefined;
  }
  const values = [...new Set(input.map(toModality))].filter(
    (item): item is ModalityName => item !== undefined
  );
  return values.length > 0 ? values : undefined;
}

function numberOf(...candidates: unknown[]): number | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "number" && Number.isFinite(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function firstString(...candidates: unknown[]): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return undefined;
}

function reasoningCapability(
  item: Record<string, unknown>,
  capabilities: Record<string, unknown>
): boolean | undefined {
  for (const candidate of [item.reasoning, capabilities.reasoning]) {
    if (typeof candidate === "boolean") {
      return candidate;
    }
  }
  if (
    Array.isArray(item.supported_parameters) &&
    item.supported_parameters.includes("reasoning")
  ) {
    return true;
  }
  return [item.reasoning_levels, item.supported_reasoning_levels].some(
    (levels) => Array.isArray(levels) && levels.length > 0
  )
    ? true
    : undefined;
}

function pagedModelListURL(
  baseURL: string,
  sizeParameter: string,
  cursorParameter: string,
  cursor?: string
): string {
  const query = new URLSearchParams({
    [sizeParameter]: String(MODEL_LIST_PAGE_SIZE),
  });
  if (cursor !== undefined) {
    query.set(cursorParameter, cursor);
  }
  return `${baseURL}/models?${query.toString()}`;
}

function unwrap(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload;
  }
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["data", "models", "items"]) {
      if (Array.isArray(record[key])) {
        return record[key] as unknown[];
      }
    }
  }
  return [];
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const wanted = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === wanted);
}

function recordField(payload: unknown): Record<string, unknown> | undefined {
  return payload && typeof payload === "object"
    ? (payload as Record<string, unknown>)
    : undefined;
}

function lastIdCursor(payload: unknown): string | undefined {
  const record = recordField(payload);
  return record?.has_more === true &&
    typeof record.last_id === "string" &&
    record.last_id.length > 0
    ? record.last_id
    : undefined;
}

function pageTokenCursor(payload: unknown): string | undefined {
  const record = recordField(payload);
  return typeof record?.nextPageToken === "string" &&
    record.nextPageToken.length > 0
    ? record.nextPageToken
    : undefined;
}

function genericModelName(item: Record<string, unknown>, id: string): string {
  return firstString(item.name, item.display_name, item.displayName, id) ?? id;
}

function interactionsModelName(
  item: Record<string, unknown>,
  id: string
): string {
  return firstString(item.displayName, item.display_name, id) ?? id;
}

interface ModelListProtocol {
  readonly authHeader: string;
  readonly authPrefix: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  requestURL(baseURL: string, cursor?: string): string;
  nextCursor(payload: unknown): string | undefined;
  modelId(rawId: string): string;
  modelName(item: Record<string, unknown>, id: string): string;
}

const BEARER_MODEL_LIST = {
  authHeader: "Authorization",
  authPrefix: "Bearer ",
  requestURL: (baseURL: string) => `${baseURL}/models`,
  nextCursor: () => undefined,
  modelId: (rawId: string) => rawId,
  modelName: genericModelName,
} satisfies ModelListProtocol;

const MODEL_LIST_PROTOCOLS: Record<ModelProtocol, ModelListProtocol> = {
  "chat-completions": BEARER_MODEL_LIST,
  responses: BEARER_MODEL_LIST,
  messages: {
    authHeader: "x-api-key",
    authPrefix: "",
    extraHeaders: { "anthropic-version": ANTHROPIC_VERSION },
    requestURL: (baseURL, cursor) =>
      pagedModelListURL(baseURL, "limit", "after_id", cursor),
    nextCursor: lastIdCursor,
    modelId: (rawId) => rawId,
    modelName: genericModelName,
  },
  interactions: {
    authHeader: "x-goog-api-key",
    authPrefix: "",
    requestURL: (baseURL, cursor) =>
      pagedModelListURL(baseURL, "pageSize", "pageToken", cursor),
    nextCursor: pageTokenCursor,
    modelId: (rawId) =>
      rawId.startsWith("models/") ? rawId.slice("models/".length) : rawId,
    modelName: interactionsModelName,
  },
};

/** 供应商之间的差别就在这里：同样是 `/models`，字段名各不相同。 */
function toListedModel(
  raw: unknown,
  protocol: ModelProtocol
): ListedModel | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const item = raw as Record<string, unknown>;
  // 有的服务商把模型名放在 id，有的放在 name。
  const rawId = firstString(item.id, item.model, item.name);
  if (!rawId) {
    return undefined;
  }
  const list = MODEL_LIST_PROTOCOLS[protocol];
  const id = list.modelId(rawId);
  const architecture =
    item.architecture && typeof item.architecture === "object"
      ? (item.architecture as Record<string, unknown>)
      : {};
  const capabilities =
    item.capabilities && typeof item.capabilities === "object"
      ? (item.capabilities as Record<string, unknown>)
      : {};
  const limit =
    item.limit && typeof item.limit === "object"
      ? (item.limit as Record<string, unknown>)
      : {};
  const topProvider =
    item.top_provider && typeof item.top_provider === "object"
      ? (item.top_provider as Record<string, unknown>)
      : {};

  const context = numberOf(
    item.context_length,
    item.context_window,
    item.max_input_tokens,
    item.max_context_length,
    item.inputTokenLimit,
    item.input_token_limit,
    limit.context,
    topProvider.context_length
  );
  const input = modalityList(
    item.input_modalities ??
      item.inputModalities ??
      architecture.input_modalities ??
      (item.modalities as Record<string, unknown> | undefined)?.input
  );
  const output = modalityList(
    item.output_modalities ??
      item.outputModalities ??
      architecture.output_modalities ??
      (item.modalities as Record<string, unknown> | undefined)?.output
  );
  const reasoning = reasoningCapability(item, capabilities);

  return {
    id,
    name: list.modelName(item, id),
    ...(context === undefined ? {} : { context }),
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(reasoning === undefined ? {} : { reasoning }),
  };
}

function addProtocolHeaders(
  headers: Record<string, string>,
  protocol: ModelProtocol,
  key: string
): void {
  const list = MODEL_LIST_PROTOCOLS[protocol];
  if (key && !hasHeader(headers, list.authHeader)) {
    headers[list.authHeader] = `${list.authPrefix}${key}`;
  }
  for (const [name, value] of Object.entries(list.extraHeaders ?? {})) {
    if (!hasHeader(headers, name)) {
      headers[name] = value;
    }
  }
}

async function requestPage(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { headers, signal });
  } catch (error) {
    throw new ModelListError(
      error instanceof Error ? error.message : "the request failed"
    );
  }

  if (!response.ok) {
    throw new ModelListError(`the provider answered ${response.status}`);
  }

  try {
    return await response.json();
  } catch {
    throw new ModelListError("the answer is not JSON");
  }
}

/**
 * 读供应商的模型列表。
 *
 * 兼作连接测试：地址、密钥或请求头有问题都会在这里以一句话报出来，而不是
 * 等到第一次对话才失败。
 */
export async function fetchModelList(
  input: FetchModelListInput
): Promise<ListedModel[]> {
  const baseURL = input.baseURL.trim().replace(/\/+$/, "");
  if (!baseURL) {
    throw new ModelListError("the base URL is empty");
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...withOpencodeHeaders({
      baseURL,
      sessionId: randomUUID(),
      headers: input.headers,
    }),
  };
  // The form can name an environment variable; the value is put there by whoever runs
  // this process. Stop before the request when it is unreadable: an empty key only earns
  // a 401, and that answer tells nobody which variable to set.
  const read = readProviderKey({
    apiKey: input.apiKey ?? "",
    apiKeyEnv: input.apiKeyEnv,
  });
  if (!read.ok) {
    throw new ModelListError(`the environment variable ${read.env} is empty`);
  }
  addProtocolHeaders(headers, input.protocol, read.key);

  const list = MODEL_LIST_PROTOCOLS[input.protocol];
  const signal = AbortSignal.timeout(15_000);
  const payloads: unknown[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_MODEL_LIST_PAGES; page += 1) {
    const payload = await requestPage(
      list.requestURL(baseURL, cursor),
      headers,
      signal
    );
    payloads.push(payload);

    const next = list.nextCursor(payload);
    if (next === undefined || seenCursors.has(next)) {
      break;
    }
    seenCursors.add(next);
    cursor = next;
  }

  const models = payloads
    .flatMap(unwrap)
    .map((raw) => toListedModel(raw, input.protocol))
    .filter((model): model is ListedModel => model !== undefined)
    .toSorted((left, right) => left.id.localeCompare(right.id));

  if (models.length === 0) {
    throw new ModelListError("the list is empty");
  }
  return models;
}
