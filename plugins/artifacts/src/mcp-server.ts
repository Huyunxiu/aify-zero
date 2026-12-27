import type { MCPTransport } from "@ai-sdk/mcp";
import type { GenericPluginSessionContext } from "@workspace/shared/plugin";

import { exportArtifactRevision } from "./export";
import {
  ARTIFACTS_BUILTIN_ASSET_BASE,
  createDefaultArtifactFormatRegistry,
  loadArtifactRuntimeManifest,
} from "./format-registry";
import { buildArtifactRuntimeHtml } from "./runtime-html";
import {
  ARTIFACT_CAPABILITY_AI,
  ARTIFACT_CAPABILITY_STORAGE,
  formatArtifactPinFeedbackMessage,
} from "./store";
import type {
  ArtifactCapability,
  ArtifactCommentAnchor,
  ArtifactsPluginStore,
} from "./store";

export const ARTIFACTS_CANONICAL_ID = "@aify/artifacts";
export const ARTIFACTS_PREVIEW_URI = "ui://aify-artifacts/preview";

/** Authoritative model-facing tool definition (strictly `< 3072` serialized bytes). */
export const PRESENT_ARTIFACT_TOOL_DEF = {
  name: "present_artifact",
  description:
    "Present an interactive React or HTML Artifact on the session canvas. Reuse `key` to append v2/v3. Use `present-deliverable` for static files (CSV, PDF, audio, images, static reports).",
  inputSchema: {
    type: "object",
    required: ["key", "title"],
    additionalProperties: false,
    properties: {
      key: {
        type: "string",
        description: "Slug (a-z, 0-9, ., _, -).",
      },
      title: {
        type: "string",
        description: "Short display title.",
      },
      format: {
        type: "string",
        enum: ["react", "html"],
        description: "Artifact format (default: react).",
      },
      code: {
        type: "string",
        description: "Single-file source code.",
      },
      files: {
        type: "array",
        description: "Multi-file entries ({ path, content }).",
        items: {
          type: "object",
          required: ["path", "content"],
          additionalProperties: false,
          properties: {
            path: { type: "string" },
            content: { type: "string" },
          },
        },
      },
      entryPath: {
        type: "string",
        description: "Optional entry file path.",
      },
      description: {
        type: "string",
        description: "Short revision note.",
      },
      capabilities: {
        type: "array",
        items: { type: "string", enum: ["storage", "ai"] },
        description: "Opt-in runtime capabilities.",
      },
      carryFromPrevious: {
        type: "boolean",
        description:
          "Carry unchanged files and capabilities from previous revision.",
      },
      removePaths: {
        type: "array",
        items: { type: "string" },
        description: "Paths to drop when carryFromPrevious is true.",
      },
      baseRevision: {
        type: "integer",
        minimum: 0,
        description: "Expected latest revision for optimistic concurrency.",
      },
    },
  },
  annotations: { readOnlyHint: true },
  _meta: {
    ui: {
      resourceUri: ARTIFACTS_PREVIEW_URI,
    },
  },
} as const;

const UI_ONLY_META = {
  ui: {
    visibility: ["app"],
  },
} as const;

export const ARTIFACTS_UI_TOOLS = [
  {
    name: "artifact_list",
    description:
      "List interactive Artifacts for this session or operator library.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        scope: { type: "string", enum: ["session", "all"] },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "artifact_get",
    description:
      "Fetch one Artifact's revisions, source files, and compiled offline preview HTML.",
    inputSchema: {
      type: "object",
      required: ["key"],
      additionalProperties: false,
      properties: {
        key: { type: "string" },
        revision: { type: "integer", minimum: 1 },
        sessionId: { type: "string" },
        includeHtml: { type: "boolean" },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "artifact_delete",
    description: "Delete one Artifact and its stored JSON records.",
    inputSchema: {
      type: "object",
      required: ["key"],
      additionalProperties: false,
      properties: {
        key: { type: "string" },
      },
    },
    annotations: { destructiveHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "artifact_export",
    description:
      "Export one Artifact revision as offline HTML, CDN HTML, or raw source/ZIP.",
    inputSchema: {
      type: "object",
      required: ["key", "mode"],
      additionalProperties: false,
      properties: {
        key: { type: "string" },
        revision: { type: "integer", minimum: 1 },
        sessionId: { type: "string" },
        mode: {
          type: "string",
          enum: ["offline-html", "portable-html", "raw-source"],
        },
        includeStorage: { type: "boolean" },
        themeVariables: { type: "object" },
        themeMode: { type: "string", enum: ["light", "dark"] },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "storage_get",
    description:
      "Read one JSON value from an Artifact's opted-in storage bucket.",
    inputSchema: {
      type: "object",
      required: ["artifactKey", "key"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        key: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "storage_set",
    description:
      "Write one JSON value into an Artifact's opted-in storage bucket.",
    inputSchema: {
      type: "object",
      required: ["artifactKey", "key", "value"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        key: { type: "string" },
        value: {},
      },
    },
    annotations: { readOnlyHint: false },
    _meta: UI_ONLY_META,
  },
  {
    name: "storage_delete",
    description: "Delete one key from an Artifact's opted-in storage bucket.",
    inputSchema: {
      type: "object",
      required: ["artifactKey", "key"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        key: { type: "string" },
      },
    },
    annotations: { destructiveHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "storage_list",
    description: "List keys in an Artifact's opted-in storage bucket.",
    inputSchema: {
      type: "object",
      required: ["artifactKey"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        prefix: { type: "string" },
        sessionId: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "comment_list",
    description: "List pinned comments for an Artifact revision.",
    inputSchema: {
      type: "object",
      required: ["artifactKey"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        revision: { type: "integer", minimum: 1 },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "comment_add",
    description:
      "Add one pinned comment onto an Artifact element or coordinate.",
    inputSchema: {
      type: "object",
      required: ["artifactKey", "revision", "anchor", "body"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        revision: { type: "integer", minimum: 1 },
        anchor: {
          type: "object",
          required: ["xPct", "yPct"],
          additionalProperties: false,
          properties: {
            selector: { type: "string" },
            quote: { type: "string" },
            tagName: { type: "string" },
            xPct: { type: "number" },
            yPct: { type: "number" },
          },
        },
        body: { type: "string" },
      },
    },
    _meta: UI_ONLY_META,
  },
  {
    name: "comment_update",
    description: "Update a pinned comment's body or status.",
    inputSchema: {
      type: "object",
      required: ["artifactKey", "commentId"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        commentId: { type: "string" },
        body: { type: "string" },
        status: { type: "string", enum: ["open", "sent", "resolved"] },
      },
    },
    _meta: UI_ONLY_META,
  },
  {
    name: "comment_delete",
    description: "Delete one pinned comment from an Artifact.",
    inputSchema: {
      type: "object",
      required: ["artifactKey", "commentId"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        commentId: { type: "string" },
      },
    },
    annotations: { destructiveHint: true },
    _meta: UI_ONLY_META,
  },
  {
    name: "comment_mark_sent",
    description: "Mark open pinned comments on a revision as sent.",
    inputSchema: {
      type: "object",
      required: ["artifactKey", "revision"],
      additionalProperties: false,
      properties: {
        artifactKey: { type: "string" },
        revision: { type: "integer", minimum: 1 },
        commentIds: { type: "array", items: { type: "string" } },
      },
    },
    _meta: UI_ONLY_META,
  },
] as const;

export const ARTIFACTS_AUTO_APPROVE_TOOLS = [
  "storage_set",
  "storage_delete",
  "comment_add",
  "comment_update",
  "comment_delete",
  "comment_mark_sent",
] as const;

const PREVIEW_SHELL_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
:root {
  color-scheme: light dark;
  --ui-bg: var(--aify-bg-page, var(--background, #ffffff));
  --ui-fg: var(--aify-text-primary, var(--foreground, #111827));
  --ui-muted: var(--aify-bg-muted, var(--muted, #f3f4f6));
  --ui-muted-fg: var(--aify-text-muted, var(--muted-foreground, #6b7280));
  --ui-border: var(--aify-border, var(--border, #e5e7eb));
  --ui-card: var(--aify-bg-card, var(--card, #ffffff));
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: var(--ui-bg); color: var(--ui-fg); font: 12px/1.4 ui-sans-serif, system-ui, sans-serif; overflow: hidden; }
.wrap { display: flex; flex-direction: column; width: 100%; height: 100%; }
[hidden] { display: none !important; }
.bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--ui-border); background: var(--ui-muted); flex-shrink: 0; flex-wrap: wrap; }
.group { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
button, .chk { font: inherit; color: var(--ui-fg); background: transparent; border: 1px solid transparent; border-radius: 6px; padding: 3px 8px; cursor: pointer; }
button:hover { background: var(--ui-card); border-color: var(--ui-border); }
button[data-active="true"] { background: var(--ui-card); border-color: var(--ui-border); font-weight: 600; }
.chk { display: inline-flex; align-items: center; gap: 4px; color: var(--ui-muted-fg); cursor: pointer; }
.stage { position: relative; flex: 1; min-height: 0; width: 100%; }
iframe { width: 100%; height: 100%; border: 0; background: var(--ui-bg); display: block; }
pre { margin: 0; padding: 12px; width: 100%; height: 100%; overflow: auto; font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; background: var(--ui-bg); color: var(--ui-fg); }
.empty { padding: 20px; color: var(--ui-muted-fg); }
</style>
</head>
<body>
<div class="wrap">
  <div class="bar">
    <div class="group" id="revs"></div>
    <div class="group">
      <button type="button" id="btn-preview" data-active="true">Preview</button>
      <button type="button" id="btn-source">Source</button>
      <button type="button" id="btn-comment">Comment</button>
      <label class="chk" id="chk-storage-wrap" hidden><input type="checkbox" id="chk-storage" /> Data</label>
      <button type="button" id="btn-export-html">Export .html</button>
      <button type="button" id="btn-export-cdn" title="Lightweight HTML using CDN">CDN .html</button>
      <button type="button" id="btn-export-raw">Raw</button>
    </div>
  </div>
  <div id="comment-bar" hidden style="padding:6px 10px;border-bottom:1px solid var(--ui-border);background:var(--ui-card);display:flex;flex-direction:column;gap:6px;flex-shrink:0;">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
      <span id="comment-hint" style="color:var(--ui-muted-fg);">Click any element in the preview to drop a pin.</span>
      <button type="button" id="btn-send-comments" hidden>Send to chat</button>
    </div>
    <div id="comment-form" hidden style="display:flex;gap:6px;align-items:center;">
      <input id="comment-input" placeholder="Describe what to change here..." style="flex:1;min-width:0;font:inherit;color:var(--ui-fg);background:var(--ui-bg);border:1px solid var(--ui-border);border-radius:6px;padding:4px 8px;" />
      <button type="button" id="btn-add-pin">Add pin</button>
      <button type="button" id="btn-cancel-pin">Cancel</button>
    </div>
    <div id="comment-list" style="display:flex;flex-direction:column;gap:4px;max-height:110px;overflow:auto;"></div>
  </div>
  <div class="stage" id="stage"><div class="empty">Loading artifact…</div></div>
</div>
<script>
(function () {
  let nextId = 1;
  const pending = new Map();
  let hostContext = null;
  let currentKey = null;
  let currentRev = null;
  let currentDetail = null;
  let mode = "preview";
  let innerFrame = null;
  let commentMode = false;
  let pendingAnchor = null;
  let revisionComments = [];
  let openFeedbackMessage = "";
  let openCommentIds = [];

  const callTool = (name, args) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    parent.postMessage({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }, "*");
  });
  const unwrap = (res) => {
    if (res && res.isError) throw new Error((res.content && res.content[0] && res.content[0].text) || "Tool error");
    if (res && res.structuredContent !== undefined) return res.structuredContent;
    const text = res && res.content && res.content[0] && res.content[0].text;
    return typeof text === "string" ? JSON.parse(text) : res;
  };
  const applyCtx = (ctx) => {
    hostContext = ctx || hostContext;
    if (!ctx) return;
    document.documentElement.classList.toggle("dark", ctx.theme === "dark");
    const vars = ctx.styles && ctx.styles.variables;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) {
        if (k.startsWith("--") && typeof v === "string") {
          document.documentElement.style.setProperty(k, v);
        }
      }
    }
    if (innerFrame && innerFrame.contentWindow) {
      innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { hostContext: ctx } }, "*");
    }
  };
  const callHost = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  });
  const downloadFile = async (out) => {
    if (window.parent !== window) {
      await callHost("ui/download-file", { filename: out.filename, mediaType: out.mediaType, encoding: out.encoding, content: out.content });
      return;
    }
    const blob = out.encoding === "base64"
      ? new Blob([Uint8Array.from(atob(out.content), (c) => c.charCodeAt(0))], { type: out.mediaType })
      : new Blob([out.content], { type: out.mediaType });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = out.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const resolvePreviewHtml = (html) => {
    if (!html) return "";
    const meta = document.querySelector('meta[name="aify-builtin-assets"]');
    let base = meta && meta.content ? meta.content : "";
    while (base.endsWith("/")) base = base.slice(0, -1);
    return base ? html.replaceAll("/api/plugin-sandbox/builtin-assets/@aify/artifacts", base) : html;
  };
  const renderStage = () => {
    const stage = document.getElementById("stage");
    document.getElementById("btn-preview").dataset.active = String(mode === "preview");
    document.getElementById("btn-source").dataset.active = String(mode === "source");
    if (!currentDetail) return;
    const rev = currentDetail.revisions.find((r) => r.revision === currentRev) || currentDetail.revisions.at(-1);
    const hasStorage = rev && Array.isArray(rev.capabilities) && rev.capabilities.includes("storage");
    document.getElementById("chk-storage-wrap").hidden = !hasStorage;

    const revsEl = document.getElementById("revs");
    revsEl.replaceChildren(...currentDetail.revisions.map((r) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "v" + r.revision;
      btn.dataset.active = String(r.revision === (rev && rev.revision));
      btn.onclick = () => loadArtifact(currentKey, r.revision);
      return btn;
    }));

    if (mode === "source") {
      innerFrame = null;
      const pre = document.createElement("pre");
      const entry = (currentDetail.files || []).find((f) => f.path === (rev && rev.entryPath)) || (currentDetail.files || [])[0];
      pre.textContent = entry ? entry.content : "";
      stage.replaceChildren(pre);
      return;
    }

    const iframe = document.createElement("iframe");
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.title = currentDetail.title || currentKey;
    iframe.srcdoc = resolvePreviewHtml(currentDetail.previewHtml || "");
    innerFrame = iframe;
    stage.replaceChildren(iframe);
  };
  const syncPinsToInner = () => {
    if (!innerFrame || !innerFrame.contentWindow) return;
    innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", method: "aify/comments/set-mode", params: { active: commentMode && mode === "preview" } }, "*");
    innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", method: "aify/comments/sync", params: { comments: revisionComments } }, "*");
  };
  const renderComments = () => {
    const bar = document.getElementById("comment-bar");
    const btnComment = document.getElementById("btn-comment");
    const sendBtn = document.getElementById("btn-send-comments");
    const form = document.getElementById("comment-form");
    const listEl = document.getElementById("comment-list");
    const openCount = revisionComments.filter((c) => c.status === "open").length;
    btnComment.dataset.active = String(commentMode);
    btnComment.textContent = openCount > 0 ? "Comment (" + openCount + ")" : "Comment";
    bar.hidden = !commentMode && revisionComments.length === 0;
    sendBtn.hidden = openCount === 0;
    sendBtn.textContent = "Send to chat (" + openCount + ")";
    form.hidden = !pendingAnchor;
    listEl.replaceChildren(...revisionComments.map((c) => {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 6px;border:1px solid var(--ui-border);border-radius:6px;";
      const txt = document.createElement("span");
      txt.textContent = "#" + c.number + " [" + c.status + "] " + c.body;
      const actions = document.createElement("span");
      actions.style.cssText = "display:flex;gap:4px;";
      if (c.status !== "resolved") {
        const resBtn = document.createElement("button");
        resBtn.type = "button";
        resBtn.textContent = "Resolve";
        resBtn.onclick = async () => {
          await callTool("comment_update", { artifactKey: currentKey, commentId: c.id, status: "resolved" });
          await loadComments();
        };
        actions.appendChild(resBtn);
      }
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.textContent = "Remove";
      delBtn.onclick = async () => {
        await callTool("comment_delete", { artifactKey: currentKey, commentId: c.id });
        await loadComments();
      };
      actions.appendChild(delBtn);
      row.append(txt, actions);
      return row;
    }));
    syncPinsToInner();
  };
  const loadComments = async () => {
    if (!currentKey || !currentRev) {
      revisionComments = [];
      openFeedbackMessage = "";
      openCommentIds = [];
      renderComments();
      return;
    }
    try {
      const res = unwrap(await callTool("comment_list", { artifactKey: currentKey, revision: currentRev }));
      revisionComments = Array.isArray(res.comments) ? res.comments : [];
      openFeedbackMessage = typeof res.openFeedbackMessage === "string" ? res.openFeedbackMessage : "";
      openCommentIds = Array.isArray(res.openIds) ? res.openIds : [];
    } catch {
      revisionComments = [];
      openFeedbackMessage = "";
      openCommentIds = [];
    }
    renderComments();
  };
  const loadArtifact = async (key, revision) => {
    try {
      const detail = unwrap(await callTool("artifact_get", { key, ...(revision ? { revision } : {}), includeHtml: true }));
      currentKey = detail.key;
      currentRev = detail.activeRevision;
      currentDetail = detail;
      pendingAnchor = null;
      renderStage();
      await loadComments();
    } catch (err) {
      const div = document.createElement("div");
      div.className = "empty";
      div.textContent = String(err && err.message || err);
      document.getElementById("stage").replaceChildren(div);
    }
  };
  document.getElementById("btn-preview").onclick = () => { mode = "preview"; renderStage(); renderComments(); };
  document.getElementById("btn-source").onclick = () => { mode = "source"; commentMode = false; pendingAnchor = null; renderStage(); renderComments(); };
  document.getElementById("btn-comment").onclick = () => {
    if (mode !== "preview") { mode = "preview"; renderStage(); }
    commentMode = !commentMode;
    if (!commentMode) pendingAnchor = null;
    renderComments();
  };
  document.getElementById("btn-cancel-pin").onclick = () => { pendingAnchor = null; renderComments(); };
  const submitPin = async () => {
    if (!currentKey || !currentRev || !pendingAnchor) return;
    const inputEl = document.getElementById("comment-input");
    const body = inputEl.value.trim();
    if (!body) return;
    await callTool("comment_add", { artifactKey: currentKey, revision: currentRev, anchor: pendingAnchor, body });
    inputEl.value = "";
    pendingAnchor = null;
    await loadComments();
  };
  document.getElementById("btn-add-pin").onclick = () => { void submitPin(); };
  document.getElementById("comment-input").addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    void submitPin();
  });
  document.getElementById("btn-send-comments").onclick = async () => {
    if (!currentKey || !currentRev || !openFeedbackMessage) return;
    await callHost("ui/message", { content: [{ type: "text", text: openFeedbackMessage }] });
    await callTool("comment_mark_sent", { artifactKey: currentKey, revision: currentRev, commentIds: openCommentIds });
    commentMode = false;
    await loadComments();
  };
  document.getElementById("btn-export-html").onclick = async () => {
    if (!currentKey) return;
    const includeStorage = document.getElementById("chk-storage").checked;
    const out = unwrap(await callTool("artifact_export", { key: currentKey, revision: currentRev, mode: "offline-html", includeStorage, themeMode: hostContext && hostContext.theme === "dark" ? "dark" : "light", themeVariables: (hostContext && hostContext.styles && hostContext.styles.variables) || {} }));
    downloadFile(out);
  };
  document.getElementById("btn-export-cdn").onclick = async () => {
    if (!currentKey) return;
    const includeStorage = document.getElementById("chk-storage").checked;
    const out = unwrap(await callTool("artifact_export", { key: currentKey, revision: currentRev, mode: "portable-html", includeStorage, themeMode: hostContext && hostContext.theme === "dark" ? "dark" : "light", themeVariables: (hostContext && hostContext.styles && hostContext.styles.variables) || {} }));
    downloadFile(out);
  };
  document.getElementById("btn-export-raw").onclick = async () => {
    if (!currentKey) return;
    const out = unwrap(await callTool("artifact_export", { key: currentKey, revision: currentRev, mode: "raw-source" }));
    downloadFile(out);
  };
  window.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;
    if (innerFrame && event.source === innerFrame.contentWindow) {
      if (msg.method === "ui/initialize") {
        innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2026-01-26", hostContext } }, "*");
        setTimeout(syncPinsToInner, 0);
        return;
      }
      if (msg.method === "aify/comments/picked") {
        pendingAnchor = msg.params && msg.params.anchor ? msg.params.anchor : null;
        renderComments();
        const inputEl = document.getElementById("comment-input");
        if (inputEl) inputEl.focus();
        return;
      }
      if (msg.method === "aify/comments/select") {
        commentMode = true;
        renderComments();
        return;
      }
      if (msg.method === "tools/call") {
        const name = msg.params && msg.params.name;
        if (typeof name === "string" && name.startsWith("storage_")) {
          callTool(name, msg.params.arguments || {}).then(
            (result) => innerFrame && innerFrame.contentWindow && innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, result }, "*"),
            (error) => innerFrame && innerFrame.contentWindow && innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(error.message || error) } }, "*")
          );
        }
        return;
      }
      if (msg.method === "ui/update-model-context") {
        callHost("ui/update-model-context", msg.params || {}).then(
          (result) => innerFrame && innerFrame.contentWindow && innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, result }, "*"),
          (error) => innerFrame && innerFrame.contentWindow && innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(error.message || error) } }, "*")
        );
        return;
      }
      if (msg.method === "ui/ai-complete") {
        const rev = currentDetail && (currentDetail.revisions.find((r) => r.revision === currentRev) || currentDetail.revisions.at(-1));
        const aiAllowed = rev && Array.isArray(rev.capabilities) && rev.capabilities.includes("ai");
        if (!aiAllowed) {
          innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: 'Artifact does not declare the "ai" capability.' } }, "*");
          return;
        }
        callHost("ui/ai-complete", { ...(msg.params || {}), artifactKey: currentKey }).then(
          (result) => innerFrame && innerFrame.contentWindow && innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, result }, "*"),
          (error) => innerFrame && innerFrame.contentWindow && innerFrame.contentWindow.postMessage({ jsonrpc: "2.0", id: msg.id, error: { code: -32001, message: String(error.message || error) } }, "*")
        );
        return;
      }
      if (msg.method === "ui/notifications/size-changed") {
        parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: Math.min(520, (msg.params.height || 320) + 42) } }, "*");
      }
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const waiter = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message || "Bridge error"));
      else waiter.resolve(msg.result);
      return;
    }
    if (msg.method === "ui/notifications/host-context-changed") {
      applyCtx(msg.params && msg.params.hostContext);
    } else if (msg.method === "ui/notifications/tool-result") {
      const sc = msg.params && msg.params.result && msg.params.result.structuredContent;
      const key = (sc && sc.artifactKey) || (msg.params && msg.params.toolInput && msg.params.toolInput.key);
      const rev = sc && sc.revision;
      if (key) loadArtifact(key, rev);
    }
  });
  const initId = nextId++;
  pending.set(initId, {
    resolve: (res) => {
      applyCtx(res && res.hostContext);
      parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    },
    reject: () => {}
  });
  parent.postMessage({ jsonrpc: "2.0", id: initId, method: "ui/initialize", params: { protocolVersion: "2026-01-26" } }, "*");
})();
</script>
</body>
</html>`;

export interface ArtifactsMcpTransportOptions {
  readonly context: GenericPluginSessionContext;
  readonly store: ArtifactsPluginStore;
  readonly assetBaseUrl?: string;
}

function okStructured(text: string, data: unknown) {
  return {
    content: [{ type: "text", text }],
    structuredContent: data,
  };
}

function errResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
  };
}

/**
 * In-process MCP transport implementing `@aify/artifacts` tools and
 * `ui://aify-artifacts/preview` resource over JSON-RPC 2.0.
 */
export function createArtifactsMcpTransport(
  options: ArtifactsMcpTransportOptions
): MCPTransport {
  const { context, store } = options;
  const manifest = loadArtifactRuntimeManifest();
  const formats = createDefaultArtifactFormatRegistry(manifest);
  const assetBaseUrl = options.assetBaseUrl ?? ARTIFACTS_BUILTIN_ASSET_BASE;

  let closed = false;
  const transport: MCPTransport = {
    start(): Promise<void> {
      closed = false;
      return Promise.resolve();
    },
    close(): Promise<void> {
      closed = true;
      transport.onclose?.();
      return Promise.resolve();
    },
    send(message): Promise<void> {
      if (closed || !("method" in message)) {
        return Promise.resolve();
      }
      const id = "id" in message ? message.id : undefined;
      const params =
        "params" in message &&
        message.params &&
        typeof message.params === "object"
          ? (message.params as Record<string, unknown>)
          : {};

      const reply = (result: unknown) => {
        if (id === undefined) {
          return;
        }
        queueMicrotask(() => {
          transport.onmessage?.({
            jsonrpc: "2.0",
            id,
            result: result as Record<string, unknown>,
          });
        });
      };

      const replyError = (code: number, msg: string) => {
        if (id === undefined) {
          return;
        }
        queueMicrotask(() => {
          transport.onmessage?.({
            jsonrpc: "2.0",
            id,
            error: { code, message: msg },
          });
        });
      };

      switch (message.method) {
        case "initialize": {
          reply({
            protocolVersion:
              typeof params.protocolVersion === "string"
                ? params.protocolVersion
                : "2025-11-25",
            capabilities: {
              tools: {},
              resources: {},
            },
            serverInfo: {
              name: "aify-artifacts",
              version: "1.0.0",
            },
          });
          return Promise.resolve();
        }
        case "notifications/initialized": {
          return Promise.resolve();
        }
        case "tools/list": {
          reply({
            tools: [PRESENT_ARTIFACT_TOOL_DEF, ...ARTIFACTS_UI_TOOLS],
          });
          return Promise.resolve();
        }
        case "resources/list": {
          reply({
            resources: [
              {
                uri: ARTIFACTS_PREVIEW_URI,
                name: "Artifact Preview",
                mimeType: "text/html",
              },
            ],
          });
          return Promise.resolve();
        }
        case "resources/read": {
          const uri = typeof params.uri === "string" ? params.uri : "";
          if (!uri.startsWith(ARTIFACTS_PREVIEW_URI)) {
            replyError(-32_002, `Unknown resource URI: ${uri}`);
            return Promise.resolve();
          }
          reply({
            contents: [
              {
                uri,
                mimeType: "text/html",
                text: PREVIEW_SHELL_HTML,
              },
            ],
          });
          return Promise.resolve();
        }
        case "tools/call": {
          const name = typeof params.name === "string" ? params.name : "";
          const args =
            params.arguments && typeof params.arguments === "object"
              ? (params.arguments as Record<string, unknown>)
              : {};
          try {
            const result = handleToolCall({
              name,
              args,
              context,
              store,
              formats,
              manifest,
              assetBaseUrl,
            });
            reply(result);
          } catch (error) {
            reply(
              errResult(error instanceof Error ? error.message : String(error))
            );
          }
          return Promise.resolve();
        }
        default: {
          replyError(-32_601, `Method not found: ${message.method}`);
          return Promise.resolve();
        }
      }
    },
  };

  return transport;
}

function resolveAllowedTargetSessionId(
  context: GenericPluginSessionContext,
  rawSessionId: unknown
): string | undefined {
  if (typeof rawSessionId !== "string" || rawSessionId.length === 0) {
    return undefined;
  }
  if (context.sessionId === "standalone-page") {
    return rawSessionId;
  }
  if (
    rawSessionId === context.sessionId ||
    context.ancestorSessionIds.includes(rawSessionId)
  ) {
    return rawSessionId;
  }
  throw new Error("Access to another session's Artifacts is not allowed.");
}

function handleToolCall(input: {
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly context: GenericPluginSessionContext;
  readonly store: ArtifactsPluginStore;
  readonly formats: ReturnType<typeof createDefaultArtifactFormatRegistry>;
  readonly manifest: ReturnType<typeof loadArtifactRuntimeManifest>;
  readonly assetBaseUrl: string;
}) {
  const { name, args, context, store, formats, manifest, assetBaseUrl } = input;
  const { sessionId } = context;
  const ancestors = context.ancestorSessionIds;

  switch (name) {
    case "present_artifact": {
      const key = typeof args.key === "string" ? args.key : "";
      const title = typeof args.title === "string" ? args.title : "";
      const rawFormat = typeof args.format === "string" ? args.format : "react";
      const formatDef = formats.get(rawFormat);
      if (!formatDef) {
        return errResult(`Unsupported Artifact format "${rawFormat}".`);
      }

      const files: { path: string; content: string }[] = [];
      if (Array.isArray(args.files)) {
        for (const item of args.files) {
          if (
            item &&
            typeof item === "object" &&
            typeof (item as { path?: unknown }).path === "string" &&
            typeof (item as { content?: unknown }).content === "string"
          ) {
            files.push({
              path: (item as { path: string }).path,
              content: (item as { content: string }).content,
            });
          }
        }
      } else if (typeof args.code === "string") {
        files.push({
          path:
            typeof args.entryPath === "string"
              ? args.entryPath
              : formatDef.defaultEntryPath,
          content: args.code,
        });
      }

      const capabilities = Array.isArray(args.capabilities)
        ? args.capabilities.filter(
            (c): c is ArtifactCapability =>
              c === ARTIFACT_CAPABILITY_STORAGE || c === ARTIFACT_CAPABILITY_AI
          )
        : undefined;

      const { record, revision } = store.present({
        sessionId,
        ancestorSessionIds: ancestors,
        key,
        title,
        format: formatDef.id,
        runtimeVersion: formatDef.runtimeVersion,
        defaultEntryPath: formatDef.defaultEntryPath,
        files,
        ...(typeof args.entryPath === "string"
          ? { entryPath: args.entryPath }
          : {}),
        ...(typeof args.description === "string"
          ? { description: args.description }
          : {}),
        ...(capabilities === undefined ? {} : { capabilities }),
        ...(args.carryFromPrevious === true ? { carryFromPrevious: true } : {}),
        ...(Array.isArray(args.removePaths)
          ? {
              removePaths: args.removePaths.filter(
                (p): p is string => typeof p === "string"
              ),
            }
          : {}),
        ...(typeof args.baseRevision === "number"
          ? { baseRevision: args.baseRevision }
          : {}),
      });

      const payload = {
        artifactKey: record.key,
        title: record.title,
        revision: revision.revision,
        format: revision.format,
        runtimeVersion: revision.runtimeVersion,
        capabilities: revision.capabilities,
      };
      return okStructured(
        `Presented interactive Artifact "${record.key}" (v${revision.revision}, ${revision.format}/${revision.runtimeVersion}).`,
        payload
      );
    }

    case "artifact_list": {
      const scope = args.scope === "all" ? "all" : "session";
      if (scope === "all" && sessionId !== "standalone-page") {
        return errResult(
          "Cross-session Artifact listing is only allowed in the Artifacts Library page."
        );
      }
      const items =
        scope === "all"
          ? store.listAll()
          : store.listForSession(sessionId, ancestors);
      const summaries = items.map((record) => {
        const latest = record.revisions.at(-1);
        return {
          id: record.id,
          sessionId: record.sessionId,
          key: record.key,
          title: record.title,
          latestRevision: record.latestRevision,
          format: latest?.format ?? "react",
          runtimeVersion:
            latest?.runtimeVersion ?? manifest.reactRuntimeVersion,
          capabilities: latest?.capabilities ?? [],
          updatedAt: record.updatedAt,
        };
      });
      return okStructured(JSON.stringify({ items: summaries }), {
        items: summaries,
      });
    }

    case "artifact_get": {
      const key = typeof args.key === "string" ? args.key : "";
      const targetSessionId = resolveAllowedTargetSessionId(
        context,
        args.sessionId
      );
      const found = store.get({
        sessionId,
        ancestorSessionIds: ancestors,
        key,
        targetSessionId,
      });
      if (!found) {
        return errResult(`Artifact "${key}" was not found.`);
      }
      const requestedRev =
        typeof args.revision === "number" ? args.revision : undefined;
      const rev =
        requestedRev !== undefined
          ? found.record.revisions.find((r) => r.revision === requestedRev)
          : found.record.revisions.at(-1);
      if (!rev) {
        return errResult(
          `Artifact "${key}" revision v${String(requestedRev)} was not found.`
        );
      }
      const files = store.readRevisionFiles(rev);
      const previewHtml =
        args.includeHtml === false
          ? undefined
          : buildArtifactRuntimeHtml({
              artifactKey: found.record.key,
              revision: rev,
              files,
              manifest,
              assetBaseUrl,
            });
      const detail = {
        id: found.record.id,
        sessionId: found.record.sessionId,
        key: found.record.key,
        title: found.record.title,
        activeRevision: rev.revision,
        latestRevision: found.record.latestRevision,
        revisions: found.record.revisions,
        files,
        ...(previewHtml === undefined ? {} : { previewHtml }),
      };
      return okStructured(JSON.stringify(detail), detail);
    }

    case "artifact_delete": {
      const key = typeof args.key === "string" ? args.key : "";
      const deleted = store.delete({
        sessionId,
        ancestorSessionIds: ancestors,
        key,
      });
      return deleted
        ? okStructured(`Deleted Artifact "${key}".`, { ok: true, key })
        : errResult(`Artifact "${key}" was not found.`);
    }

    case "artifact_export": {
      const key = typeof args.key === "string" ? args.key : "";
      const mode =
        args.mode === "raw-source"
          ? "raw-source"
          : args.mode === "portable-html"
            ? "portable-html"
            : "offline-html";
      const targetSessionId = resolveAllowedTargetSessionId(
        context,
        args.sessionId
      );
      const found = store.get({
        sessionId,
        ancestorSessionIds: ancestors,
        key,
        targetSessionId,
      });
      if (!found) {
        return errResult(`Artifact "${key}" was not found.`);
      }
      const requestedRev =
        typeof args.revision === "number" ? args.revision : undefined;
      const rev =
        requestedRev !== undefined
          ? found.record.revisions.find((r) => r.revision === requestedRev)
          : found.record.revisions.at(-1);
      if (!rev) {
        return errResult(
          `Artifact "${key}" revision v${String(requestedRev)} was not found.`
        );
      }
      const files = store.readRevisionFiles(rev);
      const storageSnapshot =
        args.includeStorage === true &&
        rev.capabilities.includes(ARTIFACT_CAPABILITY_STORAGE)
          ? store.storageList({
              sessionId,
              ancestorSessionIds: ancestors,
              artifactKey: key,
              targetSessionId,
            }).records
          : undefined;
      const exported = exportArtifactRevision({
        artifactKey: found.record.key,
        title: found.record.title,
        revision: rev,
        files,
        mode,
        ...(storageSnapshot === undefined ? {} : { storageSnapshot }),
        ...(args.themeVariables && typeof args.themeVariables === "object"
          ? { themeVariables: args.themeVariables as Record<string, string> }
          : {}),
        ...(args.themeMode === "dark" || args.themeMode === "light"
          ? { themeMode: args.themeMode }
          : {}),
        manifest,
      });
      return okStructured(JSON.stringify(exported), exported);
    }

    case "storage_get": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const key = typeof args.key === "string" ? args.key : "";
      const res = store.storageGet({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        key,
      });
      return okStructured(JSON.stringify(res), res);
    }

    case "storage_set": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const key = typeof args.key === "string" ? args.key : "";
      const res = store.storageSet({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        key,
        value: args.value,
      });
      return okStructured(JSON.stringify(res), res);
    }

    case "storage_delete": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const key = typeof args.key === "string" ? args.key : "";
      const res = store.storageDelete({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        key,
      });
      return okStructured(JSON.stringify(res), res);
    }

    case "storage_list": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const prefix = typeof args.prefix === "string" ? args.prefix : undefined;
      const targetSessionId = resolveAllowedTargetSessionId(
        context,
        args.sessionId
      );
      const res = store.storageList({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        prefix,
        targetSessionId,
      });
      return okStructured(JSON.stringify(res), res);
    }

    case "comment_list": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const revision =
        typeof args.revision === "number" ? args.revision : undefined;
      const { record, comments } = store.commentListWithRecord({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        ...(revision === undefined ? {} : { revision }),
      });
      const openComments = comments.filter((c) => c.status === "open");
      const openIds = openComments.map((c) => c.id);
      const openFeedbackMessage =
        record && openComments.length > 0
          ? formatArtifactPinFeedbackMessage({
              title: record.title,
              artifactKey: record.key,
              revision: revision ?? openComments[0]!.revision,
              comments: openComments,
            })
          : "";
      const res = { comments, openIds, openFeedbackMessage };
      return okStructured(JSON.stringify(res), res);
    }

    case "comment_add": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const revision = typeof args.revision === "number" ? args.revision : 1;
      const anchor =
        args.anchor && typeof args.anchor === "object"
          ? (args.anchor as ArtifactCommentAnchor)
          : { xPct: 50, yPct: 50 };
      const body = typeof args.body === "string" ? args.body : "";
      const comment = store.commentAdd({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        revision,
        anchor,
        body,
      });
      return okStructured(JSON.stringify({ comment }), { comment });
    }

    case "comment_update": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const commentId =
        typeof args.commentId === "string" ? args.commentId : "";
      const body = typeof args.body === "string" ? args.body : undefined;
      const status =
        args.status === "open" ||
        args.status === "sent" ||
        args.status === "resolved"
          ? args.status
          : undefined;
      const comment = store.commentUpdate({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        commentId,
        ...(body === undefined ? {} : { body }),
        ...(status === undefined ? {} : { status }),
      });
      return okStructured(JSON.stringify({ comment }), { comment });
    }

    case "comment_delete": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const commentId =
        typeof args.commentId === "string" ? args.commentId : "";
      const res = store.commentDelete({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        commentId,
      });
      return okStructured(JSON.stringify(res), res);
    }

    case "comment_mark_sent": {
      const artifactKey =
        typeof args.artifactKey === "string" ? args.artifactKey : "";
      const revision = typeof args.revision === "number" ? args.revision : 1;
      const commentIds = Array.isArray(args.commentIds)
        ? args.commentIds.filter((id): id is string => typeof id === "string")
        : undefined;
      const { record, sent } = store.commentMarkSent({
        sessionId,
        ancestorSessionIds: ancestors,
        artifactKey,
        revision,
        ...(commentIds === undefined ? {} : { commentIds }),
      });
      const message =
        sent.length > 0
          ? formatArtifactPinFeedbackMessage({
              title: record.title,
              artifactKey: record.key,
              revision,
              comments: sent,
            })
          : "";
      const res = { count: sent.length, comments: sent, message };
      return okStructured(JSON.stringify(res), res);
    }

    default: {
      return errResult(`Unknown tool "${name}".`);
    }
  }
}
