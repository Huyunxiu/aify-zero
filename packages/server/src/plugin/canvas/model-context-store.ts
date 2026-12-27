import {
  PLUGIN_VIEW_MODEL_CONTEXT_MAX_BYTES,
  PLUGIN_VIEW_MODEL_CONTEXT_SESSION_MAX_BYTES,
  utf8ByteLength,
} from "@workspace/shared/plugin";
import type { PluginViewModelContextEntry } from "@workspace/shared/plugin";

export type UpdateModelContextResult =
  | { readonly ok: true; readonly entry: PluginViewModelContextEntry }
  | {
      readonly ok: false;
      readonly code: "ENTRY_TOO_LARGE" | "SESSION_QUOTA_EXCEEDED";
      readonly message: string;
    };

/**
 * Session-scoped store for bounded `ui/update-model-context` prompt-tail entries.
 *
 * Enforces `<= 8 KB` per view and `<= 24 KB` combined per session.
 */
export class PluginModelContextStore {
  readonly #bySession = new Map<
    string,
    Map<string, PluginViewModelContextEntry>
  >();
  #clock = 0;

  set(input: {
    readonly sessionId: string;
    readonly viewKey: string;
    readonly canonicalId?: string;
    readonly title: string;
    readonly content: string;
  }): UpdateModelContextResult {
    const bytes = utf8ByteLength(input.content);
    if (bytes > PLUGIN_VIEW_MODEL_CONTEXT_MAX_BYTES) {
      return {
        ok: false,
        code: "ENTRY_TOO_LARGE",
        message: `Model context exceeds ${PLUGIN_VIEW_MODEL_CONTEXT_MAX_BYTES} bytes.`,
      };
    }

    let sessionMap = this.#bySession.get(input.sessionId);
    if (!sessionMap) {
      sessionMap = new Map();
      this.#bySession.set(input.sessionId, sessionMap);
    }

    let otherBytes = 0;
    const others: PluginViewModelContextEntry[] = [];
    for (const [key, entry] of sessionMap.entries()) {
      if (key !== input.viewKey) {
        otherBytes += entry.bytes;
        others.push(entry);
      }
    }
    if (otherBytes + bytes > PLUGIN_VIEW_MODEL_CONTEXT_SESSION_MAX_BYTES) {
      others.sort((a, b) => a.updatedAt - b.updatedAt);
      for (const stale of others) {
        sessionMap.delete(stale.viewKey);
        otherBytes -= stale.bytes;
        if (otherBytes + bytes <= PLUGIN_VIEW_MODEL_CONTEXT_SESSION_MAX_BYTES) {
          break;
        }
      }
    }

    const now = Date.now();
    this.#clock = Math.max(this.#clock + 1, now);
    const entry: PluginViewModelContextEntry = {
      viewKey: input.viewKey,
      ...(input.canonicalId === undefined
        ? {}
        : { canonicalId: input.canonicalId }),
      title: input.title,
      content: input.content,
      bytes,
      updatedAt: this.#clock,
    };
    sessionMap.set(input.viewKey, entry);
    return { ok: true, entry };
  }

  list(sessionId: string): PluginViewModelContextEntry[] {
    const sessionMap = this.#bySession.get(sessionId);
    if (!sessionMap) {
      return [];
    }
    return [...sessionMap.values()].toSorted(
      (a, b) => a.updatedAt - b.updatedAt
    );
  }

  clear(sessionId: string, viewKey?: string): void {
    const sessionMap = this.#bySession.get(sessionId);
    if (!sessionMap) {
      return;
    }
    if (viewKey === undefined) {
      this.#bySession.delete(sessionId);
      return;
    }
    sessionMap.delete(viewKey);
    if (sessionMap.size === 0) {
      this.#bySession.delete(sessionId);
    }
  }

  deleteSession(sessionId: string): void {
    this.#bySession.delete(sessionId);
  }
}
