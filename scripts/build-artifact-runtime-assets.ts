import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { build } from "esbuild";

import { WORKSPACE_ROOT } from "../packages/db/src/paths";

const REACT_RUNTIME_VERSION = "react-v1";
const resolveFromWorkspace = createRequire(import.meta.url);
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
  const selfExternalized = (input.external ?? []).some(
    (specifier) =>
      input.pkg === specifier || input.pkg.startsWith(`${specifier}/`)
  );
  const importSpecifier = selfExternalized
    ? resolveFromWorkspace.resolve(input.pkg)
    : input.pkg;
  const contents = `import * as raw from ${JSON.stringify(importSpecifier)};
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

  const uiSdkReactOut = path.join(REACT_OUT, "ui-sdk-react");
  mkdirSync(uiSdkReactOut, { recursive: true });
  const uiSdkReactImportEntries: Record<string, string> = {};
  const EXCLUDED_UI_SDK_SUBPATHS = new Set([
    "./agent",
    "./observe",
    "./history",
  ]);
  const subpathExports = Object.entries(uiSdkReactPkg.exports ?? {}).filter(
    ([subpath]) =>
      subpath.startsWith("./") &&
      subpath !== "./package.json" &&
      !EXCLUDED_UI_SDK_SUBPATHS.has(subpath)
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

  const uiSdkWebDirName = `ui-sdk-web@${versions.uiSdkWeb}`;
  const uiSdkWebOut = path.join(OUTPUT_ROOT, uiSdkWebDirName);
  cpSync(
    path.join(WORKSPACE_ROOT, "node_modules", "@ui-sdk", "web", "browser"),
    uiSdkWebOut,
    { recursive: true }
  );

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

  for (const file of readdirSync(REACT_OUT)) {
    if (file.endsWith(".mjs")) {
      addReactRequireShim(path.join(REACT_OUT, file));
    }
  }
  for (const file of readdirSync(uiSdkReactOut)) {
    if (file.endsWith(".mjs")) {
      addReactRequireShim(path.join(uiSdkReactOut, file));
    }
  }

  console.log(
    `[artifact-assets] Built ${REACT_RUNTIME_VERSION} (${Object.keys(importMap).length} importmap entries) + ${uiSdkWebDirName} -> ${path.relative(WORKSPACE_ROOT, OUTPUT_ROOT)}`
  );
}

await main();
