import type {
  PluginViewDisplayMode,
  PluginViewHostContext,
} from "@workspace/shared/plugin";

import {
  REQUIRED_THEME_TOKENS,
  SHADCN_TOKEN_BRIDGE,
} from "../../theme/contract";

/**
 * Snapshot the active `--aify-*` Theme Tokens and bridged CSS roles from
 * `document.documentElement` so SEP-1865 Plugin Views match the host Theme.
 */
export function readHostThemeVariables(): Record<string, string> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return {};
  }
  const computed = window.getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};

  for (const token of REQUIRED_THEME_TOKENS) {
    const value = computed.getPropertyValue(`--${token}`).trim();
    if (value !== "") {
      vars[`--${token}`] = value;
    }
  }
  for (const [shadcnVar, aifyVar] of SHADCN_TOKEN_BRIDGE) {
    const value = computed.getPropertyValue(`--${aifyVar}`).trim();
    if (value !== "") {
      vars[`--${shadcnVar}`] = value;
    }
  }
  return vars;
}

/** Build the SEP-1865 `hostContext` object pushed on handshake and theme changes. */
export function buildPluginViewHostContext(input: {
  readonly themeId: string;
  readonly resolvedMode: "light" | "dark";
  readonly displayMode: PluginViewDisplayMode;
  readonly availableDisplayModes?: readonly PluginViewDisplayMode[];
  readonly maxWidth?: number;
  readonly maxHeight?: number;
}): PluginViewHostContext {
  return {
    theme: input.resolvedMode,
    themeId: input.themeId,
    displayMode: input.displayMode,
    availableDisplayModes: input.availableDisplayModes
      ? [...input.availableDisplayModes]
      : ["inline", "panel", "fullscreen"],
    ...(input.maxWidth !== undefined || input.maxHeight !== undefined
      ? {
          containerDimensions: {
            ...(input.maxWidth === undefined
              ? {}
              : { maxWidth: input.maxWidth }),
            ...(input.maxHeight === undefined
              ? {}
              : { maxHeight: input.maxHeight }),
          },
        }
      : {}),
    styles: {
      variables: readHostThemeVariables(),
    },
  };
}
