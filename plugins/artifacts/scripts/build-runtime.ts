import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { build } from "esbuild";

const REACT_RUNTIME_VERSION = "react-v1";
const PACKAGE_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_OUTPUT_ROOT = path.join(PACKAGE_ROOT, "dist", "runtime");
const resolveFromPackage = createRequire(
  path.join(PACKAGE_ROOT, "package.json")
);

const REACT_EXTERNAL = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
];

interface ResolvedPackageInfo {
  readonly dir: string;
  readonly version: string;
  readonly exports?: Record<string, string | { default?: string }>;
}

function findPackageJsonPath(pkgName: string): string {
  const segments = pkgName.split("/");
  let cursor = PACKAGE_ROOT;
  while (true) {
    const candidate = path.join(
      cursor,
      "node_modules",
      ...segments,
      "package.json"
    );
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }
  return resolveFromPackage.resolve(`${pkgName}/package.json`);
}

function readPkg(pkgName: string): ResolvedPackageInfo {
  const pkgPath = findPackageJsonPath(pkgName);
  const parsed = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
    version: string;
    exports?: Record<string, string | { default?: string }>;
  };
  return {
    dir: path.dirname(pkgPath),
    version: parsed.version,
    ...(parsed.exports === undefined ? {} : { exports: parsed.exports }),
  };
}

function collectNamedExportsFromCjs(mod: Record<string, unknown>): string[] {
  return Object.keys(mod)
    .filter(
      (key) =>
        key !== "default" &&
        key !== "__esModule" &&
        /^[A-Za-z_$][\w$]*$/u.test(key)
    )
    .toSorted();
}

async function bundleCjsAsEsm(input: {
  readonly pkg: string;
  readonly outfile: string;
  readonly external?: readonly string[];
}): Promise<void> {
  const resolvedEntry = resolveFromPackage.resolve(input.pkg);
  const mod = (await import(resolvedEntry)) as Record<string, unknown>;
  const target =
    mod.default && typeof mod.default === "object"
      ? (mod.default as Record<string, unknown>)
      : mod;
  const names = collectNamedExportsFromCjs(target);
  const exportsBlock =
    names.length > 0 ? `export const { ${names.join(", ")} } = mod;\n` : "";
  const selfExternalized = (input.external ?? []).some(
    (specifier) =>
      input.pkg === specifier || input.pkg.startsWith(`${specifier}/`)
  );
  const importSpecifier = selfExternalized ? resolvedEntry : input.pkg;
  const contents = `import * as raw from ${JSON.stringify(importSpecifier)};
const mod = raw.default ?? raw;
export default mod;
${exportsBlock}`;
  await build({
    stdin: {
      contents,
      resolveDir: PACKAGE_ROOT,
      loader: "js",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    external: [...(input.external ?? [])],
    outfile: input.outfile,
  });
}

/**
 * esbuild leaves the `require("react")` calls of CommonJS dependencies as
 * runtime calls in an ESM bundle. A Plugin View has no Node `require`, so give
 * the bundle a module-scope `require` that returns the external ESM module.
 */
function addReactRequireShim(outfile: string): void {
  const contents = readFileSync(outfile, "utf-8");
  if (!contents.includes("Dynamic require")) {
    return;
  }
  const fileBySpecifier: Record<string, string> = {
    react: "react.mjs",
    "react/jsx-runtime": "react-jsx-runtime.mjs",
    "react-dom": "react-dom.mjs",
    "react-dom/client": "react-dom-client.mjs",
  };
  const specifiers = REACT_EXTERNAL.filter(
    (specifier) =>
      fileBySpecifier[specifier] !== path.basename(outfile) &&
      contents.includes(JSON.stringify(specifier))
  );
  const lines = specifiers.map(
    (specifier, index) =>
      `import * as __aifyExternal${index} from ${JSON.stringify(specifier)};`
  );
  lines.push("function require(specifier) {");
  for (const [index, specifier] of specifiers.entries()) {
    lines.push(
      `  if (specifier === ${JSON.stringify(specifier)}) return __aifyExternal${index}.default ?? __aifyExternal${index};`
    );
  }
  lines.push(
    '  throw new Error("This Plugin View cannot require " + specifier + ".");',
    "}"
  );
  writeFileSync(outfile, `${lines.join("\n")}\n${contents}`, "utf-8");
}

function computeBuildStamp(versions: Readonly<Record<string, string>>): string {
  const scriptSource = readFileSync(import.meta.filename, "utf-8");
  return createHash("sha256")
    .update(scriptSource)
    .update("\0")
    .update(JSON.stringify(versions))
    .digest("hex")
    .slice(0, 16);
}

function isRuntimeUpToDate(outputRoot: string, buildStamp: string): boolean {
  const manifestPath = path.join(outputRoot, "manifest.json");
  if (!existsSync(manifestPath)) {
    return false;
  }
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as {
      buildStamp?: string;
      tailwindBrowserScript?: string;
      sucraseModule?: string;
      uiSdkWebDir?: string;
      importMap?: Record<string, string>;
    };
    if (manifest.buildStamp !== buildStamp) {
      return false;
    }
    const requiredFiles = [
      manifest.tailwindBrowserScript,
      manifest.sucraseModule,
      manifest.uiSdkWebDir ? `${manifest.uiSdkWebDir}/web.js` : undefined,
      ...Object.values(manifest.importMap ?? {}),
    ];
    return requiredFiles.every(
      (rel) => typeof rel === "string" && existsSync(path.join(outputRoot, rel))
    );
  } catch {
    return false;
  }
}

export interface BuildArtifactRuntimeOptions {
  readonly force?: boolean;
  readonly outputRoot?: string;
  readonly quiet?: boolean;
}

/** Build offline `react-v1` and `@ui-sdk/web` runtime assets for `@aify/artifacts`. */
export async function buildArtifactRuntimeAssets(
  options: BuildArtifactRuntimeOptions = {}
): Promise<{ readonly outputRoot: string; readonly rebuilt: boolean }> {
  const outputRoot = options.outputRoot ?? DEFAULT_OUTPUT_ROOT;
  const reactOut = path.join(outputRoot, REACT_RUNTIME_VERSION);

  const reactPkg = readPkg("react");
  const reactDomPkg = readPkg("react-dom");
  const uiSdkReactPkg = readPkg("@ui-sdk/react");
  const uiSdkWebPkg = readPkg("@ui-sdk/web");
  const tailwindPkg = readPkg("@tailwindcss/browser");
  const sucrasePkg = readPkg("sucrase");
  const lucidePkg = readPkg("lucide-react");
  const rechartsPkg = readPkg("recharts");
  const d3Pkg = readPkg("d3");
  const threePkg = readPkg("three");
  const papaparsePkg = readPkg("papaparse");

  const versions = {
    react: reactPkg.version,
    reactDom: reactDomPkg.version,
    uiSdkReact: uiSdkReactPkg.version,
    uiSdkWeb: uiSdkWebPkg.version,
    tailwindcssBrowser: tailwindPkg.version,
    sucrase: sucrasePkg.version,
    lucideReact: lucidePkg.version,
    recharts: rechartsPkg.version,
    d3: d3Pkg.version,
    three: threePkg.version,
    papaparse: papaparsePkg.version,
  };

  const buildStamp = computeBuildStamp(versions);
  if (!options.force && isRuntimeUpToDate(outputRoot, buildStamp)) {
    if (!options.quiet) {
      console.log(
        `[artifact-assets] Up to date (${buildStamp}) -> ${path.relative(PACKAGE_ROOT, outputRoot) || "."}`
      );
    }
    return { outputRoot, rebuilt: false };
  }

  rmSync(outputRoot, { recursive: true, force: true });
  mkdirSync(reactOut, { recursive: true });

  await bundleCjsAsEsm({
    pkg: "react",
    outfile: path.join(reactOut, "react.mjs"),
  });
  await bundleCjsAsEsm({
    pkg: "react/jsx-runtime",
    outfile: path.join(reactOut, "react-jsx-runtime.mjs"),
    external: ["react"],
  });
  await bundleCjsAsEsm({
    pkg: "react-dom",
    outfile: path.join(reactOut, "react-dom.mjs"),
    external: ["react"],
  });
  await bundleCjsAsEsm({
    pkg: "react-dom/client",
    outfile: path.join(reactOut, "react-dom-client.mjs"),
    external: ["react", "react-dom"],
  });

  const uiSdkReactOut = path.join(reactOut, "ui-sdk-react");
  mkdirSync(uiSdkReactOut, { recursive: true });
  const uiSdkReactImportEntries: Record<string, string> = {};
  const EXCLUDED_UI_SDK_SUBPATHS = new Set(["./history"]);
  const subpathExports = Object.entries(uiSdkReactPkg.exports ?? {}).filter(
    ([subpath]) =>
      subpath.startsWith("./") &&
      subpath !== "./package.json" &&
      !EXCLUDED_UI_SDK_SUBPATHS.has(subpath)
  );
  const uiSdkEntryPoints: Record<string, string> = {};
  for (const [subpath, target] of subpathExports) {
    const rel =
      typeof target === "string" ? target : (target.default ?? undefined);
    if (!rel) {
      continue;
    }
    const name = subpath.slice(2);
    uiSdkEntryPoints[name] = path.join(uiSdkReactPkg.dir, rel);
    uiSdkReactImportEntries[`@ui-sdk/react/${name}`] =
      `${REACT_RUNTIME_VERSION}/ui-sdk-react/${name}.mjs`;
  }
  // Bundle all `@ui-sdk/react/*` subpaths together with code splitting so
  // `@ui-sdk/core` keeps one shared module-scoped component registry singleton
  // across components and `@ui-sdk/react/agent`.
  await build({
    entryPoints: uiSdkEntryPoints,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    external: REACT_EXTERNAL,
    outdir: uiSdkReactOut,
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    outExtension: { ".js": ".mjs" },
  });

  await build({
    entryPoints: [path.join(lucidePkg.dir, "dist", "esm", "lucide-react.mjs")],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    define: { "process.env.NODE_ENV": '"production"' },
    external: REACT_EXTERNAL,
    outfile: path.join(reactOut, "lucide-react.mjs"),
  });

  await build({
    entryPoints: [path.join(rechartsPkg.dir, "es6", "index.js")],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    define: { "process.env.NODE_ENV": '"production"' },
    external: REACT_EXTERNAL,
    outfile: path.join(reactOut, "recharts.mjs"),
  });

  await build({
    entryPoints: [path.join(d3Pkg.dir, "dist", "d3.mjs")],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    outfile: path.join(reactOut, "d3.mjs"),
  });

  await build({
    entryPoints: [path.join(threePkg.dir, "build", "three.module.js")],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    outfile: path.join(reactOut, "three.mjs"),
  });

  await bundleCjsAsEsm({
    pkg: "papaparse",
    outfile: path.join(reactOut, "papaparse.mjs"),
  });

  await build({
    entryPoints: [path.join(sucrasePkg.dir, "dist", "esm", "index.js")],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    define: {
      "process.env.NODE_ENV": '"production"',
      global: "globalThis",
    },
    outfile: path.join(reactOut, "sucrase.mjs"),
  });

  cpSync(
    path.join(tailwindPkg.dir, "dist", "index.global.js"),
    path.join(reactOut, "tailwindcss-browser.js")
  );

  const uiSdkWebDirName = `ui-sdk-web@${versions.uiSdkWeb}`;
  const uiSdkWebOut = path.join(outputRoot, uiSdkWebDirName);
  cpSync(path.join(uiSdkWebPkg.dir, "browser"), uiSdkWebOut, {
    recursive: true,
  });

  const importMap: Record<string, string> = {
    react: `${REACT_RUNTIME_VERSION}/react.mjs`,
    "react/jsx-runtime": `${REACT_RUNTIME_VERSION}/react-jsx-runtime.mjs`,
    "react-dom": `${REACT_RUNTIME_VERSION}/react-dom.mjs`,
    "react-dom/client": `${REACT_RUNTIME_VERSION}/react-dom-client.mjs`,
    "lucide-react": `${REACT_RUNTIME_VERSION}/lucide-react.mjs`,
    recharts: `${REACT_RUNTIME_VERSION}/recharts.mjs`,
    d3: `${REACT_RUNTIME_VERSION}/d3.mjs`,
    three: `${REACT_RUNTIME_VERSION}/three.mjs`,
    papaparse: `${REACT_RUNTIME_VERSION}/papaparse.mjs`,
    ...uiSdkReactImportEntries,
  };

  const manifest = {
    buildStamp,
    reactRuntimeVersion: REACT_RUNTIME_VERSION,
    uiSdkWebVersion: versions.uiSdkWeb,
    uiSdkWebDir: uiSdkWebDirName,
    tailwindBrowserScript: `${REACT_RUNTIME_VERSION}/tailwindcss-browser.js`,
    sucraseModule: `${REACT_RUNTIME_VERSION}/sucrase.mjs`,
    versions,
    libraries: [
      "react",
      "react-dom",
      "@ui-sdk/react",
      "lucide-react",
      "recharts",
      "d3",
      "three",
      "papaparse",
    ],
    uiSdkReactSubpaths: Object.keys(uiSdkReactImportEntries).toSorted(),
    importMap,
  };

  writeFileSync(
    path.join(outputRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf-8"
  );

  for (const file of readdirSync(reactOut)) {
    if (file.endsWith(".mjs")) {
      addReactRequireShim(path.join(reactOut, file));
    }
  }
  for (const file of readdirSync(uiSdkReactOut)) {
    if (file.endsWith(".mjs")) {
      addReactRequireShim(path.join(uiSdkReactOut, file));
    }
  }
  const uiSdkChunksDir = path.join(uiSdkReactOut, "chunks");
  if (existsSync(uiSdkChunksDir)) {
    for (const file of readdirSync(uiSdkChunksDir)) {
      if (file.endsWith(".mjs")) {
        addReactRequireShim(path.join(uiSdkChunksDir, file));
      }
    }
  }

  if (!options.quiet) {
    console.log(
      `[artifact-assets] Built ${REACT_RUNTIME_VERSION} (${Object.keys(importMap).length} importmap entries) + ${uiSdkWebDirName} -> ${path.relative(PACKAGE_ROOT, outputRoot) || "."}`
    );
  }
  return { outputRoot, rebuilt: true };
}

if (process.argv[1] === import.meta.filename) {
  const force = process.argv.includes("--force");
  await buildArtifactRuntimeAssets({ force });
}
