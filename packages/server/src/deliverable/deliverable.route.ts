/**
 * The kernel Deliverable download & byte channel:
 * `GET|HEAD /api/deliverable/:sessionId/:revisionId/<relativePath>`.
 *
 * Serves immutable content-addressed snapshots looked up in the Deliverable whitelist,
 * with HTTP Range streaming for audio/video. Direct HTML/SVG hits enforce a strict
 * zero-script sandbox CSP; interactive/readable static HTML previews go through the
 * unified Sandbox Proxy via `deliverable.createStaticHtmlPreviewTicket`.
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import type { Hono } from "hono";

import { failureResponse } from "../file-response";
import type { HonoEnv } from "../hono-env";
import type { SQLiteDeliverableStore } from "../storage/deliverable-store";

const STATIC_CSP = [
  "default-src 'none'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "form-action 'none'",
].join("; ");

const BASE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "private, max-age=31536000, immutable",
  "Access-Control-Allow-Origin": "*",
  "Accept-Ranges": "bytes",
} as const;

const SANDBOXED_DOCUMENT_MEDIA_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
]);

function isSandboxedDocumentMediaType(mediaType: string): boolean {
  const mimeType = mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return SANDBOXED_DOCUMENT_MEDIA_TYPES.has(mimeType);
}

type ParsedRange =
  | { readonly kind: "range"; readonly start: number; readonly end: number }
  | { readonly kind: "invalid" };

function parseByteRange(header: string, totalSize: number): ParsedRange {
  if (totalSize <= 0) {
    return { kind: "invalid" };
  }
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(header.trim());
  if (!match) {
    return { kind: "invalid" };
  }
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (startRaw === "" && endRaw === "") {
    return { kind: "invalid" };
  }

  let start: number;
  let end: number;
  if (startRaw === "") {
    const suffix = Number(endRaw);
    if (!Number.isInteger(suffix) || suffix <= 0) {
      return { kind: "invalid" };
    }
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startRaw);
    end = endRaw === "" ? totalSize - 1 : Number(endRaw);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start >= totalSize ||
      end < start
    ) {
      return { kind: "invalid" };
    }
    end = Math.min(end, totalSize - 1);
  }

  return { kind: "range", start, end };
}

function extractRelativePath(pathname: string): string | null {
  const prefix = "/api/deliverable/";
  if (!pathname.startsWith(prefix)) {
    return null;
  }
  const rest = pathname.slice(prefix.length);
  const firstSlash = rest.indexOf("/");
  if (firstSlash === -1) {
    return null;
  }
  const secondSlash = rest.indexOf("/", firstSlash + 1);
  if (secondSlash === -1) {
    return null;
  }
  const encodedTail = rest.slice(secondSlash + 1);
  if (encodedTail === "") {
    return null;
  }
  try {
    const decoded = encodedTail
      .split("/")
      .map((segment) => decodeURIComponent(segment))
      .join("/");
    if (decoded.split("/").some((segment) => segment === "..")) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function contentDispositionHeader(filename: string): string {
  const safeFallback =
    filename.replaceAll(/["\r\n/\\]/gu, "_") || "deliverable";
  return `attachment; filename="${safeFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function toWebBody(
  absolutePath: string,
  range?: { start: number; end: number }
): ReadableStream {
  const nodeStream = createReadStream(absolutePath, range);
  return Readable.toWeb(nodeStream) as unknown as ReadableStream;
}

/** Register the dedicated `/api/deliverable/:sessionId/:revisionId/*` byte channel. */
export function registerDeliverableRoutes(
  app: Hono<HonoEnv>,
  deliverableStore: Pick<SQLiteDeliverableStore, "resolveRevisionFile">
): void {
  app.on(
    ["GET", "HEAD"],
    "/api/deliverable/:sessionId/:revisionId/*",
    async (c) => {
      const sessionId = c.req.param("sessionId");
      const revisionId = c.req.param("revisionId");
      const url = new URL(c.req.url);
      const relativePath = extractRelativePath(url.pathname);

      if (relativePath === null) {
        return failureResponse(400, "invalid deliverable path");
      }

      const resolved = await deliverableStore.resolveRevisionFile({
        sessionId,
        revisionId,
        relativePath,
      });
      if (resolved === null) {
        return failureResponse(404, "deliverable file not found");
      }

      const fileStat = await stat(resolved.absolutePath).catch(() => null);
      if (fileStat === null || !fileStat.isFile()) {
        return failureResponse(404, "deliverable object missing");
      }

      const totalSize = fileStat.size;
      const download = url.searchParams.get("download") === "1";
      const csp =
        !download && isSandboxedDocumentMediaType(resolved.mediaType)
          ? `sandbox; ${STATIC_CSP}`
          : STATIC_CSP;
      const headers: Record<string, string> = {
        ...BASE_HEADERS,
        "Content-Security-Policy": csp,
        "Content-Type": resolved.mediaType,
        ...(download
          ? {
              "Content-Disposition": contentDispositionHeader(
                resolved.filename
              ),
            }
          : {}),
      };

      const isHead = c.req.method === "HEAD";
      const rangeHeader = c.req.header("range");
      if (rangeHeader) {
        const parsed = parseByteRange(rangeHeader, totalSize);
        if (parsed.kind === "invalid") {
          return new Response(null, {
            status: 416,
            headers: {
              ...headers,
              "Content-Range": `bytes */${totalSize}`,
            },
          });
        }

        const length = parsed.end - parsed.start + 1;
        return new Response(
          isHead
            ? null
            : toWebBody(resolved.absolutePath, {
                start: parsed.start,
                end: parsed.end,
              }),
          {
            status: 206,
            headers: {
              ...headers,
              "Content-Range": `bytes ${parsed.start}-${parsed.end}/${totalSize}`,
              "Content-Length": String(length),
            },
          }
        );
      }

      return new Response(isHead ? null : toWebBody(resolved.absolutePath), {
        status: 200,
        headers: {
          ...headers,
          "Content-Length": String(totalSize),
        },
      });
    }
  );
}
