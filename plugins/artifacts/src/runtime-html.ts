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
  readonly aiEnabled: boolean;
}): string {
  const aiBlock = input.aiEnabled
    ? `
  const completeAi = async (input) => {
    const params = typeof input === "string"
      ? { artifactKey: ARTIFACT_KEY, prompt: input }
      : { artifactKey: ARTIFACT_KEY, ...(input && typeof input === "object" ? input : {}) };
    const id = nextId++;
    const res = await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      parent.postMessage({ jsonrpc: "2.0", id, method: "ui/ai-complete", params }, "*");
    });
    return res && typeof res.text === "string" ? res.text : "";
  };
  window.aify.ai = { complete: completeAi };
  window.claude = { complete: completeAi };`
    : "";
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
  window.aify.storage = {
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
  };`
    : "";

  return `<script>
(function () {
  const ARTIFACT_KEY = ${JSON.stringify(input.artifactKey)};
  let nextId = 1;
  const pending = new Map();
  let explicitContext = undefined;
  let lastSentContext = "";
  let contextTimer = null;
  let hasInteracted = false;

  const isSecretOrHidden = (el) => {
    if (!el || el.nodeType !== 1) return true;
    if (el.closest && (el.closest("[data-agent-hidden]") || el.closest("[data-agent-secret]"))) return true;
    if (el.tagName === "INPUT" && (el.type === "password" || el.type === "hidden" || el.type === "file")) return true; // ggignore
    return false;
  };

  const labelFor = (el) => {
    const aria = el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.getAttribute("name"));
    if (aria) return aria.trim().slice(0, 60);
    if (el.id) {
      const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lbl && lbl.textContent) return lbl.textContent.trim().slice(0, 60);
    }
    const parentLabel = el.closest && el.closest("label");
    if (parentLabel && parentLabel.textContent) return parentLabel.textContent.trim().slice(0, 60);
    return (el.tagName || "field").toLowerCase();
  };

  const collectNativeState = () => {
    const controls = [];
    for (const el of document.querySelectorAll("input, select, textarea")) {
      if (controls.length >= 24) break;
      if (isSecretOrHidden(el)) continue;
      if (el.offsetParent === null && el.type !== "range") continue;
      const val = el.type === "checkbox" || el.type === "radio"
        ? Boolean(el.checked)
        : String(el.value || "").slice(0, 120);
      controls.push({ label: labelFor(el), value: val });
    }
    const active = [];
    for (const el of document.querySelectorAll('[aria-current]:not([aria-current="false"]), [aria-selected="true"]')) {
      if (active.length >= 8) break;
      if (isSecretOrHidden(el)) continue;
      const text = (el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 80);
      if (text) active.push(text);
    }
    const headings = [];
    const vh = window.innerHeight || 800;
    for (const h of document.querySelectorAll("h1, h2, h3")) {
      if (headings.length >= 6) break;
      if (isSecretOrHidden(h)) continue;
      const rect = h.getBoundingClientRect();
      if (rect.height <= 0 || rect.bottom < 0 || rect.top > vh) continue;
      const text = (h.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 100);
      if (text) headings.push(text);
    }
    const maxScroll = Math.max(0, (document.documentElement.scrollHeight || 0) - vh);
    const scrollPercent = maxScroll > 20 ? Math.round((window.scrollY / maxScroll) * 100) : undefined;
    const out = {};
    if (headings.length > 0) out.visibleHeadings = headings;
    if (active.length > 0) out.active = active;
    if (controls.length > 0) out.controls = controls;
    if (scrollPercent !== undefined) out.scrollPercent = scrollPercent;
    return Object.keys(out).length > 0 ? out : null;
  };

  const buildContextPayload = () => {
    if (explicitContext !== undefined) {
      return { artifact: ARTIFACT_KEY, state: explicitContext };
    }
    if (typeof window.__aifyReadAgentSnapshot === "function") {
      try {
        const snap = window.__aifyReadAgentSnapshot();
        if (Array.isArray(snap) && snap.length > 0) {
          return { artifact: ARTIFACT_KEY, components: snap };
        }
      } catch {}
    }
    const nativeState = collectNativeState();
    return nativeState ? { artifact: ARTIFACT_KEY, ...nativeState } : null;
  };

  const flushContextSync = () => {
    contextTimer = null;
    if (!hasInteracted && explicitContext === undefined) return;
    const payload = buildContextPayload();
    if (!payload) return;
    let serialized = "";
    try {
      serialized = JSON.stringify(payload);
    } catch {
      return;
    }
    if (serialized.length > 7400) {
      serialized = serialized.slice(0, 7400) + "...";
    }
    if (!serialized || serialized === lastSentContext) return;
    const id = nextId++;
    pending.set(id, {
      resolve: (res) => {
        if (res && res.updated === true) {
          lastSentContext = serialized;
        } else if (res && res.throttled === true && contextTimer === null) {
          contextTimer = setTimeout(flushContextSync, 550);
        }
      },
      reject: () => {},
    });
    parent.postMessage({
      jsonrpc: "2.0",
      id,
      method: "ui/update-model-context",
      params: { content: [{ type: "text", text: serialized }] }
    }, "*");
  };

  const scheduleContextSync = () => {
    if (contextTimer !== null) clearTimeout(contextTimer);
    contextTimer = setTimeout(flushContextSync, 350);
  };
  window.__aifyScheduleContextSync = () => {
    hasInteracted = true;
    scheduleContextSync();
  };

  const aifyApi = {
    setContext(value) {
      explicitContext = value === undefined || value === null ? undefined : value;
      hasInteracted = true;
      scheduleContextSync();
    }
  };
  window.aify = aifyApi;

  const markInteractedAndSync = () => {
    hasInteracted = true;
    scheduleContextSync();
  };
  window.addEventListener("click", markInteractedAndSync, true);
  window.addEventListener("input", markInteractedAndSync, true);
  window.addEventListener("change", markInteractedAndSync, true);
  window.addEventListener("keydown", markInteractedAndSync, true);
  window.addEventListener("scroll", markInteractedAndSync, { passive: true, capture: true });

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
  let commentMode = false;
  let pinComments = [];
  let pinOverlay = null;
  let hoverBox = null;

  const ensurePinOverlay = () => {
    if (pinOverlay) return pinOverlay;
    pinOverlay = document.createElement("div");
    pinOverlay.setAttribute("data-aify-pin-overlay", "true");
    pinOverlay.setAttribute("data-agent-hidden", "true");
    pinOverlay.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483640;";
    hoverBox = document.createElement("div");
    hoverBox.style.cssText = "position:fixed;display:none;pointer-events:none;border:2px solid var(--aify-brand,#2563eb);background:color-mix(in srgb,var(--aify-brand,#2563eb) 12%,transparent);border-radius:4px;";
    pinOverlay.appendChild(hoverBox);
    (document.body || document.documentElement).appendChild(pinOverlay);
    return pinOverlay;
  };

  const buildStableSelector = (el) => {
    if (!el || el.nodeType !== 1) return undefined;
    const tag = el.tagName.toLowerCase();
    if (tag === "canvas" || tag === "img" || tag === "svg" || (typeof el.closest === "function" && el.closest("svg"))) return undefined;
    if (el.id && /^[A-Za-z_][\\w-]*$/.test(el.id)) {
      return "#" + CSS.escape(el.id);
    }
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 5; depth++) {
      const t = cur.tagName.toLowerCase();
      if (t === "html" || t === "body") break;
      if (cur.id && /^[A-Za-z_][\\w-]*$/.test(cur.id)) {
        parts.unshift("#" + CSS.escape(cur.id));
        break;
      }
      let nth = 1;
      let sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) nth++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(t + ":nth-of-type(" + nth + ")");
      cur = cur.parentElement;
    }
    return parts.length > 0 ? parts.join(" > ") : undefined;
  };

  const renderPins = () => {
    if (!pinOverlay && pinComments.length === 0) return;
    const overlay = ensurePinOverlay();
    for (const child of [...overlay.children]) {
      if (child !== hoverBox) child.remove();
    }
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    for (const c of pinComments) {
      if (!c || c.status === "resolved") continue;
      let left = ((c.anchor && c.anchor.xPct) || 50) / 100 * vw;
      let top = ((c.anchor && c.anchor.yPct) || 50) / 100 * vh;
      if (c.anchor && c.anchor.selector) {
        try {
          const target = document.querySelector(c.anchor.selector);
          if (target) {
            const rect = target.getBoundingClientRect();
            if (rect.width > 0 || rect.height > 0) {
              if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
                continue;
              }
              left = Math.max(12, Math.min(vw - 12, rect.left + Math.min(rect.width / 2, 24)));
              top = Math.max(12, Math.min(vh - 12, rect.top + Math.min(rect.height / 2, 16)));
            }
          }
        } catch {}
      }
      const badge = document.createElement("button");
      badge.type = "button";
      badge.textContent = String(c.number || "?");
      badge.title = c.body || "";
      badge.style.cssText = "position:fixed;pointer-events:auto;transform:translate(-50%,-50%);width:22px;height:22px;border-radius:999px;border:2px solid #fff;font:700 11px/18px ui-sans-serif,system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;box-shadow:0 2px 6px rgba(0,0,0,0.25);background:" + (c.status === "sent" ? "var(--aify-text-muted,#6b7280)" : "var(--aify-brand,#2563eb)") + ";color:var(--aify-text-on-brand,#ffffff);left:" + left + "px;top:" + top + "px;";
      badge.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        parent.postMessage({ jsonrpc: "2.0", method: "aify/comments/select", params: { id: c.id } }, "*");
      });
      overlay.appendChild(badge);
    }
  };

  window.addEventListener("mousemove", (ev) => {
    if (!commentMode) return;
    ensurePinOverlay();
    const target = ev.target;
    if (!target || target.nodeType !== 1 || target.closest("[data-aify-pin-overlay]")) {
      hoverBox.style.display = "none";
      return;
    }
    const r = target.getBoundingClientRect();
    hoverBox.style.display = "block";
    hoverBox.style.left = r.left + "px";
    hoverBox.style.top = r.top + "px";
    hoverBox.style.width = r.width + "px";
    hoverBox.style.height = r.height + "px";
  }, true);

  window.addEventListener("click", (ev) => {
    if (!commentMode) return;
    const target = ev.target;
    if (target && target.closest && target.closest("[data-aify-pin-overlay]")) return;
    ev.preventDefault();
    ev.stopPropagation();
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const xPct = Math.max(0, Math.min(100, Math.round((ev.clientX / vw) * 1000) / 10));
    const yPct = Math.max(0, Math.min(100, Math.round((ev.clientY / vh) * 1000) / 10));
    const el = target && target.nodeType === 1 ? target : null;
    const selector = el ? buildStableSelector(el) : undefined;
    const quote = el && el.textContent ? el.textContent.trim().replace(/\\s+/g, " ").slice(0, 160) : undefined;
    const tagName = el ? el.tagName.toLowerCase() : undefined;
    parent.postMessage({
      jsonrpc: "2.0",
      method: "aify/comments/picked",
      params: { anchor: { ...(selector ? { selector } : {}), ...(quote ? { quote } : {}), ...(tagName ? { tagName } : {}), xPct, yPct } }
    }, "*");
  }, true);

  window.addEventListener("resize", renderPins);
  window.addEventListener("scroll", renderPins, { passive: true, capture: true });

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
    } else if (msg.method === "aify/comments/set-mode") {
      commentMode = Boolean(msg.params && msg.params.active);
      document.documentElement.style.cursor = commentMode ? "crosshair" : "";
      if (!commentMode && hoverBox) hoverBox.style.display = "none";
    } else if (msg.method === "aify/comments/sync") {
      pinComments = Array.isArray(msg.params && msg.params.comments) ? msg.params.comments : [];
      renderPins();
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
  window.addEventListener("load", reportSize);${storageBlock}${aiBlock}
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
  const aiEnabled = input.revision.capabilities.includes("ai");
  const bridge = buildBridgeScript({
    artifactKey: input.artifactKey,
    storageEnabled,
    aiEnabled,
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
  if (Object.hasOwn(${escapeJsonForScript(manifest.importMap)}, "@ui-sdk/react/agent")) {
    import("@ui-sdk/react/agent").then((agentMod) => {
      if (typeof agentMod.createAgent !== "function") return;
      const agent = agentMod.createAgent();
      window.__aifyReadAgentSnapshot = () => agent.snapshot();
      if (typeof agent.subscribe === "function") {
        agent.subscribe(() => {
          if (typeof window.__aifyScheduleContextSync === "function") {
            window.__aifyScheduleContextSync();
          }
        });
      }
    }).catch(() => {});
  }
} catch (err) {
  showError(err);
}
</script>
</body>
</html>`;
}
