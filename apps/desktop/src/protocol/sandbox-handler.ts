import { SANDBOX_SCHEME } from "@workspace/shared/app-url";

/**
 * Minimal static Sandbox Proxy HTML served on `aify-sandbox://<canonical-hash>/`.
 *
 * The handler never proxies `/api/*` and never serves arbitrary local disk files.
 */
const SANDBOX_PROXY_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:transparent}</style>
</head>
<body>
<iframe id="inner" sandbox="allow-scripts"></iframe>
<script>
const inner = document.getElementById("inner");
const isAllowedRenderUrl = (raw) => {
  try {
    const parsed = new URL(String(raw || ""));
    const allowedOrigin =
      parsed.protocol === "aify-app:" ||
      ((parsed.protocol === "http:" || parsed.protocol === "https:") &&
        (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost"));
    return allowedOrigin && parsed.pathname.startsWith("/api/plugin-sandbox/render/");
  } catch {
    return false;
  }
};
window.addEventListener("message", (event) => {
  if (event.source === window.parent && event.data && event.data.__aifySandboxLoad) {
    if (isAllowedRenderUrl(event.data.url)) {
      inner.src = String(event.data.url);
    }
    return;
  }
  if (event.source === window.parent && inner.contentWindow) {
    inner.contentWindow.postMessage(event.data, "*");
  } else if (event.source === inner.contentWindow && window.parent) {
    window.parent.postMessage(event.data, "*");
  }
});
</script>
</body>
</html>`;

const SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "frame-src aify-app: http://127.0.0.1:* http://localhost:*",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/**
 * Create the Electron protocol handler for `aify-sandbox://`.
 *
 * Serves only the isolated Sandbox Proxy shell with a strict `default-src 'none'` CSP.
 * Never proxies host `/api/*` endpoints and never reads local files.
 */
export const createSandboxProtocolHandler =
  () =>
  (request: Request): Response => {
    const url = new URL(request.url);
    if (url.protocol !== `${SANDBOX_SCHEME}:`) {
      return new Response(null, { status: 404 });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405 });
    }
    return new Response(request.method === "HEAD" ? null : SANDBOX_PROXY_HTML, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": SANDBOX_CSP,
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  };
