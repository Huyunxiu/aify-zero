import path from "node:path";

import type { StorybookConfig } from "@storybook/react-vite";
import tailwindcss from "@tailwindcss/vite";

/**
 * Storybook: the local workbench of this package.
 *
 * The workbench renders a block or a component from plain values. It is not
 * part of `vp run ready`. The desktop update story smoke test is the one CI
 * exception. See
 * `docs/adr/0058-storybook-is-a-local-workbench-in-the-ui-package.md`.
 */
const config: StorybookConfig = {
  // Core supplies Controls, Actions, and Viewport. The accessibility addon adds
  // the contrast, label, and focus checks.
  addons: ["@storybook/addon-a11y"],
  core: {
    builder: {
      name: "@storybook/builder-vite",
      // The framework selects this builder; naming it here only turns off the
      // root config lookup. The root config is the Vite+ toolchain config, not a
      // Vite build config for this package.
      options: { viteConfigPath: null },
    },
    // The workbench is a developer tool; it sends no usage data.
    disableTelemetry: true,
  },
  framework: {
    name: "@storybook/react-vite",
    options: {},
  },
  stories: ["../src/**/*.stories.@(ts|tsx)"],
  /**
   * Adds the plugins and aliases that the web build uses.
   *
   * The router plugin and the API proxy stay out: a story reads no route and
   * makes no request. The config directory names the package, so the config
   * works from any working directory.
   */
  viteFinal: (viteConfig, { configDir }) => {
    const packageRoot = path.resolve(configDir, "..");
    const workspaceRoot = path.resolve(packageRoot, "../..");
    return {
      ...viteConfig,
      plugins: [...(viteConfig.plugins ?? []), tailwindcss()],
      resolve: {
        ...viteConfig.resolve,
        // The workspace packages, so a story imports what the app imports. The
        // preset keeps its own aliases in its plugins.
        alias: {
          "@workspace/agent": path.resolve(workspaceRoot, "packages/agent/src"),
          "@workspace/agent-client": path.resolve(
            workspaceRoot,
            "packages/agent-client/src"
          ),
          "@workspace/server": path.resolve(
            workspaceRoot,
            "packages/server/src"
          ),
          "@workspace/shared": path.resolve(
            workspaceRoot,
            "packages/shared/src"
          ),
          "@workspace/ui": path.resolve(packageRoot, "src"),
        },
        dedupe: ["react", "react-dom"],
      },
      server: {
        ...viteConfig.server,
        // The stories import from the other packages of the workspace.
        fs: { allow: [workspaceRoot] },
      },
    };
  },
};

export default config;
