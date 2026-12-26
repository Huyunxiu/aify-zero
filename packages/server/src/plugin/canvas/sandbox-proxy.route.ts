import { readFileSync } from "node:fs";
import path from "node:path";

import { mediaTypeOfPath } from "@workspace/agent-client";
import type { Context, Hono } from "hono";

import type { HonoEnv } from "../../hono-env";
import { resolveContainedPackagePath } from "../path-containment";
import { buildPluginViewCsp } from "./render-ticket";
import type { PluginRenderTicketStore } from "./render-ticket";

/**
 * Render the minimal double-iframe Sandbox Proxy wrapper used when
 * `AIFY_SANDBOX_ORIGIN` is configured on Web.
 */
function buildDoubleIframeProxyHtml(innerUrl: string): string {
  const escaped = JSON.stringify(innerUrl);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:transparent}</style>
</head>
<body>
<iframe id="inner" sandbox="allow-scripts" src=${escaped}></iframe>
<script>
const inner = document.getElementById("inner");
window.addEventListener("message", (event) => {
  if (event.source === window.parent && inner.contentWindow) {
    inner.contentWindow.postMessage(event.data, "*");
  } else if (event.source === inner.contentWindow && window.parent) {
    window.parent.postMessage(event.data, "*");
  }
});
</script>
</body>
</html>`;
}

/**
 * Register pre-authentication Sandbox Proxy routes for Plugin Views.
 *
 * Every response carries a strict `Content-Security-Policy` header (`sandbox allow-scripts`,
 * never `allow-same-origin`), `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`.
 * Relative `./ui/` sub-assets enforce strict `realpath` containment inside `pluginRoot`.
 */
export function registerPluginSandboxRoutes(
  app: Hono<HonoEnv>,
  tickets: PluginRenderTicketStore
): void {
  const serveTicket = (
    c: Context<HonoEnv>,
    ticketId: string,
    subPath: string | null
  ): Response => {
    const ticket = tickets.get(ticketId);
    if (!ticket) {
      return c.text("Render ticket expired or invalid", 404);
    }

    const hostOrigin = new URL(c.req.url).origin;
    const isDynamic = ticket.resourceUri !== undefined;
    const csp = buildPluginViewCsp({
      trust: ticket.trust,
      isDynamicResource: isDynamic,
      csp: ticket.csp,
      serverOrigin: ticket.serverOrigin,
      approvedDomains: ticket.approvedDomains,
      hostOrigin,
    });

    const headers = new Headers({
      "content-security-policy": csp,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    });

    if (ticket.htmlContent !== undefined && subPath === null) {
      headers.set("content-type", "text/html; charset=utf-8");
      return new Response(ticket.htmlContent, { status: 200, headers });
    }

    if (ticket.rootPath === undefined || ticket.entry.startsWith("ui://")) {
      return c.text("Plugin view content unavailable", 404);
    }

    const targetRef =
      subPath === null
        ? ticket.entry
        : `./${path.posix.join(path.posix.dirname(ticket.entry.slice(2)), subPath)}`;

    try {
      const resolved = resolveContainedPackagePath(ticket.rootPath, targetRef, {
        allowMissing: false,
      });
      const bytes = readFileSync(resolved);
      const mime = mediaTypeOfPath(resolved);
      headers.set("content-type", mime);
      return new Response(bytes, { status: 200, headers });
    } catch {
      return c.text("Asset not found", 404);
    }
  };

  app.get("/api/plugin-sandbox/render/:ticket", (c) => {
    const ticketId = c.req.param("ticket");
    if (c.req.query("proxy") === "1") {
      const innerUrl = `/api/plugin-sandbox/render/${encodeURIComponent(ticketId)}`;
      return new Response(buildDoubleIframeProxyHtml(innerUrl), {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        },
      });
    }
    return serveTicket(c, ticketId, null);
  });

  app.get("/api/plugin-sandbox/render/:ticket/*", (c) => {
    const ticketId = c.req.param("ticket");
    const prefix = `/api/plugin-sandbox/render/${ticketId}/`;
    if (!c.req.path.startsWith(prefix)) {
      return c.text("Invalid asset path", 400);
    }
    let subPath: string;
    try {
      subPath = decodeURIComponent(c.req.path.slice(prefix.length));
    } catch {
      return c.text("Invalid asset path", 400);
    }
    if (!subPath || subPath.includes("..") || subPath.includes("\\")) {
      return c.text("Invalid asset path", 400);
    }
    return serveTicket(c, ticketId, subPath);
  });
}
