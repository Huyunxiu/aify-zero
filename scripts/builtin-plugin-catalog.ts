/** One bundled first-party Built-in Plugin package and its staged assets. */
export interface BundledBuiltInPlugin {
  readonly dirName: string;
  readonly canonicalId: string;
  readonly hasUi: boolean;
  readonly hasRuntime: boolean;
  /** Skill directory names expected under the staged `skills/` folder. */
  readonly skillNames: readonly string[];
}

/** Bundled Built-in Plugins staged into desktop resources and server dist. */
export const BUNDLED_BUILTIN_PLUGINS = [
  {
    dirName: "artifacts",
    canonicalId: "@aify/artifacts",
    hasUi: true,
    hasRuntime: true,
    skillNames: ["artifacts"],
  },
  {
    dirName: "deepseek-tools",
    canonicalId: "@aify/deepseek-tools",
    hasUi: false,
    hasRuntime: false,
    skillNames: ["deepseek-tools"],
  },
] as const satisfies readonly BundledBuiltInPlugin[];

/** Standalone stdio CLI symbols that must stay out of packaged main and server bundles. */
export const FORBIDDEN_STDIO_BUNDLE_SYMBOLS = [
  "startDeepSeekToolsStdioServer",
  "createStdioClientConfig",
] as const;
