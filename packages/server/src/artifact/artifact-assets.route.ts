/**
 * Public, immutable, version-pinned `@ui-sdk/web` runtime asset route for
 * interactive HTML Artifacts (ADR 0071):
 * `GET|HEAD /api/artifact-assets/ui-sdk-web@<version>/<assetPath>`.
 */
import path from "node:path";

import type { Hono } from "hono";

import { failureResponse } from "../file-response";
import type { HonoEnv } from "../hono-env";
import { UI_SDK_WEB_ASSETS, UI_SDK_WEB_VERSION } from "./ui-sdk-web.generated";

const VERSIONED_PREFIX = `/api/artifact-assets/ui-sdk-web@${UI_SDK_WEB_VERSION}/`;

function extractAssetPath(pathname: string): string | null {
  if (!pathname.startsWith(VERSIONED_PREFIX)) {
    return null;
  }
  const encodedTail = pathname.slice(VERSIONED_PREFIX.length);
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
    const normalized = path.posix
      .normalize(decoded.replaceAll("\\", "/"))
      .replace(/^\/+/, "");
    if (
      normalized === "" ||
      normalized === "." ||
      normalized.startsWith("..") ||
      normalized.includes("\0")
    ) {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

function contentTypeForAsset(relativePath: string): string {
  if (relativePath.endsWith(".css")) {
    return "text/css; charset=utf-8";
  }
  if (relativePath.endsWith(".js")) {
    return "text/javascript; charset=utf-8";
  }
  return "application/octet-stream";
}

/** Register `/api/artifact-assets/*` before API auth so sandboxed HTML iframes can import runtime modules. */
export function registerArtifactAssetRoutes(app: Hono<HonoEnv>): void {
  app.on(["GET", "HEAD"], "/api/artifact-assets/*", (c) => {
    const url = new URL(c.req.url);
    const relativePath = extractAssetPath(url.pathname);
    if (
      relativePath === null ||
      !Object.hasOwn(UI_SDK_WEB_ASSETS, relativePath)
    ) {
      return failureResponse(404, "artifact runtime asset not found");
    }

    const body = UI_SDK_WEB_ASSETS[relativePath]!;
    const byteLength = Buffer.byteLength(body, "utf-8");
    const isHead = c.req.method === "HEAD";

    return new Response(isHead ? null : body, {
      status: 200,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=31536000, immutable",
        "Content-Length": String(byteLength),
        "Content-Type": contentTypeForAsset(relativePath),
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
