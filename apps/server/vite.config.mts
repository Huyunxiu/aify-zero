import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

const desktopPackage = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../desktop/package.json", import.meta.url)),
    "utf-8"
  )
) as { version?: string };

// Vite only emits JS. The `build` script runs
// `scripts/stage-server-dist.ts` afterwards to add the files a bundle cannot
// carry: the `@libsql` native binding, the `@lydell/node-pty` platform package,
// the ripgrep binary, and an ESM `package.json`.
export default defineConfig({
  // `noExternal: true` inlines third-party JS too. Native packages must stay
  // external: their `.node` files cannot be inlined, and the stage script puts
  // them next to the emitted entry.
  ssr: { noExternal: true, external: ["@lydell/node-pty"] },
  define: {
    __AIFY_HOST_VERSION__: JSON.stringify(desktopPackage.version ?? ""),
  },
  build: {
    emptyOutDir: true,
    outDir: "dist",
    // Node 22 is the floor declared by the workspace `engines` field.
    target: "node22",
    ssr: "src/index.ts",
    rollupOptions: {
      output: { entryFileNames: "index.js" },
    },
  },
});
