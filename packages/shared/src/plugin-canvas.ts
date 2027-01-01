import { z } from "zod";

import type {
  ConfigFieldValue,
  PluginViewCsp,
  PluginViewTrust,
} from "./plugin-manifest";

/** SEP-1865 MCP Apps protocol version supported by the host bridge. */
export const MCP_APPS_PROTOCOL_VERSION = "2026-01-26";

/** Canonical MIME type for MCP App HTML resources (SEP-1865). */
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

/** Default active inline iframe cap per session for Inline Views. */
export const INLINE_VIEW_MAX_ACTIVE_FRAMES = 4;

/** Minimum inline view height in pixels. */
export const INLINE_VIEW_MIN_HEIGHT_PX = 180;

/** Maximum inline view height in pixels. */
export const INLINE_VIEW_MAX_HEIGHT_PX = 520;

/** Maximum framed in-transcript tool card height in pixels. */
export const FRAMED_VIEW_MAX_HEIGHT_PX = 420;

/** Maximum size in bytes for one `ui/message` Composer prefill payload (16 KB). */
export const PLUGIN_VIEW_MESSAGE_MAX_BYTES = 16 * 1024;

/** Maximum size in bytes for one `ui/update-model-context` entry (8 KB). */
export const PLUGIN_VIEW_MODEL_CONTEXT_MAX_BYTES = 8 * 1024;

/** Maximum combined bytes of all `ui/update-model-context` entries in one session (24 KB). */
export const PLUGIN_VIEW_MODEL_CONTEXT_SESSION_MAX_BYTES = 24 * 1024;

/** Minimum interval between accepted `ui/update-model-context` updates per view (ms). */
export const PLUGIN_VIEW_MODEL_CONTEXT_THROTTLE_MS = 500;

/** Maximum UTF-8 input bytes accepted by host-mediated `ui/ai-complete` (16 KB). */
export const PLUGIN_VIEW_AI_MAX_INPUT_BYTES = 16 * 1024;

/** Maximum output tokens permitted per `ui/ai-complete` call. */
export const PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS = 2048;

/** Maximum `ui/ai-complete` calls allowed per minute per scope. */
export const PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE = 10;

/** Maximum cumulative `ui/ai-complete` calls allowed per `(sessionId, canonicalId, scopeKey)`. */
export const PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE = 50;

/** Maximum size in bytes for one lazily loaded tool-result sidecar snapshot (1 MB). */
export const PLUGIN_VIEW_SNAPSHOT_MAX_BYTES = 1024 * 1024;

/** Allowed display modes for a Plugin View. */
export const pluginViewDisplayModeSchema = z.enum([
  "inline",
  "panel",
  "fullscreen",
]);
export type PluginViewDisplayMode = z.infer<typeof pluginViewDisplayModeSchema>;

/** Parsed content of a plain `aify-view` fenced Markdown block. */
export interface InlineViewFenceSpec {
  readonly id: string;
  readonly height?: number;
}

const INLINE_VIEW_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

/**
 * Clamp an inline view height request into `[INLINE_VIEW_MIN_HEIGHT_PX, INLINE_VIEW_MAX_HEIGHT_PX]`.
 */
export function clampInlineViewHeight(height: number): number {
  if (!Number.isFinite(height)) {
    return INLINE_VIEW_MIN_HEIGHT_PX;
  }
  return Math.min(
    INLINE_VIEW_MAX_HEIGHT_PX,
    Math.max(INLINE_VIEW_MIN_HEIGHT_PX, Math.round(height))
  );
}

/**
 * Parse the body of a plain `aify-view` fenced code block.
 *
 * Accepts either:
 * - one non-empty line containing the view handle ID (`v1`), or
 * - simple `key: value` lines supporting `id` (required) and `height` (optional integer px).
 */
export function parseInlineViewFence(code: string): InlineViewFenceSpec | null {
  const lines = code
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return null;
  }

  if (lines.length === 1 && !lines[0]!.includes(":")) {
    const id = lines[0]!;
    return INLINE_VIEW_ID_PATTERN.test(id) ? { id } : null;
  }

  let id: string | undefined;
  let height: number | undefined;

  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) {
      return null;
    }
    const key = line.slice(0, colon).trim().toLowerCase();
    const rawValue = line.slice(colon + 1).trim();
    if (rawValue.length === 0) {
      return null;
    }

    if (key === "id") {
      if (!INLINE_VIEW_ID_PATTERN.test(rawValue)) {
        return null;
      }
      id = rawValue;
    } else if (key === "height") {
      const parsed = Number(rawValue);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return null;
      }
      height = clampInlineViewHeight(parsed);
    }
  }

  if (id === undefined) {
    return null;
  }

  return height === undefined ? { id } : { id, height };
}

/**
 * Extract all valid inline view handles referenced inside fenced `aify-view`
 * Markdown blocks so turns can deduplicate inline views synchronously without
 * layout flashes or effect loops.
 */
export function extractInlineViewHandles(
  markdown: string
): ReadonlySet<string> {
  const handles = new Set<string>();
  const fencePattern =
    /(?:^|\r?\n)```aify-view[ \t]*\r?\n([\s\S]*?)\r?\n```(?=\r?\n|$)/gu;
  for (const match of markdown.matchAll(fencePattern)) {
    const parsed = parseInlineViewFence(match[1] ?? "");
    if (parsed !== null) {
      handles.add(parsed.id);
    }
  }
  return handles;
}

/** Host theme and layout context pushed to Plugin Views via SEP-1865. */
export const pluginViewHostContextSchema = z.object({
  theme: z.enum(["light", "dark"]),
  themeId: z.string().min(1),
  displayMode: pluginViewDisplayModeSchema,
  availableDisplayModes: z.array(pluginViewDisplayModeSchema),
  containerDimensions: z
    .object({
      maxWidth: z.number().positive().optional(),
      maxHeight: z.number().positive().optional(),
    })
    .optional(),
  styles: z
    .object({
      variables: z.record(z.string(), z.string()),
    })
    .optional(),
});
export type PluginViewHostContext = z.infer<typeof pluginViewHostContextSchema>;

/** Lightweight transcript pointer to a Plugin View tool call and its sidecar snapshot. */
export interface PluginViewUiRef {
  readonly bindingId?: string;
  readonly snapshotId: string;
  readonly viewHandle: string;
  readonly installId?: string;
  readonly canonicalId: string;
  readonly viewId: string;
  readonly title: string;
  readonly entry: string;
  readonly resourceUri?: string;
  readonly trust: PluginViewTrust;
  readonly serverKey: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly allowedTools?: readonly string[];
  readonly csp?: PluginViewCsp;
  readonly permissions?: readonly string[];
  readonly prefersBorder?: boolean;
}

/** Generic read-only session context passed to Built-in Plugins and Plugin Views. */
export interface GenericPluginSessionContext {
  readonly sessionId: string;
  readonly ancestorSessionIds: readonly string[];
  readonly botId: string;
  readonly projectId?: string;
  readonly workspaceDir: string;
  /** Resolved plain configuration values for the active Capability Scope. */
  readonly config?: Readonly<Record<string, ConfigFieldValue>>;
  /** Resolved Managed Secret plaintext values for the active Capability Scope. */
  readonly secrets?: Readonly<Record<string, string>>;
}

/** Target file bound to a `ui.fileViewers` Sandbox Proxy render ticket. */
export const fileViewerTargetSchema = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("deliverable"),
    sessionId: z.string().min(1),
    revisionId: z.string().min(1),
    entryPath: z.string().min(1),
  }),
  z.object({
    source: z.literal("workspace"),
    sessionId: z.string().min(1),
    path: z.string().min(1),
  }),
]);
export type FileViewerTarget = z.infer<typeof fileViewerTargetSchema>;

/** Resolved descriptor for one Plugin View slot (`toolView`, `panelTab`, `page`, or `fileViewer`). */
export interface PluginViewDescriptor {
  readonly slot: "toolView" | "panelTab" | "page" | "fileViewer";
  readonly installId?: string;
  readonly canonicalId: string;
  readonly pluginName: string;
  readonly pluginDisplayName: string;
  readonly origin: "builtin" | "plugin" | "registry";
  readonly viewId: string;
  readonly title: string;
  readonly icon?: string;
  readonly entry: string;
  readonly trust: PluginViewTrust;
  readonly serverKey?: string;
  readonly tools?: readonly string[];
  readonly extensions?: readonly string[];
  readonly mediaTypes?: readonly string[];
  readonly allowedTools?: readonly string[];
  readonly csp?: PluginViewCsp;
  readonly permissions?: readonly string[];
  readonly prefersBorder?: boolean;
  readonly scope: "operator" | "bot" | "project";
}

/** One bounded `ui/update-model-context` entry attached to the prompt tail. */
export const pluginViewModelContextEntrySchema = z.object({
  viewKey: z.string().min(1).max(256),
  canonicalId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(120),
  content: z.string().max(PLUGIN_VIEW_MODEL_CONTEXT_MAX_BYTES),
  bytes: z.number().int().nonnegative(),
  updatedAt: z.number().int(),
});
export type PluginViewModelContextEntry = z.infer<
  typeof pluginViewModelContextEntrySchema
>;

/** JSON-RPC 2.0 id primitive. */
export const jsonRpcIdSchema = z.union([z.string(), z.number()]);
export type JsonRpcId = z.infer<typeof jsonRpcIdSchema>;

/** Base JSON-RPC 2.0 request envelope over `postMessage`. */
export const jsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: jsonRpcIdSchema,
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type JsonRpcRequest = z.infer<typeof jsonRpcRequestSchema>;

/** Base JSON-RPC 2.0 notification envelope over `postMessage`. */
export const jsonRpcNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type JsonRpcNotification = z.infer<typeof jsonRpcNotificationSchema>;

/** Base JSON-RPC 2.0 response envelope over `postMessage`. */
export const jsonRpcResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: jsonRpcIdSchema.nullable(),
  result: z.unknown().optional(),
  error: z
    .object({
      code: z.number().int(),
      message: z.string(),
      data: z.unknown().optional(),
    })
    .optional(),
});
export type JsonRpcResponse = z.infer<typeof jsonRpcResponseSchema>;

/** Standard JSON-RPC 2.0 error codes used by the SEP-1865 host bridge. */
export const JSON_RPC_ERROR_CODES = {
  PARSE_ERROR: -32_700,
  INVALID_REQUEST: -32_600,
  METHOD_NOT_FOUND: -32_601,
  INVALID_PARAMS: -32_602,
  INTERNAL_ERROR: -32_603,
  PERMISSION_DENIED: -32_001,
  QUOTA_EXCEEDED: -32_002,
  UNAVAILABLE: -32_003,
} as const;

/** Params for `ui/initialize` handshake request from a Plugin View. */
export const uiInitializeParamsSchema = z.object({
  protocolVersion: z.string().min(1).optional(),
  appInfo: z
    .object({
      name: z.string().min(1),
      version: z.string().min(1).optional(),
    })
    .optional(),
  appCapabilities: z.record(z.string(), z.unknown()).optional(),
});
export type UiInitializeParams = z.infer<typeof uiInitializeParamsSchema>;

/** Params for `ui/notifications/size-changed`. */
export const uiSizeChangedParamsSchema = z.object({
  width: z.number().nonnegative().optional(),
  height: z.number().nonnegative(),
});
export type UiSizeChangedParams = z.infer<typeof uiSizeChangedParamsSchema>;

/** Params for `ui/request-display-mode`. */
export const uiRequestDisplayModeParamsSchema = z.object({
  mode: pluginViewDisplayModeSchema,
});
export type UiRequestDisplayModeParams = z.infer<
  typeof uiRequestDisplayModeParamsSchema
>;

/** Params for `tools/call` invoked from a Plugin View. */
export const uiToolsCallParamsSchema = z.object({
  name: z.string().min(1),
  server: z.string().min(1).optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});
export type UiToolsCallParams = z.infer<typeof uiToolsCallParamsSchema>;

/** Params for `ui/message` non-destructive Composer prefill request. */
export const uiMessageParamsSchema = z.object({
  role: z.literal("user").optional(),
  content: z.union([
    z.string(),
    z.array(
      z.object({
        type: z.literal("text"),
        text: z.string(),
      })
    ),
  ]),
});
export type UiMessageParams = z.infer<typeof uiMessageParamsSchema>;

/** Flatten a `ui/message` content payload into plain text. */
export function extractUiMessageText(params: UiMessageParams): string {
  if (typeof params.content === "string") {
    return params.content;
  }
  return params.content.map((item) => item.text).join("\n");
}

/** Params for `ui/update-model-context` prompt-tail state update. */
export const uiUpdateModelContextParamsSchema = z.object({
  content: z.union([
    z.string(),
    z.array(
      z.object({
        type: z.literal("text"),
        text: z.string(),
      })
    ),
  ]),
});
export type UiUpdateModelContextParams = z.infer<
  typeof uiUpdateModelContextParamsSchema
>;

/** Flatten a `ui/update-model-context` payload into plain text. */
export function extractUiModelContextText(
  params: UiUpdateModelContextParams
): string {
  if (typeof params.content === "string") {
    return params.content;
  }
  return params.content.map((item) => item.text).join("\n");
}

/** Params for `ui/open-link`. */
export const uiOpenLinkParamsSchema = z.object({
  url: z.string().min(1),
});
export type UiOpenLinkParams = z.infer<typeof uiOpenLinkParamsSchema>;

/** One message item inside host-mediated `ui/ai-complete`. */
export const uiAiCompleteMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1),
});
export type UiAiCompleteMessage = z.infer<typeof uiAiCompleteMessageSchema>;

/** Params for host-mediated `ui/ai-complete` text-only model completion. */
export const uiAiCompleteParamsSchema = z
  .object({
    artifactKey: z.string().min(1).max(120).optional(),
    prompt: z.string().min(1).optional(),
    messages: z.array(uiAiCompleteMessageSchema).min(1).max(32).optional(),
    system: z.string().optional(),
    maxTokens: z
      .number()
      .int()
      .min(1)
      .max(PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS)
      .optional(),
    temperature: z.number().min(0).max(2).optional(),
  })
  .refine(
    (data) =>
      (data.prompt !== undefined && data.prompt.trim().length > 0) ||
      (data.messages !== undefined && data.messages.length > 0),
    "Either prompt or messages is required for ui/ai-complete."
  );
export type UiAiCompleteParams = z.infer<typeof uiAiCompleteParamsSchema>;

/** Build the canonical consent and quota scope identifier for `ui/ai-complete`. */
export function buildPluginAiScopeId(
  sessionId: string,
  canonicalId: string,
  scopeKey: string
): string {
  return `${sessionId}\0${canonicalId}\0${scopeKey}`;
}

/** Measure total UTF-8 input bytes across system, prompt, and messages. */
export function calculateAiCompleteInputBytes(
  params: UiAiCompleteParams
): number {
  let total = 0;
  if (params.system) {
    total += utf8ByteLength(params.system);
  }
  if (params.prompt) {
    total += utf8ByteLength(params.prompt);
  }
  if (params.messages) {
    for (const msg of params.messages) {
      total += utf8ByteLength(msg.content);
    }
  }
  return total;
}

/** Validate that an external link target uses `http://` or `https://`. */
export function isAllowedExternalLinkUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Build a JSON-RPC 2.0 success response object. */
export function createJsonRpcResult(
  id: JsonRpcId,
  result: unknown
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    result,
  };
}

/** Build a JSON-RPC 2.0 error response object. */
export function createJsonRpcError(
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: data === undefined ? { code, message } : { code, message, data },
  };
}

/** Build a JSON-RPC 2.0 notification object. */
export function createJsonRpcNotification(
  method: string,
  params?: Record<string, unknown>
): JsonRpcNotification {
  return params === undefined
    ? { jsonrpc: "2.0", method }
    : { jsonrpc: "2.0", method, params };
}

/** UTF-8 byte length helper that works in both Node and browser environments. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function isPrivateOrLoopbackIpv4(a: number, b: number, c: number): boolean {
  return (
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv6HalfGroups(half: string): number[] | undefined {
  if (half.length === 0) {
    return [];
  }
  const groups = half.split(":");
  const parsed: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/u.test(group)) {
      return undefined;
    }
    parsed.push(Number.parseInt(group, 16));
  }
  return parsed;
}

function parseIpv6Groups(host: string): number[] | undefined {
  let normalizedHost = host;
  const dotted = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(
    host
  );
  if (dotted !== null) {
    const octets = [
      Number(dotted[2]),
      Number(dotted[3]),
      Number(dotted[4]),
      Number(dotted[5]),
    ];
    if (octets.some((octet) => octet > 255)) {
      return undefined;
    }
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalizedHost = `${dotted[1]}${hi}:${lo}`;
  }
  const halves = normalizedHost.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const left = parseIpv6HalfGroups(halves[0] ?? "");
  const right = parseIpv6HalfGroups(halves[1] ?? "");
  if (left === undefined || right === undefined) {
    return undefined;
  }
  if (halves.length === 1) {
    return left.length === 8 ? left : undefined;
  }
  const missing = 8 - left.length - right.length;
  if (missing < 1) {
    return undefined;
  }
  const zeros = Array.from({ length: missing }, () => 0);
  return [...left, ...zeros, ...right];
}

function isPrivateOrLoopbackIpv6(groups: readonly number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if ((g0 & 0xfe_00) === 0xfc_00) {
    return true;
  }
  if ((g0 & 0xff_c0) === 0xfe_80 || (g0 & 0xff_c0) === 0xfe_c0) {
    return true;
  }
  if ((g0 & 0xff_00) === 0xff_00) {
    return true;
  }
  if (g0 === 0x20_02) {
    return true;
  }
  if (g0 === 0x20_01 && g1 === 0x0) {
    return true;
  }
  if (g0 === 0x20_01 && g1 === 0x0d_b8) {
    return true;
  }
  if (g0 === 0x64 && g1 === 0xff_9b && g2 === 0x1) {
    return true;
  }
  if (g0 === 0x1_00 && g1 === 0 && g2 === 0 && g3 === 0) {
    return true;
  }
  const isAllZeroPrefix = (count: number): boolean => {
    for (let index = 0; index < count; index += 1) {
      if (groups[index] !== 0) {
        return false;
      }
    }
    return true;
  };
  const embeddedIpv4IsPrivate = (): boolean =>
    isPrivateOrLoopbackIpv4(g6 >> 8, g6 & 0xff, g7 >> 8);
  const isIpv4Mapped = isAllZeroPrefix(5) && g5 === 0xff_ff;
  const isIpv4Translated = isAllZeroPrefix(4) && g4 === 0xff_ff && g5 === 0;
  const isIpv4Compatible = isAllZeroPrefix(6);
  const isNat64 =
    g0 === 0x64 &&
    g1 === 0xff_9b &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0;
  if (isIpv4Mapped || isIpv4Translated || isIpv4Compatible || isNat64) {
    if (g6 === 0 && g7 <= 1) {
      return true;
    }
    return embeddedIpv4IsPrivate();
  }
  return false;
}

/**
 * Determine whether a hostname refers to a loopback, link-local, or private LAN address.
 *
 * Used by the Sandbox Proxy SSRF guard to block outbound connects from views
 * toward host services or local network targets.
 */
export function isLoopbackOrPrivateHost(hostname: string): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/gu, "")
    .replace(/\.+$/u, "");
  if (
    normalized === "" ||
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized === "local" ||
    normalized === "internal" ||
    normalized === "0.0.0.0"
  ) {
    return true;
  }

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(normalized);
  if (ipv4) {
    return isPrivateOrLoopbackIpv4(
      Number(ipv4[1]),
      Number(ipv4[2]),
      Number(ipv4[3])
    );
  }

  if (normalized.includes(":")) {
    const groups = parseIpv6Groups(normalized);
    if (groups === undefined) {
      return true;
    }
    return isPrivateOrLoopbackIpv6(groups);
  }

  return false;
}
