import { randomUUID } from "node:crypto";

import type { CallToolResult } from "@ai-sdk/mcp";
import {
  PLUGIN_VIEW_SNAPSHOT_MAX_BYTES,
  utf8ByteLength,
} from "@workspace/shared/plugin";

/** Stored sidecar snapshot for one UI-producing tool call. */
export interface PluginToolSnapshot {
  readonly snapshotId: string;
  readonly bindingId?: string;
  readonly allowedTools?: readonly string[];
  readonly rootPath?: string;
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
  readonly #capturedBindings = new Map<
    string,
    Map<
      string,
      {
        readonly sessionId: string;
        readonly canonicalId: string;
        readonly viewId: string;
        readonly serverKey: string;
        readonly allowedTools?: readonly string[];
        readonly trust?: "plugin" | "untrusted-content";
        readonly rootPath?: string;
      }
    >
  >();

  /** Persist capture identity independently from a caller-selected frame binding. */
  setCaptureBinding(
    sessionId: string,
    bindingId: string,
    binding: {
      readonly sessionId: string;
      readonly canonicalId: string;
      readonly viewId: string;
      readonly serverKey: string;
      readonly allowedTools?: readonly string[];
      readonly trust?: "plugin" | "untrusted-content";
      readonly rootPath?: string;
    }
  ): void {
    const map = this.#capturedBindings.get(sessionId) ?? new Map();
    map.set(bindingId, binding);
    this.#capturedBindings.set(sessionId, map);
  }

  deleteCaptureBinding(sessionId: string, bindingId: string): void {
    this.#capturedBindings.get(sessionId)?.delete(bindingId);
  }

  getCaptureBinding(sessionId: string, bindingId: string) {
    return this.#capturedBindings.get(sessionId)?.get(bindingId);
  }

  save(input: {
    readonly sessionId: string;
    readonly canonicalId: string;
    readonly viewId: string;
    readonly serverKey: string;
    readonly toolName: string;
    readonly entry?: string;
    readonly resourceUri?: string;
    readonly bindingId?: string;
    readonly allowedTools?: readonly string[];
    readonly rootPath?: string;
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
      ...(input.bindingId === undefined ? {} : { bindingId: input.bindingId }),
      ...(input.allowedTools === undefined
        ? {}
        : { allowedTools: input.allowedTools }),
      ...(input.rootPath === undefined ? {} : { rootPath: input.rootPath }),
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
    this.#capturedBindings.delete(sessionId);
  }
}
