import { readFileSync } from "node:fs";
import path from "node:path";

import { mediaTypeOfPath } from "@workspace/agent-client";
import { pathApiFor } from "@workspace/sandbox";
import type { Context, Hono } from "hono";

import type { HonoEnv } from "../../hono-env";
import { readFileBytes } from "../../routers/workspace/workspace.files";
import { resolveRegularFile } from "../../routers/workspace/workspace.paths";
import type { ResolveSessionWorkspace } from "../../routers/workspace/workspace.service";
import type { SQLiteDeliverableStore } from "../../storage/deliverable-store";
import type { BuiltInPluginRegistry } from "../builtin-plugins";
import { resolveContainedPackagePath } from "../path-containment";
import type { PluginRenderAuthority } from "./render-authority";
import { buildPluginViewCsp } from "./render-ticket";
import type {
  PluginRenderTicketStore,
  StaticDeliverableTicketBinding,
} from "./render-ticket";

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

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function injectBuiltinAssetMeta(html: string, prefix: string): string {
  const tag = `<meta name="aify-builtin-assets" content="${escapeHtmlAttr(prefix)}" />`;
  if (/<head(?:\s[^>]*)?>/iu.test(html)) {
    return html.replace(/<head(?:\s[^>]*)?>/iu, (m) => `${m}\n${tag}`);
  }
  return `${tag}\n${html}`;
}

export interface PluginSandboxRouteDeps {
  readonly deliverableStore?: Pick<
    SQLiteDeliverableStore,
    "resolveRevisionFile"
  >;
  readonly builtInPlugins?: BuiltInPluginRegistry;
  readonly resolveSessionWorkspace?: ResolveSessionWorkspace;
}

/**
 * Read one workspace-backed preview file exclusively through the session's
 * Sandbox seam while enforcing containment inside `binding.rootPath`.
 */
async function readWorkspacePreviewAsset(
  resolveSessionWorkspace: ResolveSessionWorkspace | undefined,
  binding: Extract<StaticDeliverableTicketBinding, { kind: "workspace" }>,
  relativeTarget: string
): Promise<{
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mediaType: string;
} | null> {
  if (resolveSessionWorkspace === undefined) {
    return null;
  }
  const normalizedRel = path.posix.normalize(
    relativeTarget.replace(/^\.\/+/u, "")
  );
  if (
    normalizedRel === "" ||
    normalizedRel === "." ||
    normalizedRel === ".." ||
    normalizedRel.startsWith("../") ||
    path.posix.isAbsolute(normalizedRel) ||
    normalizedRel.includes("\\")
  ) {
    return null;
  }
  const api = pathApiFor(binding.rootPath);
  const rootCanonical = api.resolve(binding.rootPath);
  const targetPath = api.resolve(rootCanonical, ...normalizedRel.split("/"));
  const relCheck = api.relative(rootCanonical, targetPath);
  if (
    relCheck === ".." ||
    relCheck.startsWith(`..${api.sep}`) ||
    api.isAbsolute(relCheck)
  ) {
    return null;
  }
  try {
    const workspace = await resolveSessionWorkspace(binding.sessionId);
    const resolved = await resolveRegularFile(workspace, targetPath);
    const realRoot =
      workspace.sandbox.realpath === undefined
        ? rootCanonical
        : await workspace.sandbox
            .realpath(rootCanonical)
            .catch(() => rootCanonical);
    const realRel = api.relative(
      api === path.win32 ? realRoot.toLowerCase() : realRoot,
      api === path.win32 ? resolved.realPath.toLowerCase() : resolved.realPath
    );
    if (
      realRel === ".." ||
      realRel.startsWith(`..${api.sep}`) ||
      api.isAbsolute(realRel)
    ) {
      return null;
    }
    const file = await readFileBytes(workspace, targetPath);
    return {
      bytes: file.data,
      mediaType: mediaTypeOfPath(resolved.realPath),
    };
  } catch {
    return null;
  }
}

/**
 * Register pre-authentication Sandbox Proxy routes for Plugin Views,
 * read-only static HTML Deliverables, and bundled Built-in Plugin runtime assets.
 *
 * Every render response carries a strict `Content-Security-Policy` header
 * (`sandbox allow-scripts`, never `allow-same-origin`), `X-Content-Type-Options: nosniff`,
 * and `Cache-Control: no-store`.
 */
export function registerPluginSandboxRoutes(
  app: Hono<HonoEnv>,
  tickets: PluginRenderTicketStore,
  renderAuthorities: PluginRenderAuthority,
  deps: PluginSandboxRouteDeps = {}
): void {
  const serveTicket = async (
    c: Context<HonoEnv>,
    ticketId: string,
    subPath: string | null
  ): Promise<Response> => {
    const ticket = tickets.get(ticketId);
    const authority = renderAuthorities.get(ticketId);
    if (!ticket || (ticket.bindingId !== undefined && !authority)) {
      return c.text("Render ticket expired or invalid", 404);
    }

    const hostOrigin = new URL(c.req.url).origin;
    const ticketBaseUrl = `${hostOrigin}/api/plugin-sandbox/render/${encodeURIComponent(ticketId)}/`;
    const builtinAssetPrefix = ticket.allowBuiltinAssets
      ? `${hostOrigin}/api/plugin-sandbox/builtin-assets/${ticket.canonicalId}/`
      : undefined;

    if (ticket.staticDeliverable !== undefined) {
      const binding = ticket.staticDeliverable;
      const entryDir = path.posix.dirname(
        binding.entryPath.replace(/^\.\/+/, "")
      );
      const targetRel =
        subPath === null
          ? binding.entryPath.replace(/^\.\/+/, "")
          : entryDir === "."
            ? subPath
            : path.posix.join(entryDir, subPath);
      const csp = buildPluginViewCsp({
        trust: "untrusted-content",
        isDynamicResource: false,
        hostOrigin,
        ticketBaseUrl,
      });
      const headers = new Headers({
        "content-security-policy": csp,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "access-control-allow-origin": "*",
      });

      if (binding.kind === "deliverable") {
        if (!deps.deliverableStore) {
          return c.text("Deliverable store unavailable", 404);
        }
        const resolved = await deps.deliverableStore.resolveRevisionFile({
          sessionId: binding.sessionId,
          revisionId: binding.revisionId,
          relativePath: targetRel,
        });
        if (!resolved) {
          return c.text("Asset not found", 404);
        }
        try {
          const bytes = readFileSync(resolved.absolutePath);
          headers.set("content-type", resolved.mediaType);
          return new Response(bytes, { status: 200, headers });
        } catch {
          return c.text("Asset not found", 404);
        }
      }

      const asset = await readWorkspacePreviewAsset(
        deps.resolveSessionWorkspace,
        binding,
        targetRel
      );
      if (asset === null) {
        return c.text("Asset not found", 404);
      }
      headers.set("content-type", asset.mediaType);
      return new Response(asset.bytes, { status: 200, headers });
    }

    // Only server-captured dynamic resources may execute in a sandboxed frame.
    const entry =
      ticket.bindingId === undefined
        ? ticket.entry
        : (authority?.entry ?? ticket.entry);
    const trust =
      ticket.bindingId === undefined
        ? ticket.trust
        : (authority?.trust ?? ticket.trust);
    const isDynamic =
      ticket.bindingId === undefined
        ? ticket.resourceUri !== undefined
        : authority?.entry !== undefined &&
          (authority.resourceUri !== undefined || entry.startsWith("ui://"));
    if (
      isDynamic &&
      (entry !== ticket.resourceUri ||
        (ticket.bindingId !== undefined && ticket.htmlContent === undefined))
    ) {
      return c.text("Dynamic view content unavailable", 404);
    }
    const staticRoot = ticket.bindingId === undefined ? ticket.entry : entry;
    const targetRef =
      subPath === null
        ? staticRoot
        : `./${path.posix.join(path.posix.dirname(staticRoot.slice(2)), subPath)}`;
    if (
      !isDynamic &&
      !targetRef.startsWith("./ui/") &&
      ticket.htmlContent === undefined
    ) {
      return c.text("Static view must use a contained ./ui/ entry", 404);
    }
    const csp = buildPluginViewCsp({
      trust,
      isDynamicResource: isDynamic,
      csp: ticket.bindingId === undefined ? ticket.csp : authority?.csp,
      serverOrigin: ticket.serverOrigin,
      approvedDomains:
        ticket.bindingId === undefined ? ticket.approvedDomains : [],
      hostOrigin,
      ticketBaseUrl,
      ...(builtinAssetPrefix === undefined ? {} : { builtinAssetPrefix }),
      ...(ticket.allowBuiltinAssets ? { allowBlobScripts: true } : {}),
      ...(ticket.fileViewerTarget === undefined
        ? {}
        : { allowTicketFileConnect: true }),
    });

    const headers = new Headers({
      "content-security-policy": csp,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "access-control-allow-origin": "*",
    });

    if (ticket.htmlContent !== undefined && subPath === null) {
      headers.set("content-type", "text/html; charset=utf-8");
      const body =
        builtinAssetPrefix === undefined
          ? ticket.htmlContent
          : injectBuiltinAssetMeta(ticket.htmlContent, builtinAssetPrefix);
      return new Response(body, { status: 200, headers });
    }

    if (ticket.rootPath === undefined || ticket.entry.startsWith("ui://")) {
      return c.text("Plugin view content unavailable", 404);
    }

    try {
      const resolved = resolveContainedPackagePath(ticket.rootPath, targetRef, {
        allowMissing: false,
      });
      const bytes = readFileSync(resolved);
      const mime = mediaTypeOfPath(resolved);
      headers.set("content-type", mime);
      if (
        subPath === null &&
        builtinAssetPrefix !== undefined &&
        mime.startsWith("text/html")
      ) {
        return new Response(
          injectBuiltinAssetMeta(bytes.toString("utf-8"), builtinAssetPrefix),
          { status: 200, headers }
        );
      }
      return new Response(bytes, { status: 200, headers });
    } catch {
      return c.text("Asset not found", 404);
    }
  };

  // Pre-auth immutable runtime assets for enabled Built-in Plugins (e.g. `@aify/artifacts` react-v1).
  app.on(
    ["GET", "HEAD"],
    "/api/plugin-sandbox/builtin-assets/:scope/:pkg/*",
    (c) => {
      const scope = c.req.param("scope");
      const pkg = c.req.param("pkg");
      const canonicalId = `${scope}/${pkg}`;
      const prefix = `/api/plugin-sandbox/builtin-assets/${scope}/${pkg}/`;
      if (!c.req.path.startsWith(prefix)) {
        return c.text("Invalid asset path", 400);
      }
      const registry = deps.builtInPlugins;
      const def = registry?.get(canonicalId);
      if (
        !registry ||
        !def ||
        !def.assetsRoot ||
        !registry.isEnabled(canonicalId)
      ) {
        return c.text("Asset not found", 404);
      }
      let relPath: string;
      try {
        relPath = decodeURIComponent(c.req.path.slice(prefix.length));
      } catch {
        return c.text("Invalid asset path", 400);
      }
      if (!relPath || relPath.includes("..") || relPath.includes("\\")) {
        return c.text("Invalid asset path", 400);
      }
      try {
        const mapped = def.resolveAssetPath
          ? def.resolveAssetPath(relPath)
          : { relativePath: relPath, immutable: true };
        if (!mapped) {
          return c.text("Asset not found", 404);
        }
        const resolved = resolveContainedPackagePath(
          def.assetsRoot,
          `./${mapped.relativePath}`,
          { allowMissing: false }
        );
        const bytes = readFileSync(resolved);
        const headers = new Headers({
          "content-type": mediaTypeOfPath(resolved),
          "cache-control": mapped.immutable
            ? "public, max-age=31536000, immutable"
            : "public, max-age=3600",
          "x-content-type-options": "nosniff",
          "access-control-allow-origin": "*",
        });
        return new Response(c.req.method === "HEAD" ? null : bytes, {
          status: 200,
          headers,
        });
      } catch {
        return c.text("Asset not found", 404);
      }
    }
  );

  app.get("/api/plugin-sandbox/render/:ticket", async (c) => {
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
    return await serveTicket(c, ticketId, null);
  });

  app.get("/api/plugin-sandbox/render/:ticket/__file", async (c) => {
    const ticketId = c.req.param("ticket");
    const ticket = tickets.get(ticketId);
    const binding = ticket?.fileViewerTarget;
    if (!ticket || !binding) {
      return c.text("File viewer target unavailable", 404);
    }
    const headers = new Headers({
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "access-control-allow-origin": "*",
    });
    if (binding.kind === "deliverable") {
      if (!deps.deliverableStore) {
        return c.text("Deliverable store unavailable", 404);
      }
      const resolved = await deps.deliverableStore.resolveRevisionFile({
        sessionId: binding.sessionId,
        revisionId: binding.revisionId,
        relativePath: binding.entryPath.replace(/^\.\/+/, ""),
      });
      if (!resolved) {
        return c.text("Asset not found", 404);
      }
      try {
        const bytes = readFileSync(resolved.absolutePath);
        headers.set("content-type", resolved.mediaType);
        return new Response(bytes, { status: 200, headers });
      } catch {
        return c.text("Asset not found", 404);
      }
    }
    const asset = await readWorkspacePreviewAsset(
      deps.resolveSessionWorkspace,
      binding,
      binding.entryPath
    );
    if (asset === null) {
      return c.text("Asset not found", 404);
    }
    headers.set("content-type", asset.mediaType);
    return new Response(asset.bytes, { status: 200, headers });
  });

  app.get("/api/plugin-sandbox/render/:ticket/*", async (c) => {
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
    return await serveTicket(c, ticketId, subPath);
  });
}
