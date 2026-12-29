import { isAppUrl, sandboxOriginFor } from "@workspace/shared/app-url";
import {
  buildPluginAiScopeId,
  clampInlineViewHeight,
  createJsonRpcError,
  createJsonRpcNotification,
  createJsonRpcResult,
  extractUiMessageText,
  extractUiModelContextText,
  FRAMED_VIEW_MAX_HEIGHT_PX,
  INLINE_VIEW_MAX_HEIGHT_PX,
  isAllowedExternalLinkUrl,
  JSON_RPC_ERROR_CODES,
  PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE,
  PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE,
  PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS,
  PLUGIN_VIEW_MODEL_CONTEXT_MAX_BYTES,
  PLUGIN_VIEW_MODEL_CONTEXT_THROTTLE_MS,
  jsonRpcRequestSchema,
  MCP_APPS_PROTOCOL_VERSION,
  PLUGIN_VIEW_MESSAGE_MAX_BYTES,
  uiAiCompleteParamsSchema,
  uiMessageParamsSchema,
  uiOpenLinkParamsSchema,
  uiRequestDisplayModeParamsSchema,
  uiSizeChangedParamsSchema,
  uiToolsCallParamsSchema,
  uiUpdateModelContextParamsSchema,
  utf8ByteLength,
} from "@workspace/shared/plugin";
import type {
  FileViewerTarget,
  PluginViewCsp,
  PluginViewDisplayMode,
  PluginViewTrust,
} from "@workspace/shared/plugin";
import { Button } from "@workspace/ui/components/button";
import { client } from "@workspace/ui/lib/transport/orpc";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { useOptionalTheme } from "../theme-provider";
import { buildPluginViewHostContext } from "./host-theme";
import { PluginAiConsentDialog } from "./plugin-ai-consent-dialog";

const grantedAiScopes = new Set<string>();

/** Clear in-memory `ui/ai-complete` consent grants between tests. */
export function clearPluginAiConsentGrants(): void {
  grantedAiScopes.clear();
}

interface PendingAiConsent {
  readonly scopeLabel: string;
  readonly modelName: string | null;
  readonly maxCallsPerMinute: number;
  readonly maxCallsPerScope: number;
  readonly maxOutputTokens: number;
  readonly resolve: (allowed: boolean) => void;
}

const ALLOWED_DOWNLOAD_MEDIA_TYPES = [
  "text/html",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/zip",
  "image/svg+xml",
] as const;

const MAX_DOWNLOAD_CONTENT_CHARS = 16 * 1024 * 1024;
const MAX_DOWNLOAD_FILENAME_LENGTH = 120;

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.codePointAt(i) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseUiDownloadParams(raw: unknown): {
  filename: string;
  mediaType: string;
  encoding: "utf-8" | "base64";
  content: string;
} | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const filename = typeof obj.filename === "string" ? obj.filename.trim() : "";
  const mediaType =
    typeof obj.mediaType === "string" ? obj.mediaType.trim() : "";
  const { encoding, content } = obj;
  if (
    !filename ||
    filename.length > MAX_DOWNLOAD_FILENAME_LENGTH ||
    filename.includes("/") ||
    filename.includes("\\") ||
    filename.includes("..") ||
    hasControlCharacter(filename)
  ) {
    return null;
  }
  const baseMedia = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    !ALLOWED_DOWNLOAD_MEDIA_TYPES.includes(
      baseMedia as (typeof ALLOWED_DOWNLOAD_MEDIA_TYPES)[number]
    )
  ) {
    return null;
  }
  if (encoding !== "utf-8" && encoding !== "base64") {
    return null;
  }
  if (
    typeof content !== "string" ||
    content.length > MAX_DOWNLOAD_CONTENT_CHARS
  ) {
    return null;
  }
  return { filename, mediaType, encoding, content };
}

function triggerHostFileDownload(file: {
  filename: string;
  mediaType: string;
  encoding: "utf-8" | "base64";
  content: string;
}): void {
  const blob =
    file.encoding === "base64"
      ? new Blob(
          [
            Uint8Array.from(
              atob(file.content),
              (char) => char.codePointAt(0) ?? 0
            ),
          ],
          { type: file.mediaType }
        )
      : new Blob([file.content], { type: file.mediaType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = file.filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export interface PluginViewFrameProps {
  readonly sessionId?: string;
  readonly canonicalId: string;
  readonly viewId: string;
  readonly viewKey: string;
  readonly snapshotId?: string;
  readonly bindingId?: string;
  readonly onMountState?: (active: boolean) => void;
  readonly onCanActivate?: () => boolean;
  readonly title: string;
  readonly entry: string;
  readonly resourceUri?: string;
  readonly trust: PluginViewTrust;
  readonly serverKey?: string;
  readonly csp?: PluginViewCsp;
  readonly permissions?: readonly string[];
  readonly displayMode: PluginViewDisplayMode;
  readonly initialHeight?: number;
  readonly rawFallbackText?: string;
  readonly isStandalonePage?: boolean;
  readonly fileTarget?: FileViewerTarget & {
    readonly name?: string;
    readonly mediaType?: string;
    readonly bytes?: number;
  };
  readonly onPrefillComposer?: (text: string) => void;
  readonly onRequestDisplayMode?: (mode: PluginViewDisplayMode) => void;
  readonly onModelContextUpdated?: () => void;
  readonly className?: string;
}

/**
 * Sandboxed iframe host implementing the SEP-1865 (`2026-01-26`) JSON-RPC 2.0
 * bridge over `postMessage` for both third-party and Built-in Plugins.
 *
 * Security invariants:
 * - Always renders with `sandbox="allow-scripts"` (never `allow-same-origin`).
 * - Verifies `event.source === iframe.contentWindow` before handling any message.
 * - Rejects `ui/message` and `ui/update-model-context` on standalone `ui.pages`.
 * - Disables third-party domain consent on `trust === "untrusted-content"`.
 * - Gates `ui/open-link` (`http(s)://` only) and `clipboardWrite` on user activation.
 */
export function PluginViewFrame({
  sessionId,
  canonicalId,
  viewId,
  viewKey,
  snapshotId,
  bindingId,
  onMountState,
  onCanActivate,
  title,
  trust,
  serverKey,
  csp,
  permissions,
  displayMode,
  initialHeight,
  rawFallbackText,
  isStandalonePage = false,
  fileTarget,
  onPrefillComposer,
  onRequestDisplayMode,
  onModelContextUpdated,
  className,
}: PluginViewFrameProps) {
  const { t } = useTranslation();
  const theme = useOptionalTheme();
  const themeId = theme?.themeId ?? "system";
  const resolvedMode = theme?.resolvedMode ?? "light";

  const onCanActivateRef = React.useRef(onCanActivate);
  React.useLayoutEffect(() => {
    onCanActivateRef.current = onCanActivate;
  });
  const onMountStateRef = React.useRef(onMountState);
  React.useLayoutEffect(() => {
    onMountStateRef.current = onMountState;
  });
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const pushedToolResultKeyRef = React.useRef<string | null>(null);
  const pushedFileOpenedKeyRef = React.useRef<string | null>(null);
  const lastModelContextUpdateAtRef = React.useRef<number>(0);
  const [renderUrl, setRenderUrl] = React.useState<string | null>(null);
  const [ticketFileUrl, setTicketFileUrl] = React.useState<string | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [retryCount, setRetryCount] = React.useState(0);
  const [approvedDomains, setApprovedDomains] = React.useState<string[]>([]);
  const [height, setHeight] = React.useState<number>(() =>
    clampInlineViewHeight(initialHeight ?? 320)
  );
  const [showRaw, setShowRaw] = React.useState(false);
  const [pendingAiConsent, setPendingAiConsent] =
    React.useState<PendingAiConsent | null>(null);
  const pendingConsentPromisesRef = React.useRef(
    new Map<string, Promise<boolean>>()
  );
  const consentQueueRef = React.useRef<PendingAiConsent[]>([]);
  const activeConsentRef = React.useRef<PendingAiConsent | null>(null);
  const [activeAiGrant, setActiveAiGrant] = React.useState<{
    readonly scopeId: string;
    readonly usedCalls: number;
    readonly maxCalls: number;
  } | null>(null);

  const settleActiveConsent = React.useCallback((allowed: boolean) => {
    const { current } = activeConsentRef;
    if (!current) {
      return;
    }
    activeConsentRef.current = null;
    current.resolve(allowed);
    const next = consentQueueRef.current.shift() ?? null;
    activeConsentRef.current = next;
    setPendingAiConsent(next);
  }, []);

  React.useEffect(
    () => () => {
      if (activeConsentRef.current) {
        activeConsentRef.current.resolve(false);
        activeConsentRef.current = null;
      }
      for (const item of consentQueueRef.current) {
        item.resolve(false);
      }
      consentQueueRef.current = [];
      pendingConsentPromisesRef.current.clear();
    },
    []
  );

  const isDesktopApp = React.useMemo(
    () => typeof window !== "undefined" && isAppUrl(window.location.href),
    []
  );

  const thirdPartyDomains = React.useMemo(() => {
    if (trust === "untrusted-content") {
      return [];
    }
    const candidates = [
      ...(csp?.connectDomains ?? []),
      ...(csp?.resourceDomains ?? []),
      ...(csp?.frameDomains ?? []),
    ];
    return [...new Set(candidates)].filter(
      (domain) => !approvedDomains.includes(domain)
    );
  }, [trust, csp, approvedDomains]);

  const maxHeight =
    displayMode === "inline"
      ? INLINE_VIEW_MAX_HEIGHT_PX
      : displayMode === "panel" || displayMode === "fullscreen"
        ? undefined
        : FRAMED_VIEW_MAX_HEIGHT_PX;

  const fileTargetSource = fileTarget?.source;
  const fileTargetSessionId = fileTarget?.sessionId;
  const fileTargetRevisionId =
    fileTarget?.source === "deliverable" ? fileTarget.revisionId : undefined;
  const fileTargetPath =
    fileTarget?.source === "deliverable"
      ? fileTarget.entryPath
      : fileTarget?.path;

  const rpcFileTarget = React.useMemo<FileViewerTarget | undefined>(() => {
    if (
      fileTargetSource === undefined ||
      fileTargetSessionId === undefined ||
      fileTargetPath === undefined
    ) {
      return;
    }
    if (fileTargetSource === "deliverable") {
      if (fileTargetRevisionId === undefined) {
        return;
      }
      return {
        source: "deliverable",
        sessionId: fileTargetSessionId,
        revisionId: fileTargetRevisionId,
        entryPath: fileTargetPath,
      };
    }
    return {
      source: "workspace",
      sessionId: fileTargetSessionId,
      path: fileTargetPath,
    };
  }, [
    fileTargetSource,
    fileTargetSessionId,
    fileTargetRevisionId,
    fileTargetPath,
  ]);

  const fileTargetKey = React.useMemo(
    () => (rpcFileTarget ? JSON.stringify(rpcFileTarget) : ""),
    [rpcFileTarget]
  );

  React.useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    setRenderUrl(null);
    setTicketFileUrl(null);

    void client.plugin.canvas
      .createRenderTicket({
        ...(sessionId === undefined ? {} : { sessionId }),
        canonicalId,
        viewId,
        ...(snapshotId === undefined ? {} : { snapshotId }),
        ...(bindingId === undefined ? {} : { bindingId }),
        ...(rpcFileTarget === undefined ? {} : { fileTarget: rpcFileTarget }),
        ...(approvedDomains.length === 0 ? {} : { approvedDomains }),
      })
      .then((res) => {
        if (!cancelled) {
          setRenderUrl(res.renderUrl);
          setTicketFileUrl(res.fileUrl ?? null);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    sessionId,
    canonicalId,
    viewId,
    snapshotId,
    bindingId,
    fileTargetKey,
    rpcFileTarget,
    approvedDomains,
    retryCount,
  ]);

  const postHostContext = React.useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) {
      return;
    }
    const context = buildPluginViewHostContext({
      themeId,
      resolvedMode,
      displayMode,
      maxHeight,
    });
    win.postMessage(
      createJsonRpcNotification("ui/notifications/host-context-changed", {
        hostContext: context,
      }),
      "*"
    );
  }, [themeId, resolvedMode, displayMode, maxHeight]);

  const postDesktopRenderUrl = React.useCallback(() => {
    if (!isDesktopApp || renderUrl === null) {
      return;
    }
    const absoluteUrl = new URL(renderUrl, window.location.origin).href;
    iframeRef.current?.contentWindow?.postMessage(
      { __aifySandboxLoad: true, url: absoluteUrl },
      "*"
    );
  }, [isDesktopApp, renderUrl]);

  const hasFrame = renderUrl !== null;
  React.useEffect(() => {
    if (!hasFrame) {
      return;
    }
    onMountStateRef.current?.(true);
    return () => onMountStateRef.current?.(false);
  }, [hasFrame]);

  const pushToolResult = React.useCallback(async () => {
    const win = iframeRef.current?.contentWindow;
    if (!win || sessionId === undefined || snapshotId === undefined) {
      return;
    }
    const key = `${sessionId}:${snapshotId}`;
    if (pushedToolResultKeyRef.current === key) {
      return;
    }
    pushedToolResultKeyRef.current = key;
    try {
      const snapshot = await client.plugin.canvas.getToolSnapshot({
        sessionId,
        snapshotId,
      });
      const currentWin = iframeRef.current?.contentWindow;
      if (!currentWin) {
        return;
      }
      currentWin.postMessage(
        createJsonRpcNotification("ui/notifications/tool-result", {
          toolName: snapshot.toolName,
          toolInput: snapshot.input,
          result: snapshot.result,
        }),
        "*"
      );
    } catch {
      pushedToolResultKeyRef.current = null;
    }
  }, [sessionId, snapshotId]);

  const postFileOpened = React.useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win || !fileTarget || ticketFileUrl === null || renderUrl === null) {
      return;
    }
    const key = `${renderUrl}:${fileTargetKey}`;
    if (pushedFileOpenedKeyRef.current === key) {
      return;
    }
    pushedFileOpenedKeyRef.current = key;
    const resolvedFileUrl = new URL(ticketFileUrl, window.location.origin).href;
    win.postMessage(
      createJsonRpcNotification("ui/notifications/file-opened", {
        fileUrl: resolvedFileUrl,
        path:
          fileTarget.source === "deliverable"
            ? fileTarget.entryPath
            : fileTarget.path,
        ...(fileTarget.name === undefined ? {} : { name: fileTarget.name }),
        ...(fileTarget.mediaType === undefined
          ? {}
          : { mediaType: fileTarget.mediaType }),
        ...(fileTarget.bytes === undefined ? {} : { bytes: fileTarget.bytes }),
      }),
      "*"
    );
  }, [fileTarget, fileTargetKey, renderUrl, ticketFileUrl]);

  React.useEffect(() => {
    pushedToolResultKeyRef.current = null;
    pushedFileOpenedKeyRef.current = null;
    if (renderUrl !== null && !isDesktopApp) {
      postHostContext();
    }
  }, [
    sessionId,
    snapshotId,
    fileTargetKey,
    renderUrl,
    isDesktopApp,
    postHostContext,
  ]);

  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow;
      if (!iframeWindow || event.source !== iframeWindow) {
        return;
      }

      const raw = event.data;
      if (!raw || typeof raw !== "object") {
        return;
      }

      const parsedRequest = jsonRpcRequestSchema.safeParse(raw);
      if (parsedRequest.success) {
        const req = parsedRequest.data;
        const reply = (payload: unknown) => {
          iframeWindow.postMessage(payload, "*");
        };

        void (async () => {
          switch (req.method) {
            case "ui/initialize": {
              const hostContext = buildPluginViewHostContext({
                themeId,
                resolvedMode,
                displayMode,
                maxHeight,
              });
              reply(
                createJsonRpcResult(req.id, {
                  protocolVersion: MCP_APPS_PROTOCOL_VERSION,
                  hostInfo: { name: "aify-zero", version: "1.0.0" },
                  hostCapabilities: {
                    toolsCall: true,
                    message: !isStandalonePage,
                    updateModelContext: !isStandalonePage,
                    openLink: true,
                  },
                  hostContext,
                })
              );
              void pushToolResult();
              postFileOpened();
              return;
            }
            case "ui/request-display-mode": {
              if (onCanActivateRef.current && !onCanActivateRef.current()) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "The Plugin View must be visible to request a display mode."
                  )
                );
                return;
              }
              const params = uiRequestDisplayModeParamsSchema.safeParse(
                req.params ?? {}
              );
              if (!params.success) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                    "Invalid display mode."
                  )
                );
                return;
              }
              onRequestDisplayMode?.(params.data.mode);
              reply(createJsonRpcResult(req.id, { mode: params.data.mode }));
              return;
            }
            case "tools/call": {
              const params = uiToolsCallParamsSchema.safeParse(
                req.params ?? {}
              );
              if (!params.success) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                    "Invalid tools/call parameters."
                  )
                );
                return;
              }
              try {
                if (onCanActivateRef.current && !onCanActivateRef.current()) {
                  reply(
                    createJsonRpcError(
                      req.id,
                      JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                      "The Plugin View must be visible to call a Tool."
                    )
                  );
                  return;
                }
                const result = await client.plugin.canvas.callViewTool({
                  ...(sessionId === undefined ? {} : { sessionId }),
                  canonicalId,
                  viewId,
                  ...(bindingId === undefined ? {} : { bindingId }),
                  ...((params.data.server ?? serverKey)
                    ? { serverKey: params.data.server ?? serverKey }
                    : {}),
                  toolName: params.data.name,
                  input: params.data.arguments ?? {},
                });
                reply(createJsonRpcResult(req.id, result));
              } catch (error) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    error instanceof Error ? error.message : String(error)
                  )
                );
              }
              return;
            }
            case "ui/message": {
              if (isStandalonePage || !onPrefillComposer) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "ui/message is only available in session-bound views."
                  )
                );
                return;
              }
              const params = uiMessageParamsSchema.safeParse(req.params ?? {});
              if (!params.success) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                    "Invalid ui/message parameters."
                  )
                );
                return;
              }
              const text = extractUiMessageText(params.data);
              if (utf8ByteLength(text) > PLUGIN_VIEW_MESSAGE_MAX_BYTES) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.QUOTA_EXCEEDED,
                    `ui/message exceeds ${PLUGIN_VIEW_MESSAGE_MAX_BYTES} bytes.`
                  )
                );
                return;
              }
              if (!navigator.userActivation?.isActive) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "ui/message requires an active user gesture."
                  )
                );
                return;
              }
              if (onCanActivateRef.current && !onCanActivateRef.current()) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "The Plugin View must be visible to prefill the Composer."
                  )
                );
                return;
              }
              onPrefillComposer(text);
              reply(createJsonRpcResult(req.id, { accepted: true }));
              return;
            }
            case "ui/download-file": {
              if (onCanActivateRef.current && !onCanActivateRef.current()) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "The Plugin View must be visible to download a file."
                  )
                );
                return;
              }
              if (!navigator.userActivation?.isActive) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "ui/download-file requires an active user gesture."
                  )
                );
                return;
              }
              const parsed = parseUiDownloadParams(req.params);
              if (!parsed) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                    "Invalid ui/download-file parameters."
                  )
                );
                return;
              }
              try {
                triggerHostFileDownload(parsed);
                reply(createJsonRpcResult(req.id, { ok: true }));
              } catch (error) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
                    error instanceof Error ? error.message : String(error)
                  )
                );
              }
              return;
            }
            case "ui/update-model-context": {
              if (isStandalonePage || !sessionId) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "ui/update-model-context is only available in session-bound views."
                  )
                );
                return;
              }
              const params = uiUpdateModelContextParamsSchema.safeParse(
                req.params ?? {}
              );
              if (!params.success) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                    "Invalid ui/update-model-context parameters."
                  )
                );
                return;
              }
              const content = extractUiModelContextText(params.data);
              if (
                utf8ByteLength(content) > PLUGIN_VIEW_MODEL_CONTEXT_MAX_BYTES
              ) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.QUOTA_EXCEEDED,
                    "Model context entry exceeds its byte quota."
                  )
                );
                return;
              }
              const hasUserActivation =
                (navigator.userActivation?.isActive ?? false) ||
                (navigator.userActivation?.hasBeenActive ?? false);
              if (!hasUserActivation) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "ui/update-model-context requires prior user interaction."
                  )
                );
                return;
              }
              const now = Date.now();
              if (
                now - lastModelContextUpdateAtRef.current <
                PLUGIN_VIEW_MODEL_CONTEXT_THROTTLE_MS
              ) {
                reply(
                  createJsonRpcResult(req.id, {
                    updated: false,
                    throttled: true,
                  })
                );
                return;
              }
              try {
                if (onCanActivateRef.current && !onCanActivateRef.current()) {
                  reply(
                    createJsonRpcError(
                      req.id,
                      JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                      "The Plugin View must be visible to update context."
                    )
                  );
                  return;
                }
                lastModelContextUpdateAtRef.current = now;
                await client.plugin.canvas.updateModelContext({
                  sessionId,
                  viewKey,
                  canonicalId,
                  title,
                  content,
                });
                onModelContextUpdated?.();
                reply(createJsonRpcResult(req.id, { updated: true }));
              } catch (error) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.QUOTA_EXCEEDED,
                    error instanceof Error ? error.message : String(error)
                  )
                );
              }
              return;
            }
            case "ui/open-link": {
              if (onCanActivateRef.current && !onCanActivateRef.current()) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "The Plugin View must be visible to open a link."
                  )
                );
                return;
              }
              if (!navigator.userActivation?.isActive) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "ui/open-link requires an active user gesture."
                  )
                );
                return;
              }
              const params = uiOpenLinkParamsSchema.safeParse(req.params ?? {});
              if (
                !params.success ||
                !isAllowedExternalLinkUrl(params.data.url)
              ) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "Only http:// and https:// URLs are allowed."
                  )
                );
                return;
              }
              window.open(params.data.url, "_blank", "noopener,noreferrer");
              reply(createJsonRpcResult(req.id, { opened: true }));
              return;
            }
            case "ui/clipboard-write": {
              if (onCanActivateRef.current && !onCanActivateRef.current()) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "The Plugin View must be visible to write to the clipboard."
                  )
                );
                return;
              }
              const allowed = permissions?.includes("clipboardWrite") ?? false;
              if (!allowed || !navigator.userActivation?.isActive) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "clipboardWrite requires declaration and user gesture."
                  )
                );
                return;
              }
              const text =
                typeof req.params?.text === "string" ? req.params.text : "";
              try {
                await navigator.clipboard.writeText(text);
                reply(createJsonRpcResult(req.id, { written: true }));
              } catch (error) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
                    error instanceof Error ? error.message : String(error)
                  )
                );
              }
              return;
            }
            case "ui/ai-complete": {
              if (
                isStandalonePage ||
                !sessionId ||
                !permissions?.includes("aiComplete")
              ) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "ui/ai-complete requires a session-bound view declaring aiComplete permission."
                  )
                );
                return;
              }
              if (onCanActivateRef.current && !onCanActivateRef.current()) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                    "The Plugin View must be visible to call AI completions."
                  )
                );
                return;
              }
              const parsedAi = uiAiCompleteParamsSchema.safeParse(
                req.params ?? {}
              );
              if (!parsedAi.success) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.INVALID_PARAMS,
                    "Invalid ui/ai-complete parameters."
                  )
                );
                return;
              }
              const scopeKey = parsedAi.data.artifactKey ?? viewId;
              const scopeId = buildPluginAiScopeId(
                sessionId,
                canonicalId,
                scopeKey
              );
              if (!grantedAiScopes.has(scopeId)) {
                let consentPromise =
                  pendingConsentPromisesRef.current.get(scopeId);
                if (!consentPromise) {
                  consentPromise = (async () => {
                    let modelName: string | null = null;
                    let maxCallsPerMinute = PLUGIN_VIEW_AI_MAX_CALLS_PER_MINUTE;
                    let maxCallsPerScope = PLUGIN_VIEW_AI_MAX_CALLS_PER_SCOPE;
                    let maxOutputTokens = PLUGIN_VIEW_AI_MAX_OUTPUT_TOKENS;
                    const info = await client.plugin.canvas
                      .getAiInfo({
                        sessionId,
                        canonicalId,
                        viewId,
                        scopeKey,
                      })
                      .catch(() => null);
                    if (info) {
                      modelName = info.model;
                      ({ maxCallsPerMinute } = info.quotas);
                      ({ maxCallsPerScope } = info.quotas);
                      ({ maxOutputTokens } = info.quotas);
                    }
                    const allowed = await new Promise<boolean>((resolve) => {
                      const entry: PendingAiConsent = {
                        scopeLabel: parsedAi.data.artifactKey
                          ? `${title} (${parsedAi.data.artifactKey})`
                          : title,
                        modelName,
                        maxCallsPerMinute,
                        maxCallsPerScope,
                        maxOutputTokens,
                        resolve,
                      };
                      if (activeConsentRef.current === null) {
                        activeConsentRef.current = entry;
                        setPendingAiConsent(entry);
                      } else {
                        consentQueueRef.current.push(entry);
                      }
                    });
                    if (allowed) {
                      grantedAiScopes.add(scopeId);
                    }
                    return allowed;
                  })().finally(() => {
                    pendingConsentPromisesRef.current.delete(scopeId);
                  });
                  pendingConsentPromisesRef.current.set(
                    scopeId,
                    consentPromise
                  );
                }
                const allowed = await consentPromise;
                if (!allowed) {
                  reply(
                    createJsonRpcError(
                      req.id,
                      JSON_RPC_ERROR_CODES.PERMISSION_DENIED,
                      "Operator denied AI completion permission."
                    )
                  );
                  return;
                }
              }
              try {
                const completed = await client.plugin.canvas.completeAi({
                  sessionId,
                  canonicalId,
                  viewId,
                  params: parsedAi.data,
                });
                setActiveAiGrant({
                  scopeId,
                  usedCalls: completed.usage.usedCalls,
                  maxCalls: completed.usage.maxCalls,
                });
                reply(createJsonRpcResult(req.id, completed));
              } catch (error) {
                reply(
                  createJsonRpcError(
                    req.id,
                    JSON_RPC_ERROR_CODES.QUOTA_EXCEEDED,
                    error instanceof Error ? error.message : String(error)
                  )
                );
              }
              return;
            }
            default: {
              reply(
                createJsonRpcError(
                  req.id,
                  JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
                  `Unsupported method: ${req.method}`
                )
              );
            }
          }
        })();
        return;
      }

      const rawRecord = raw as { method?: unknown; params?: unknown };
      if (rawRecord.method === "ui/notifications/initialized") {
        postHostContext();
        void pushToolResult();
        postFileOpened();
        return;
      }
      if (rawRecord.method === "ui/notifications/size-changed") {
        const size = uiSizeChangedParamsSchema.safeParse(rawRecord.params);
        if (size.success) {
          setHeight(clampInlineViewHeight(size.data.height));
        }
      }
    };

    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, [
    sessionId,
    snapshotId,
    bindingId,
    canonicalId,
    viewId,
    viewKey,
    title,
    serverKey,
    permissions,
    themeId,
    resolvedMode,
    displayMode,
    maxHeight,
    isStandalonePage,
    onPrefillComposer,
    onRequestDisplayMode,
    onModelContextUpdated,
    postHostContext,
    pushToolResult,
    postFileOpened,
  ]);

  if (showRaw && rawFallbackText !== undefined) {
    return (
      <pre
        className={cn(
          "overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap",
          className
        )}
        data-part="plugin-view-raw"
      >
        {rawFallbackText}
      </pre>
    );
  }

  if (loadError !== null) {
    return (
      <div
        className={cn(
          "flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs",
          className
        )}
        data-part="plugin-view-error"
      >
        <p className="text-destructive">{loadError}</p>
        <div className="flex items-center gap-2">
          <Button
            onClick={() => setRetryCount((c) => c + 1)}
            size="sm"
            variant="outline"
          >
            {t("pluginCanvas.retry")}
          </Button>
          {rawFallbackText !== undefined && (
            <Button onClick={() => setShowRaw(true)} size="sm" variant="ghost">
              {t("pluginCanvas.rawText", "Raw text")}
            </Button>
          )}
        </div>
      </div>
    );
  }

  const frameHeightStyle =
    displayMode === "inline"
      ? { height: `${height}px`, maxHeight: "min(520px, 60vh)" }
      : displayMode === "panel" || displayMode === "fullscreen"
        ? undefined
        : { height: `${Math.min(height, FRAMED_VIEW_MAX_HEIGHT_PX)}px` };

  return (
    <div
      className={cn("flex min-h-0 w-full flex-col overflow-hidden", className)}
      data-part="plugin-view-frame"
    >
      {thirdPartyDomains.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs">
          <span className="text-muted-foreground">
            {t(
              "pluginCanvas.allowExternalDomains",
              "Allow external domains: {{domains}}",
              { domains: thirdPartyDomains.join(", ") }
            )}
          </span>
          <Button
            onClick={() =>
              setApprovedDomains((prev) => [
                ...new Set([...prev, ...thirdPartyDomains]),
              ])
            }
            size="sm"
            variant="outline"
          >
            {t("pluginCanvas.allowOnce", "Allow")}
          </Button>
        </div>
      )}
      {activeAiGrant !== null && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1 text-xs"
          data-part="plugin-ai-grant-bar"
        >
          <span className="tabular-nums text-muted-foreground">
            {t(
              "pluginCanvas.aiGrantStatus",
              "AI enabled ({{used}}/{{max}} calls)",
              {
                used: activeAiGrant.usedCalls,
                max: activeAiGrant.maxCalls,
              }
            )}
          </span>
          <Button
            onClick={() => {
              grantedAiScopes.delete(activeAiGrant.scopeId);
              setActiveAiGrant(null);
            }}
            size="sm"
            variant="ghost"
          >
            {t("pluginCanvas.revokeAi", "Revoke")}
          </Button>
        </div>
      )}
      <PluginAiConsentDialog
        maxCallsPerMinute={pendingAiConsent?.maxCallsPerMinute}
        maxCallsPerScope={pendingAiConsent?.maxCallsPerScope}
        maxOutputTokens={pendingAiConsent?.maxOutputTokens}
        modelName={pendingAiConsent?.modelName ?? null}
        onAllow={() => settleActiveConsent(true)}
        onDeny={() => settleActiveConsent(false)}
        open={pendingAiConsent !== null}
        title={pendingAiConsent?.scopeLabel ?? title}
      />
      {renderUrl === null ? (
        <div
          aria-hidden="true"
          className="h-44 w-full animate-pulse rounded-md bg-muted/30"
        />
      ) : (
        <iframe
          className={cn(
            "w-full border-0 bg-transparent",
            (displayMode === "panel" || displayMode === "fullscreen") &&
              "h-full min-h-0 flex-1"
          )}
          data-part="plugin-view-iframe"
          onLoad={() => {
            postDesktopRenderUrl();
            postHostContext();
          }}
          ref={iframeRef}
          sandbox="allow-scripts"
          src={
            isDesktopApp
              ? `${sandboxOriginFor(canonicalId)}/proxy.html`
              : renderUrl
          }
          style={frameHeightStyle}
          title={title}
        />
      )}
    </div>
  );
}
