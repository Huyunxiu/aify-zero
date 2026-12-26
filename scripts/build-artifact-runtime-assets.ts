import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { build } from "esbuild";

import { WORKSPACE_ROOT } from "../packages/db/src/paths";

const REACT_RUNTIME_VERSION = "react-v1";
const OUTPUT_ROOT = path.join(
  WORKSPACE_ROOT,
  "packages",
  "server",
  "assets",
  "builtin-plugins",
  "artifacts",
  "runtime"
);
const REACT_OUT = path.join(OUTPUT_ROOT, REACT_RUNTIME_VERSION);

const REACT_EXTERNAL = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
];

function readPkg(pkgName: string): {
  version: string;
  exports?: Record<string, string | { default?: string }>;
} {
  const pkgPath = path.join(
    WORKSPACE_ROOT,
    "node_modules",
    ...pkgName.split("/"),
    "package.json"
  );
  return JSON.parse(readFileSync(pkgPath, "utf-8")) as {
    version: string;
    exports?: Record<string, string | { default?: string }>;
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
  readonly requirePath: string;
  readonly outfile: string;
  readonly external?: readonly string[];
}): Promise<void> {
  const mod = (await import(input.requirePath)) as Record<string, unknown>;
  const target =
    mod.default && typeof mod.default === "object"
      ? (mod.default as Record<string, unknown>)
      : mod;
  const names = collectNamedExportsFromCjs(target);
  const exportsBlock =
    names.length > 0 ? `export const { ${names.join(", ")} } = mod;\n` : "";
  const contents = `import * as raw from ${JSON.stringify(input.pkg)};
const mod = raw.default ?? raw;
export default mod;
${exportsBlock}`;
  await build({
    stdin: {
      contents,
      resolveDir: WORKSPACE_ROOT,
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

async function main(): Promise<void> {
  rmSync(OUTPUT_ROOT, { recursive: true, force: true });
  mkdirSync(REACT_OUT, { recursive: true });

  const uiSdkWebPkg = readPkg("@ui-sdk/web");
  const uiSdkReactPkg = readPkg("@ui-sdk/react");
  const versions = {
    react: readPkg("react").version,
    reactDom: readPkg("react-dom").version,
    uiSdkReact: uiSdkReactPkg.version,
    uiSdkWeb: uiSdkWebPkg.version,
    tailwindcssBrowser: readPkg("@tailwindcss/browser").version,
    sucrase: readPkg("sucrase").version,
    lucideReact: readPkg("lucide-react").version,
    recharts: readPkg("recharts").version,
    d3: readPkg("d3").version,
    three: readPkg("three").version,
    papaparse: readPkg("papaparse").version,
  };

  // 1. Single shared React 19 production ESM chunks.
  await bundleCjsAsEsm({
    pkg: "react",
    requirePath: "react",
    outfile: path.join(REACT_OUT, "react.mjs"),
  });
  await bundleCjsAsEsm({
    pkg: "react/jsx-runtime",
    requirePath: "react/jsx-runtime",
    outfile: path.join(REACT_OUT, "react-jsx-runtime.mjs"),
    external: ["react"],
  });
  await bundleCjsAsEsm({
    pkg: "react-dom",
    requirePath: "react-dom",
    outfile: path.join(REACT_OUT, "react-dom.mjs"),
    external: ["react"],
  });
  await bundleCjsAsEsm({
    pkg: "react-dom/client",
    requirePath: "react-dom/client",
    outfile: path.join(REACT_OUT, "react-dom-client.mjs"),
    external: ["react", "react-dom"],
  });

  // 2. `@ui-sdk/react` subpath exports sharing the single React instance.
  const uiSdkReactOut = path.join(REACT_OUT, "ui-sdk-react");
  mkdirSync(uiSdkReactOut, { recursive: true });
  const uiSdkReactImportEntries: Record<string, string> = {};
  const subpathExports = Object.entries(uiSdkReactPkg.exports ?? {}).filter(
    ([subpath]) => subpath.startsWith("./") && subpath !== "./package.json"
  );
  for (const [subpath, target] of subpathExports) {
    const rel =
      typeof target === "string" ? target : (target.default ?? undefined);
    if (!rel) {
      continue;
    }
    const name = subpath.slice(2);
    const outfile = path.join(uiSdkReactOut, `${name}.mjs`);
    await build({
      entryPoints: [
        path.join(WORKSPACE_ROOT, "node_modules", "@ui-sdk", "react", rel),
      ],
      bundle: true,
      format: "esm",
      platform: "browser",
      minify: true,
      target: ["es2022"],
      define: {
        "process.env.NODE_ENV": '"production"',
      },
      external: REACT_EXTERNAL,
      outfile,
    });
    uiSdkReactImportEntries[`@ui-sdk/react/${name}`] =
      `${REACT_RUNTIME_VERSION}/ui-sdk-react/${name}.mjs`;
  }

  // 3. Libraries sharing the single React instance (lucide-react, recharts).
  await build({
    entryPoints: [
      path.join(
        WORKSPACE_ROOT,
        "node_modules",
        "lucide-react",
        "dist",
        "esm",
        "lucide-react.mjs"
      ),
    ],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    define: { "process.env.NODE_ENV": '"production"' },
    external: REACT_EXTERNAL,
    outfile: path.join(REACT_OUT, "lucide-react.mjs"),
  });

  await build({
    entryPoints: [
      path.join(WORKSPACE_ROOT, "node_modules", "recharts", "es6", "index.js"),
    ],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    define: { "process.env.NODE_ENV": '"production"' },
    external: REACT_EXTERNAL,
    outfile: path.join(REACT_OUT, "recharts.mjs"),
  });

  // 4. Standalone browser libraries (d3, three, papaparse, sucrase).
  await build({
    entryPoints: [
      path.join(WORKSPACE_ROOT, "node_modules", "d3", "dist", "d3.mjs"),
    ],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    outfile: path.join(REACT_OUT, "d3.mjs"),
  });

  await build({
    entryPoints: [
      path.join(
        WORKSPACE_ROOT,
        "node_modules",
        "three",
        "build",
        "three.module.js"
      ),
    ],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    outfile: path.join(REACT_OUT, "three.mjs"),
  });

  await bundleCjsAsEsm({
    pkg: "papaparse",
    requirePath: "papaparse",
    outfile: path.join(REACT_OUT, "papaparse.mjs"),
  });

  await build({
    entryPoints: [
      path.join(
        WORKSPACE_ROOT,
        "node_modules",
        "sucrase",
        "dist",
        "esm",
        "index.js"
      ),
    ],
    bundle: true,
    format: "esm",
    platform: "browser",
    minify: true,
    target: ["es2022"],
    define: {
      "process.env.NODE_ENV": '"production"',
      global: "globalThis",
    },
    outfile: path.join(REACT_OUT, "sucrase.mjs"),
  });

  // 5. Local `@tailwindcss/browser` runtime.
  cpSync(
    path.join(
      WORKSPACE_ROOT,
      "node_modules",
      "@tailwindcss",
      "browser",
      "dist",
      "index.global.js"
    ),
    path.join(REACT_OUT, "tailwindcss-browser.js")
  );

  // 6. Local `@ui-sdk/web` browser runtime for interactive HTML Artifacts.
  const uiSdkWebDirName = `ui-sdk-web@${versions.uiSdkWeb}`;
  const uiSdkWebOut = path.join(OUTPUT_ROOT, uiSdkWebDirName);
  cpSync(
    path.join(WORKSPACE_ROOT, "node_modules", "@ui-sdk", "web", "browser"),
    uiSdkWebOut,
    { recursive: true }
  );

  // 7. Single authoritative runtime manifest used by both HTML builder and parity tests.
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
    path.join(OUTPUT_ROOT, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf-8"
  );

  console.log(
    `[artifact-assets] Built ${REACT_RUNTIME_VERSION} (${Object.keys(importMap).length} importmap entries) + ${uiSdkWebDirName} -> ${path.relative(WORKSPACE_ROOT, OUTPUT_ROOT)}`
  );
}

await main();
