import type { PluginViewUiRef } from "@workspace/shared/plugin";
import * as React from "react";

export interface SessionPluginCanvasValue {
  readonly sessionId?: string;
  readonly onDockView?: (uiRef: PluginViewUiRef) => void;
  readonly onPrefillComposer?: (text: string) => void;
  readonly onModelContextUpdated?: () => void;
}

const SessionPluginCanvasContext =
  React.createContext<SessionPluginCanvasValue | null>(null);

/** Session-level provider supplying Dock, Composer prefill, and context refresh hooks. */
export function SessionPluginCanvasProvider({
  value,
  children,
}: {
  readonly value: SessionPluginCanvasValue;
  readonly children: React.ReactNode;
}) {
  return (
    <SessionPluginCanvasContext.Provider value={value}>
      {children}
    </SessionPluginCanvasContext.Provider>
  );
}

/** Read session-level Plugin Canvas callbacks inside `AssistantMessage`. */
export function useSessionPluginCanvas(): SessionPluginCanvasValue | null {
  return React.useContext(SessionPluginCanvasContext);
}

export interface PluginViewTurnContextValue {
  readonly sessionId?: string;
  /** Map from `viewHandle` (e.g. `v-1a2b3c4d`) to resolved `PluginViewUiRef`. */
  readonly viewsByHandle: ReadonlyMap<string, PluginViewUiRef>;
  /** Raw text fallback keyed by `viewHandle`. */
  readonly rawTextByHandle: ReadonlyMap<string, string>;
  /** Handles explicitly embedded in prose via `aify-view` (deduplicated from bottom stack). */
  readonly inlineHandles: ReadonlySet<string>;
  readonly registerInlineHandle?: (handle: string) => void;
  readonly onDockView?: (uiRef: PluginViewUiRef) => void;
  readonly onPrefillComposer?: (text: string) => void;
  readonly onModelContextUpdated?: () => void;
}

const PluginViewTurnContext =
  React.createContext<PluginViewTurnContextValue | null>(null);

/** Provide resolved turn-scoped Plugin View handles to `MessageResponse` / `MarkdownCode`. */
export function PluginViewTurnProvider({
  value,
  children,
}: {
  readonly value: PluginViewTurnContextValue;
  readonly children: React.ReactNode;
}) {
  return (
    <PluginViewTurnContext.Provider value={value}>
      {children}
    </PluginViewTurnContext.Provider>
  );
}

/** Read turn-scoped Plugin View handles inside `MarkdownCode`. */
export function usePluginViewTurnContext(): PluginViewTurnContextValue | null {
  return React.useContext(PluginViewTurnContext);
}
