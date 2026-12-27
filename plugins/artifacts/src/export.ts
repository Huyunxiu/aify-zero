import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { transform as sucraseTransform } from "sucrase";

import {
  ARTIFACTS_ASSETS_ROOT,
  loadArtifactRuntimeManifest,
} from "./format-registry";
import type { ArtifactRuntimeManifest } from "./format-registry";
import { DEFAULT_THEME_BRIDGE_CSS, escapeJsonForScript } from "./runtime-html";
import type { ArtifactStoredRevision } from "./store";

export interface ExportedArtifactFile {
  readonly filename: string;
  readonly mediaType: string;
  readonly encoding: "utf-8" | "base64";
  readonly content: string;
}

function requireManifestVersion(
  manifest: ArtifactRuntimeManifest,
  key: string
): string {
  const version = manifest.versions[key];
  if (!version) {
    throw new Error(
      `Artifact runtime manifest is missing version for "${key}".`
    );
  }
  return version;
}

function crc32(buffer: Buffer): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xed_b8_83_20 : 0);
    }
  }
  const signed = crc ^ 0xff_ff_ff_ff;
  return signed < 0 ? signed + 0x1_00_00_00_00 : signed;
}

/** Build an uncompressed (store-mode) ZIP archive in pure TypeScript with zero extra deps. */
export function buildZipBuffer(
  files: readonly { path: string; content: string }[]
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.path, "utf-8");
    const dataBuf = Buffer.from(file.content, "utf-8");
    const sum = crc32(dataBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04_03_4b_50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x08_00, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02_01_4b_50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x08_00, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    locals.push(local, dataBuf);
    centrals.push(central);
    offset += local.length + dataBuf.length;
  }

  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06_05_4b_50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, ...centrals, eocd]);
}

function buildPortableImportMap(
  manifest: ArtifactRuntimeManifest
): Record<string, string> {
  const reactVer = requireManifestVersion(manifest, "react");
  const reactDomVer = requireManifestVersion(manifest, "reactDom");
  const imports: Record<string, string> = {
    react: `https://esm.sh/react@${reactVer}`,
    "react/jsx-runtime": `https://esm.sh/react@${reactVer}/jsx-runtime`,
    "react-dom": `https://esm.sh/react-dom@${reactDomVer}`,
    "react-dom/client": `https://esm.sh/react-dom@${reactDomVer}/client`,
    "lucide-react": `https://esm.sh/lucide-react@${requireManifestVersion(manifest, "lucideReact")}?external=react`,
    recharts: `https://esm.sh/recharts@${requireManifestVersion(manifest, "recharts")}?external=react,react-dom`,
    d3: `https://esm.sh/d3@${requireManifestVersion(manifest, "d3")}`,
    three: `https://esm.sh/three@${requireManifestVersion(manifest, "three")}`,
    papaparse: `https://esm.sh/papaparse@${requireManifestVersion(manifest, "papaparse")}`,
  };
  const uiSdkVer = requireManifestVersion(manifest, "uiSdkReact");
  for (const spec of manifest.uiSdkReactSubpaths) {
    imports[spec] =
      `https://esm.sh/${spec}@${uiSdkVer}?external=react,react-dom`;
  }
  return imports;
}

const SAFE_CSS_VAR_NAME = /^--[a-zA-Z0-9_-]{1,80}$/u;
const UNSAFE_CSS_VALUE = /[{}<>;\r\n]|\/\*|\*\/|url\s*\(/iu;

function escapeHtmlText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sanitizeThemeVariables(
  raw: Readonly<Record<string, string>> | undefined
): string {
  if (!raw) {
    return "";
  }
  const lines: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (!SAFE_CSS_VAR_NAME.test(key) || typeof value !== "string") {
      continue;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 256 || UNSAFE_CSS_VALUE.test(trimmed)) {
      continue;
    }
    lines.push(`  ${key}: ${trimmed};`);
  }
  return lines.join("\n");
}

function escapeInlineScript(code: string): string {
  return code.replaceAll(/<\/script/giu, "<\\/script");
}

function escapeInlineStyle(css: string): string {
  return css.replaceAll(/<\/style/giu, "<\\/style");
}

function toJsDataUrl(code: string): string {
  return `data:text/javascript;base64,${Buffer.from(code, "utf-8").toString("base64")}`;
}

function collectBareSpecifiers(code: string): Set<string> {
  const found = new Set<string>();
  const pattern =
    /(?:(?:from|import)\s*|\bimport\s*\(\s*)["']([^"'./][^"']*)["']/gu;
  for (const [, spec] of code.matchAll(pattern)) {
    if (spec) {
      found.add(spec);
    }
  }
  return found;
}

function isContainedPath(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(rootDir, targetPath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function inlineAssetModuleTree(input: {
  readonly assetsRoot: string;
  readonly imports: Record<string, string>;
  readonly visitedRelativePaths: Set<string>;
  readonly specifier: string;
  readonly relPath: string;
}): void {
  if (Object.hasOwn(input.imports, input.specifier)) {
    return;
  }
  const absPath = path.resolve(input.assetsRoot, input.relPath);
  if (!isContainedPath(input.assetsRoot, absPath) || !existsSync(absPath)) {
    return;
  }
  input.visitedRelativePaths.add(input.relPath);
  const raw = readFileSync(absPath, "utf-8");
  const relDir = path.posix.dirname(input.relPath);
  const rewritten = raw.replaceAll(
    /((?:from|import)\s*|import\s*\(\s*)(?:"(\.[^"]+)"|'(\.[^']+)'|`(\.[^`$]+)`)/gu,
    (
      _match,
      prefix: string,
      dq: string | undefined,
      sq: string | undefined,
      bt: string | undefined
    ) => {
      const relSpec = dq ?? sq ?? bt ?? "";
      const targetRel = path.posix.normalize(path.posix.join(relDir, relSpec));
      const syntheticSpec = `@aify-chunk/${targetRel}`;
      if (!input.visitedRelativePaths.has(targetRel)) {
        inlineAssetModuleTree({
          assetsRoot: input.assetsRoot,
          imports: input.imports,
          visitedRelativePaths: input.visitedRelativePaths,
          specifier: syntheticSpec,
          relPath: targetRel,
        });
      }
      return `${prefix}${JSON.stringify(syntheticSpec)}`;
    }
  );
  input.imports[input.specifier] = toJsDataUrl(rewritten);
}

function buildOfflineImportMap(input: {
  readonly transpiledFiles: Readonly<Record<string, string>>;
  readonly manifest: ArtifactRuntimeManifest;
  readonly assetsRoot: string;
}): Record<string, string> {
  const imports: Record<string, string> = {};
  const neededSpecifiers = new Set<string>([
    "react",
    "react/jsx-runtime",
    "react-dom",
    "react-dom/client",
  ]);
  for (const code of Object.values(input.transpiledFiles)) {
    for (const spec of collectBareSpecifiers(code)) {
      if (Object.hasOwn(input.manifest.importMap, spec)) {
        neededSpecifiers.add(spec);
      }
    }
  }

  const visitedRelativePaths = new Set<string>();
  for (const spec of neededSpecifiers) {
    const relPath = input.manifest.importMap[spec];
    if (relPath) {
      inlineAssetModuleTree({
        assetsRoot: input.assetsRoot,
        imports,
        visitedRelativePaths,
        specifier: spec,
        relPath,
      });
    }
  }
  return imports;
}

function collectReferencedUiSdkWebComponents(
  html: string,
  componentNames: readonly string[]
): string[] {
  const tags = new Set<string>();
  for (const [match] of html.matchAll(/\bui-[a-z][a-z0-9-]*/giu)) {
    tags.add(match.toLowerCase());
  }
  const matched = new Set<string>();
  for (const tag of tags) {
    let best: string | undefined;
    for (const name of componentNames) {
      const singular = name.replace(/s$/u, "");
      if (
        (tag === `ui-${name}` ||
          tag.startsWith(`ui-${name}-`) ||
          tag === `ui-${singular}` ||
          tag.startsWith(`ui-${singular}-`)) &&
        name.length > (best?.length ?? 0)
      ) {
        best = name;
      }
    }
    if (best !== undefined) {
      matched.add(best);
    }
  }
  return [...matched].toSorted();
}

function inlineHtmlOfflineAssets(input: {
  readonly html: string;
  readonly manifest: ArtifactRuntimeManifest;
  readonly assetsRoot: string;
  readonly storageScript: string;
}): string {
  const uiSdkDir = path.resolve(input.assetsRoot, input.manifest.uiSdkWebDir);
  const webImports: Record<string, string> = {};
  const visitedRelativePaths = new Set<string>();
  let out = input.html;

  // Inline local @tailwindcss/browser if referenced by the HTML Artifact.
  out = out.replaceAll(
    /<script\b[^>]*\bsrc=["'][^"']*\/api\/plugin-sandbox\/builtin-assets\/@aify\/artifacts\/[^"']*tailwindcss-browser\.js["'][^>]*>\s*<\/script>/giu,
    (match) => {
      const twPath = path.resolve(
        input.assetsRoot,
        input.manifest.tailwindBrowserScript
      );
      if (!isContainedPath(input.assetsRoot, twPath) || !existsSync(twPath)) {
        return match;
      }
      return `<script>\n${escapeInlineScript(readFileSync(twPath, "utf-8"))}\n</script>`;
    }
  );

  out = out.replaceAll(
    /<script\b[^>]*\bsrc=["'][^"']*\/api\/plugin-sandbox\/builtin-assets\/@aify\/artifacts\/ui-sdk-web(?:@[^/"']+)?\/([^"']+)["'][^>]*>\s*<\/script>/giu,
    (match, relFile: string) => {
      if (relFile.includes("..") || relFile.includes("\\")) {
        return match;
      }
      const abs = path.resolve(uiSdkDir, relFile);
      if (!isContainedPath(uiSdkDir, abs) || !existsSync(abs)) {
        return match;
      }
      const isModule = /\btype=["']module["']/iu.test(match);
      let rawCode = readFileSync(abs, "utf-8");
      if (relFile === "web.js") {
        const listMatch = /`([a-z0-9.-]+)`\.split\(`\.`\)/u.exec(rawCode);
        const componentList = listMatch?.[1]?.split(".") ?? [];
        const usedComponents = collectReferencedUiSdkWebComponents(
          input.html,
          componentList
        );
        for (const comp of usedComponents) {
          inlineAssetModuleTree({
            assetsRoot: input.assetsRoot,
            imports: webImports,
            visitedRelativePaths,
            specifier: `@aify-web/${comp}.js`,
            relPath: path.posix.join(
              input.manifest.uiSdkWebDir,
              "web",
              `${comp}.js`
            ),
          });
        }
        rawCode = rawCode
          .replace(
            /new URL\(`\$\{u\}\.js`,t\)\.href/u,
            '"@aify-web/" + u + ".js"'
          )
          .replace(/n\(t\(import\.meta\.url\),/u, 'n("",');
      }
      const code = escapeInlineScript(rawCode);
      return isModule
        ? `<script type="module">\n${code}\n</script>`
        : `<script>\n${code}\n</script>`;
    }
  );
  out = out.replaceAll(
    /<link\b[^>]*\bhref=["'][^"']*\/api\/plugin-sandbox\/builtin-assets\/@aify\/artifacts\/ui-sdk-web(?:@[^/"']+)?\/([^"']+\.css)["'][^>]*\/?>/giu,
    (match, relFile: string) => {
      if (relFile.includes("..") || relFile.includes("\\")) {
        return match;
      }
      const abs = path.resolve(uiSdkDir, relFile);
      if (!isContainedPath(uiSdkDir, abs) || !existsSync(abs)) {
        return match;
      }
      return `<style>\n${escapeInlineStyle(readFileSync(abs, "utf-8"))}\n</style>`;
    }
  );

  const headInjections = [
    Object.keys(webImports).length > 0
      ? `<script type="importmap">${escapeJsonForScript({ imports: webImports })}</script>`
      : "",
    input.storageScript,
  ]
    .filter(Boolean)
    .join("\n");

  if (headInjections) {
    out = /<head\b[^>]*>/iu.test(out)
      ? out.replace(/<head\b[^>]*>/iu, (tag) => `${tag}\n${headInjections}`)
      : `${headInjections}\n${out}`;
  }
  return out;
}

function buildExportStorageBootstrap(input: {
  readonly artifactKey: string;
  readonly storageEnabled: boolean;
  readonly storageSnapshot?: Readonly<Record<string, unknown>>;
}): string {
  if (!input.storageEnabled) {
    return "";
  }
  const storageJson = escapeJsonForScript(input.storageSnapshot ?? {});
  return `<script>
(function () {
  const KEY = "aify-artifact-storage:" + ${JSON.stringify(input.artifactKey)};
  const SEED = ${storageJson};
  const load = () => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return { ...SEED };
  };
  const save = (data) => {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
  };
  window.aify = {
    storage: {
      async get(k) { const d = load(); return Object.hasOwn(d, k) ? d[k] : null; },
      async set(k, v) { const d = load(); d[k] = v; save(d); return { ok: true, key: k }; },
      async delete(k) { const d = load(); delete d[k]; save(d); return { ok: true }; },
      async list(prefix) { const d = load(); return Object.keys(d).filter((k) => !prefix || k.startsWith(prefix)).sort(); }
    }
  };
})();
</script>`;
}

/**
 * Export an Artifact revision as one of:
 * - `"offline-html"`: 100% offline self-contained single-file `.html` with server-transpiled
 *   React modules and inlined local runtime libraries (`data:` URL importmap), zero network calls.
 * - `"portable-html"`: lightweight single-file `.html` referencing pinned CDN libraries.
 * - `"raw-source"`: exact unmodified single file or store-mode `.zip` for multi-file bundles.
 */
export function exportArtifactRevision(input: {
  readonly artifactKey: string;
  readonly title: string;
  readonly revision: ArtifactStoredRevision;
  readonly files: readonly { path: string; content: string }[];
  readonly mode: "offline-html" | "portable-html" | "raw-source";
  readonly storageSnapshot?: Readonly<Record<string, unknown>>;
  readonly themeVariables?: Readonly<Record<string, string>>;
  readonly themeMode?: "light" | "dark";
  readonly manifest?: ArtifactRuntimeManifest;
  readonly assetsRoot?: string;
}): ExportedArtifactFile {
  const safeBase =
    input.artifactKey.replace(/[^a-z0-9._-]/giu, "-") || "artifact";

  if (input.mode === "raw-source") {
    if (input.files.length === 1) {
      const [only] = input.files;
      const ext = only!.path.split(".").pop()?.toLowerCase();
      const mediaType =
        ext === "html" || ext === "htm"
          ? "text/html; charset=utf-8"
          : "text/plain; charset=utf-8";
      return {
        filename: only!.path.split("/").pop() || `${safeBase}.txt`,
        mediaType,
        encoding: "utf-8",
        content: only!.content,
      };
    }
    const zip = buildZipBuffer(input.files);
    return {
      filename: `${safeBase}-v${input.revision.revision}.zip`,
      mediaType: "application/zip",
      encoding: "base64",
      content: zip.toString("base64"),
    };
  }

  const assetsRoot = input.assetsRoot ?? ARTIFACTS_ASSETS_ROOT;
  const manifest = input.manifest ?? loadArtifactRuntimeManifest(assetsRoot);
  const storageScript = buildExportStorageBootstrap({
    artifactKey: input.artifactKey,
    storageEnabled: input.revision.capabilities.includes("storage"),
    ...(input.storageSnapshot === undefined
      ? {}
      : { storageSnapshot: input.storageSnapshot }),
  });

  if (input.revision.format === "html" && input.files.length === 1) {
    const [only] = input.files;
    const content =
      input.mode === "offline-html"
        ? inlineHtmlOfflineAssets({
            html: only!.content,
            manifest,
            assetsRoot,
            storageScript,
          })
        : only!.content;
    return {
      filename: `${safeBase}.html`,
      mediaType: "text/html; charset=utf-8",
      encoding: "utf-8",
      content,
    };
  }

  const themeVars = sanitizeThemeVariables(input.themeVariables);
  const htmlClassAttr = input.themeMode === "dark" ? ' class="dark"' : "";

  if (input.mode === "offline-html") {
    const transpiledFiles: Record<string, string> = {};
    for (const file of input.files) {
      transpiledFiles[file.path] = sucraseTransform(file.content, {
        transforms: ["typescript", "jsx"],
        jsxRuntime: "automatic",
        production: true,
        filePath: file.path,
      }).code;
    }
    const imports = buildOfflineImportMap({
      transpiledFiles,
      manifest,
      assetsRoot,
    });
    const tailwindPath = path.resolve(
      assetsRoot,
      manifest.tailwindBrowserScript
    );
    const tailwindScript = existsSync(tailwindPath)
      ? `<script>\n${escapeInlineScript(readFileSync(tailwindPath, "utf-8"))}\n</script>`
      : "";
    const filesJson = escapeJsonForScript(transpiledFiles);

    const html = `<!doctype html>
<html lang="en"${htmlClassAttr}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtmlText(input.title)}</title>
<script type="importmap">${escapeJsonForScript({ imports })}</script>
${tailwindScript}
${DEFAULT_THEME_BRIDGE_CSS}
<style>
:root {
${themeVars}
  font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
}
</style>
${storageScript}
</head>
<body>
<div id="root"></div>
<script type="module">
import React from "react";
import { createRoot } from "react-dom/client";

const FILES = ${filesJson};
const ENTRY = ${JSON.stringify(input.revision.entryPath)};
const rootEl = document.getElementById("root");
const blobCache = new Map();
function resolveRelative(base, spec) {
  const parts = base.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const joined = parts.join("/");
  for (const c of [joined, joined + ".tsx", joined + ".ts", joined + ".jsx", joined + ".js"]) {
    if (Object.hasOwn(FILES, c)) return c;
  }
  return null;
}
function loadModule(filePath) {
  if (blobCache.has(filePath)) return blobCache.get(filePath);
  const code = FILES[filePath];
  const rewritten = code.replace(
    /((?:import|export)\\s+(?:[\\s\\S]*?\\s+from\\s+)?)["'](\\.[^"']+)["']/gu,
    (m, p, s) => {
      const t = resolveRelative(filePath, s);
      return t ? p + JSON.stringify(loadModule(t)) : m;
    }
  );
  const url = URL.createObjectURL(new Blob([rewritten], { type: "text/javascript" }));
  blobCache.set(filePath, url);
  return url;
}
const mod = await import(loadModule(ENTRY));
const Component = mod.default || mod.App;
createRoot(rootEl).render(React.createElement(Component));
</script>
</body>
</html>`;

    return {
      filename: `${safeBase}.html`,
      mediaType: "text/html; charset=utf-8",
      encoding: "utf-8",
      content: html,
    };
  }

  const imports = buildPortableImportMap(manifest);
  const tailwindVer = requireManifestVersion(manifest, "tailwindcssBrowser");
  const sucraseVer = requireManifestVersion(manifest, "sucrase");
  const filesJson = escapeJsonForScript(
    Object.fromEntries(input.files.map((f) => [f.path, f.content]))
  );

  const html = `<!doctype html>
<html lang="en"${htmlClassAttr}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtmlText(input.title)}</title>
<script type="importmap">${escapeJsonForScript({ imports })}</script>
<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@${tailwindVer}/dist/index.global.js"></script>
${DEFAULT_THEME_BRIDGE_CSS}
<style>
:root {
${themeVars}
  font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
}
</style>
${storageScript}
</head>
<body>
<div id="root"></div>
<script type="module">
import React from "react";
import { createRoot } from "react-dom/client";
import { transform } from "https://esm.sh/sucrase@${sucraseVer}";

const FILES = ${filesJson};
const ENTRY = ${JSON.stringify(input.revision.entryPath)};
const rootEl = document.getElementById("root");
const blobCache = new Map();
function resolveRelative(base, spec) {
  const parts = base.split("/").slice(0, -1);
  for (const seg of spec.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const joined = parts.join("/");
  for (const c of [joined, joined + ".tsx", joined + ".ts", joined + ".jsx", joined + ".js"]) {
    if (Object.hasOwn(FILES, c)) return c;
  }
  return null;
}
function compileFile(filePath) {
  if (blobCache.has(filePath)) return blobCache.get(filePath);
  const raw = FILES[filePath];
  const code = transform(raw, { transforms: ["typescript", "jsx"], jsxRuntime: "automatic", production: true, filePath }).code;
  const rewritten = code.replace(
    /((?:import|export)\\s+(?:[\\s\\S]*?\\s+from\\s+)?)["'](\\.[^"']+)["']/gu,
    (m, p, s) => {
      const t = resolveRelative(filePath, s);
      return t ? p + JSON.stringify(compileFile(t)) : m;
    }
  );
  const url = URL.createObjectURL(new Blob([rewritten], { type: "text/javascript" }));
  blobCache.set(filePath, url);
  return url;
}
const mod = await import(compileFile(ENTRY));
const Component = mod.default || mod.App;
createRoot(rootEl).render(React.createElement(Component));
</script>
</body>
</html>`;

  return {
    filename: `${safeBase}.html`,
    mediaType: "text/html; charset=utf-8",
    encoding: "utf-8",
    content: html,
  };
}
