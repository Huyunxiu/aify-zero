import { defineConfig } from "vite";

// Build one standalone Node 22 ESM bundle for remote execution.
// `@lydell/node-pty` stays external and is imported lazily inside try/catch so
// bare machines without native bindings can still run the bundle cleanly.
export default defineConfig({
  ssr: {
    noExternal: true,
    external: ["@lydell/node-pty"],
  },
  build: {
    emptyOutDir: true,
    outDir: "dist",
    target: "node22",
    ssr: "src/cli.ts",
    rollupOptions: {
      output: {
        banner: "#!/usr/bin/env node",
        entryFileNames: "worker.mjs",
      },
    },
  },
});
