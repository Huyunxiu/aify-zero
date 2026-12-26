import { randomUUID } from "node:crypto";

import type { CallToolResult } from "@ai-sdk/mcp";
import {
  PLUGIN_VIEW_SNAPSHOT_MAX_BYTES,
  utf8ByteLength,
} from "@workspace/shared/plugin";

/** Stored sidecar snapshot for one UI-producing tool call. */
export interface PluginToolSnapshot {
  readonly snapshotId: string;
  readonly sessionId: string;
  readonly canonicalId: string;
  readonly viewId: string;
  readonly serverKey: string;
  readonly toolName: string;
  readonly entry?: string;
  readonly resourceUri?: string;
  readonly trust?: "plugin" | "untrusted-content";
  readonly input: unknown;
  readonly result: CallToolResult;
  readonly bytes: number;
  readonly createdAt: number;
}

/**
 * In-memory session-scoped sidecar store for raw `CallToolResult` payloads (`<= 1 MB`).
 *
 * Keeping raw payloads out of the transcript keeps message paging fast while
 * deleting all snapshots automatically when a session is removed.
 */
export class PluginToolSnapshotStore {
  readonly #bySession = new Map<string, Map<string, PluginToolSnapshot>>();

  save(input: {
    readonly sessionId: string;
    readonly canonicalId: string;
    readonly viewId: string;
    readonly serverKey: string;
    readonly toolName: string;
    readonly entry?: string;
    readonly resourceUri?: string;
    readonly trust?: "plugin" | "untrusted-content";
    readonly toolInput: unknown;
    readonly result: CallToolResult;
  }): PluginToolSnapshot | null {
    const serialized = JSON.stringify({
      input: input.toolInput,
      result: input.result,
    });
    const bytes = utf8ByteLength(serialized);
    if (bytes > PLUGIN_VIEW_SNAPSHOT_MAX_BYTES) {
      return null;
    }

    const snapshot: PluginToolSnapshot = {
      snapshotId: randomUUID(),
      sessionId: input.sessionId,
      canonicalId: input.canonicalId,
      viewId: input.viewId,
      serverKey: input.serverKey,
      toolName: input.toolName,
      ...(input.entry === undefined ? {} : { entry: input.entry }),
      ...(input.resourceUri === undefined
        ? {}
        : { resourceUri: input.resourceUri }),
      ...(input.trust === undefined ? {} : { trust: input.trust }),
      input: input.toolInput,
      result: input.result,
      bytes,
      createdAt: Date.now(),
    };

    let sessionMap = this.#bySession.get(input.sessionId);
    if (!sessionMap) {
      sessionMap = new Map();
      this.#bySession.set(input.sessionId, sessionMap);
    }
    sessionMap.set(snapshot.snapshotId, snapshot);
    return snapshot;
  }

  get(sessionId: string, snapshotId: string): PluginToolSnapshot | null {
    return this.#bySession.get(sessionId)?.get(snapshotId) ?? null;
  }

  deleteSession(sessionId: string): void {
    this.#bySession.delete(sessionId);
  }
}
