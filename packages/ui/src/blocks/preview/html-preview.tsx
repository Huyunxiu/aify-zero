import { isAppUrl, sandboxOriginFor } from "@workspace/shared/app-url";
import { client } from "@workspace/ui/lib/transport/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { DeliverableSourceView, useDeliverableTextSource } from "./source-view";

export type StaticHtmlSource =
  | {
      readonly source: "deliverable";
      readonly sessionId: string;
      readonly revisionId: string;
      readonly entryPath: string;
    }
  | {
      readonly source: "workspace";
      readonly sessionId: string;
      readonly path: string;
    };

export type HtmlPreviewProps = {
  readonly url: string;
  readonly title: string;
  readonly filename: string;
  readonly mode: "preview" | "source";
  readonly reloadKey?: number;
  readonly text?: string;
  /** When set, fetches a read-only Sandbox Proxy ticket (`untrusted-content` CSP). */
  readonly sandboxSource?: StaticHtmlSource;
};

/**
 * Read-only static HTML previewer served through the host Sandbox Proxy.
 *
 * Security invariants:
 * - Always renders with `sandbox="allow-scripts"` (never `allow-same-origin`).
 * - No SEP-1865 storage bridge or React runtime.
 * - Routes through `aify-sandbox://` inside Electron desktop shells.
 */
export function HtmlPreview({
  url,
  title,
  filename,
  mode,
  reloadKey = 0,
  text,
  sandboxSource,
}: HtmlPreviewProps) {
  const { t } = useTranslation();
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const [ticketUrl, setTicketUrl] = React.useState<string | null>(null);
  const [ticketError, setTicketError] = React.useState<string | null>(null);

  const isDesktopApp = React.useMemo(
    () => typeof window !== "undefined" && isAppUrl(window.location.href),
    []
  );

  const source = useDeliverableTextSource({
    url,
    text,
    enabled: mode === "source",
  });

  const sourceKind = sandboxSource?.source;
  const sourceSessionId = sandboxSource?.sessionId;
  const sourceRevisionId =
    sandboxSource?.source === "deliverable"
      ? sandboxSource.revisionId
      : undefined;
  const sourceEntryPath =
    sandboxSource?.source === "deliverable"
      ? sandboxSource.entryPath
      : undefined;
  const sourcePath =
    sandboxSource?.source === "workspace" ? sandboxSource.path : undefined;

  React.useEffect(() => {
    if (mode !== "preview" || sourceKind === undefined || !sourceSessionId) {
      return;
    }
    const request: StaticHtmlSource | null =
      sourceKind === "deliverable" &&
      sourceRevisionId !== undefined &&
      sourceEntryPath !== undefined
        ? {
            source: "deliverable",
            sessionId: sourceSessionId,
            revisionId: sourceRevisionId,
            entryPath: sourceEntryPath,
          }
        : sourceKind === "workspace" && sourcePath !== undefined
          ? {
              source: "workspace",
              sessionId: sourceSessionId,
              path: sourcePath,
            }
          : null;
    if (request === null) {
      return;
    }
    let cancelled = false;
    setTicketError(null);
    setTicketUrl(null);

    void client.deliverable
      .createStaticHtmlPreviewTicket(request)
      .then((res) => {
        if (!cancelled) {
          setTicketUrl(res.renderUrl);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setTicketError(
            error instanceof Error ? error.message : String(error)
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    mode,
    sourceKind,
    sourceSessionId,
    sourceRevisionId,
    sourceEntryPath,
    sourcePath,
    reloadKey,
  ]);

  const effectiveUrl = sandboxSource !== undefined ? ticketUrl : url;

  const postDesktopRenderUrl = React.useCallback(() => {
    if (!isDesktopApp || effectiveUrl === null) {
      return;
    }
    const absoluteUrl = new URL(effectiveUrl, window.location.origin).href;
    iframeRef.current?.contentWindow?.postMessage(
      { __aifySandboxLoad: true, url: absoluteUrl },
      "*"
    );
  }, [isDesktopApp, effectiveUrl]);

  if (mode === "source") {
    return (
      <DeliverableSourceView
        content={source.content}
        filename={filename}
        id={url}
        isError={source.isError}
        isPending={source.isPending}
      />
    );
  }

  if (sandboxSource !== undefined && ticketError !== null) {
    return (
      <p
        className="p-4 text-destructive text-sm"
        data-part="deliverable-html-error"
      >
        {ticketError}
      </p>
    );
  }

  if (effectiveUrl === null) {
    return (
      <p
        className="p-4 text-muted-foreground text-sm"
        data-part="deliverable-html-loading"
      >
        {t("outputs.loading")}
      </p>
    );
  }

  const sandboxShellId =
    sandboxSource?.source === "workspace"
      ? "kernel:workspace"
      : "kernel:deliverable";

  return (
    <iframe
      className="h-full w-full border-0 bg-background"
      data-part="deliverable-html-frame"
      key={`${effectiveUrl}-${reloadKey}`}
      onLoad={postDesktopRenderUrl}
      ref={iframeRef}
      sandbox="allow-scripts"
      src={
        isDesktopApp
          ? `${sandboxOriginFor(sandboxShellId)}/proxy.html`
          : effectiveUrl
      }
      title={title}
    />
  );
}
