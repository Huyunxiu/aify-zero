import {
  ARTIFACTS_BUILTIN_ASSET_BASE,
  loadArtifactRuntimeManifest,
} from "./format-registry";
import type { ArtifactRuntimeManifest } from "./format-registry";
import type { ArtifactStoredRevision } from "./store";

export function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");
}

function buildBridgeScript(input: {
  readonly artifactKey: string;
  readonly storageEnabled: boolean;
}): string {
  const storageBlock = input.storageEnabled
    ? `
  const callTool = (name, args) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    parent.postMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, "*");
  });
  const unwrap = (res) => {
    if (res && res.isError) {
      const msg = (res.content && res.content[0] && res.content[0].text) || "Storage error";
      throw new Error(msg);
    }
    if (res && res.structuredContent !== undefined) return res.structuredContent;
    const text = res && res.content && res.content[0] && res.content[0].text;
    if (typeof text === "string") {
      try { return JSON.parse(text); } catch { return text; }
    }
    return res;
  };
  window.aify = {
    storage: {
      async get(key) {
        const out = unwrap(await callTool("storage_get", { artifactKey: ARTIFACT_KEY, key }));
        return out && out.found ? out.value : null;
      },
      async set(key, value) {
        return unwrap(await callTool("storage_set", { artifactKey: ARTIFACT_KEY, key, value }));
      },
      async delete(key) {
        return unwrap(await callTool("storage_delete", { artifactKey: ARTIFACT_KEY, key }));
      },
      async list(prefix) {
        const out = unwrap(await callTool("storage_list", { artifactKey: ARTIFACT_KEY, ...(prefix ? { prefix } : {}) }));
        return out && Array.isArray(out.keys) ? out.keys : [];
      }
    }
  };`
    : "";

  return `<script>
(function () {
  const ARTIFACT_KEY = ${JSON.stringify(input.artifactKey)};
  let nextId = 1;
  const pending = new Map();
  const applyHostContext = (ctx) => {
    if (!ctx) return;
    if (ctx.theme === "dark") {
      document.documentElement.classList.add("dark");
      document.documentElement.style.colorScheme = "dark";
    } else if (ctx.theme === "light") {
      document.documentElement.classList.remove("dark");
      document.documentElement.style.colorScheme = "light";
    }
    const vars = ctx.styles && ctx.styles.variables;
    if (vars && typeof vars === "object") {
      for (const [k, v] of Object.entries(vars)) {
        if (typeof k === "string" && k.startsWith("--") && typeof v === "string") {
          document.documentElement.style.setProperty(k, v);
        }
      }
    }
  };
  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && pending.has(msg.id)) {
      const waiter = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message || "Bridge error"));
      else waiter.resolve(msg.result);
      return;
    }
    if (msg.method === "ui/notifications/host-context-changed") {
      applyHostContext(msg.params && msg.params.hostContext);
    }
  });
  const initId = nextId++;
  pending.set(initId, {
    resolve: (res) => {
      applyHostContext(res && res.hostContext);
      parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    },
    reject: () => {}
  });
  parent.postMessage({ jsonrpc: "2.0", id: initId, method: "ui/initialize", params: { protocolVersion: "2026-01-26" } }, "*");
  const reportSize = () => {
    const h = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    if (h > 0) {
      parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: h } }, "*");
    }
  };
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(reportSize);
    ro.observe(document.documentElement);
  }
  window.addEventListener("load", reportSize);${storageBlock}
})();
</script>`;
}

export const DEFAULT_THEME_BRIDGE_CSS = `<style type="text/tailwindcss">
@custom-variant dark (&:where(.dark, .dark *));
@theme {
  --color-background: var(--aify-bg-page, var(--background, #ffffff));
  --color-foreground: var(--aify-text-primary, var(--foreground, #111827));
  --color-card: var(--aify-bg-card, var(--card, #ffffff));
  --color-card-foreground: var(--aify-text-card, var(--card-foreground, #111827));
  --color-muted: var(--aify-bg-muted, var(--muted, #f3f4f6));
  --color-muted-foreground: var(--aify-text-muted, var(--muted-foreground, #6b7280));
  --color-primary: var(--aify-brand, var(--primary, #18181b));
  --color-primary-foreground: var(--aify-text-on-brand, var(--primary-foreground, #ffffff));
  --color-accent: var(--aify-hover-wash, var(--accent, #e5e7eb));
  --color-accent-foreground: var(--aify-text-hover, var(--accent-foreground, #111827));
  --color-destructive: var(--aify-status-destructive, var(--destructive, #dc2626));
  --color-destructive-foreground: var(--aify-text-on-destructive, var(--destructive-foreground, #ffffff));
  --color-border: var(--aify-border, var(--border, #e5e7eb));
}
</style>
<style>
:root {
  color: var(--aify-text-primary, var(--foreground, #111827));
  background: var(--aify-bg-page, var(--background, #ffffff));
  font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
}
html, body { margin: 0; padding: 0; box-sizing: border-box; }
*, *::before, *::after { box-sizing: border-box; }
</style>`;

/**
 * Compile one offline sandboxed HTML document for either a `react-v1` or
 * `@ui-sdk/web` HTML Artifact revision.
 */
export function buildArtifactRuntimeHtml(input: {
  readonly artifactKey: string;
  readonly revision: Pick<
    ArtifactStoredRevision,
    "format" | "runtimeVersion" | "entryPath" | "capabilities"
  >;
  readonly files: readonly { path: string; content: string }[];
  readonly manifest?: ArtifactRuntimeManifest;
  readonly assetBaseUrl?: string;
}): string {
  const manifest = input.manifest ?? loadArtifactRuntimeManifest();
  const assetBaseUrl = (
    input.assetBaseUrl ?? ARTIFACTS_BUILTIN_ASSET_BASE
  ).replace(/\/+$/u, "");
  const storageEnabled = input.revision.capabilities.includes("storage");
  const bridge = buildBridgeScript({
    artifactKey: input.artifactKey,
    storageEnabled,
  });

  if (input.revision.format === "html") {
    const entry =
      input.files.find((f) => f.path === input.revision.entryPath) ??
      input.files[0];
    const html = entry?.content ?? "";
    if (/<\/head>/iu.test(html)) {
      return html.replace(/<\/head>/iu, () => `${bridge}\n</head>`);
    }
    return `${bridge}\n${html}`;
  }

  const imports: Record<string, string> = {};
  for (const [specifier, rel] of Object.entries(manifest.importMap)) {
    imports[specifier] = `${assetBaseUrl}/${rel}`;
  }
  const importMapJson = escapeJsonForScript({ imports });
  const filesJson = escapeJsonForScript(
    Object.fromEntries(input.files.map((f) => [f.path, f.content]))
  );
  const tailwindUrl = `${assetBaseUrl}/${manifest.tailwindBrowserScript}`;
  const sucraseUrl = `${assetBaseUrl}/${manifest.sucraseModule}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<script type="importmap">${importMapJson}</script>
<script src=${JSON.stringify(tailwindUrl)}></script>
${DEFAULT_THEME_BRIDGE_CSS}
${bridge}
</head>
<body>
<div id="root"></div>
<script type="module">
import React from "react";
import { createRoot } from "react-dom/client";
import { transform } from ${JSON.stringify(sucraseUrl)};

const FILES = ${filesJson};
const ENTRY = ${JSON.stringify(input.revision.entryPath)};
const rootEl = document.getElementById("root");

function showError(err) {
  const pre = document.createElement("pre");
  pre.style.cssText = "margin:16px;padding:12px;border-radius:8px;border:1px solid var(--aify-status-destructive,var(--destructive,#dc2626));color:var(--aify-status-destructive,var(--destructive,#dc2626));background:var(--aify-bg-card,var(--card,#ffffff));font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap";
  pre.textContent = err && err.stack ? String(err.stack) : String(err);
  rootEl.replaceChildren(pre);
}

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  render() {
    if (this.state.error) {
      return React.createElement("pre", {
        style: { margin: 16, padding: 12, borderRadius: 8, border: "1px solid var(--aify-status-destructive, var(--destructive, #dc2626))", color: "var(--aify-status-destructive, var(--destructive, #dc2626))", background: "var(--aify-bg-card, var(--card, #ffffff))", font: "12px/1.5 ui-monospace,monospace", whiteSpace: "pre-wrap" }
      }, String(this.state.error));
    }
    return this.props.children;
  }
}

function resolveRelative(base, spec) {
  const parts = base.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const joined = parts.join("/");
  for (const candidate of [joined, joined + ".tsx", joined + ".ts", joined + ".jsx", joined + ".js"]) {
    if (Object.hasOwn(FILES, candidate)) return candidate;
  }
  return null;
}

const blobCache = new Map();
function compileFile(filePath) {
  if (blobCache.has(filePath)) return blobCache.get(filePath);
  const raw = FILES[filePath];
  if (typeof raw !== "string") throw new Error("Missing module: " + filePath);
  const transpiled = transform(raw, {
    transforms: ["typescript", "jsx"],
    jsxRuntime: "automatic",
    production: true,
    filePath,
  }).code;
  const rewritten = transpiled.replace(
    /((?:import|export)\\s+(?:[\\s\\S]*?\\s+from\\s+)?)["'](\\.[^"']+)["']/gu,
    (match, prefix, spec) => {
      const target = resolveRelative(filePath, spec);
      if (!target) return match;
      return prefix + JSON.stringify(compileFile(target));
    }
  );
  const blobUrl = URL.createObjectURL(new Blob([rewritten], { type: "text/javascript" }));
  blobCache.set(filePath, blobUrl);
  return blobUrl;
}

try {
  const url = compileFile(ENTRY);
  const mod = await import(url);
  const Component = mod.default || mod.App;
  if (!Component) {
    throw new Error("React Artifact entry must export a default component.");
  }
  createRoot(rootEl).render(
    React.createElement(ErrorBoundary, null, React.createElement(Component))
  );
} catch (err) {
  showError(err);
}
</script>
</body>
</html>`;
}
