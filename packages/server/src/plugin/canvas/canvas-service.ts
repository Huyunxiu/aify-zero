import { createHash } from "node:crypto";

import type { CallToolResult } from "@ai-sdk/mcp";
import { splitMcpToolName } from "@workspace/agent/mcp";
import type {
  PluginViewDescriptor,
  PluginViewModelContextEntry,
  PluginViewUiRef,
} from "@workspace/shared/plugin";

import type { BuiltInPluginRegistry } from "../builtin-plugins";
import { viewDescriptorsFromManifest } from "../builtin-plugins";
import type { PluginService } from "../plugin.service";
import type { PluginModelContextStore } from "./model-context-store";
import type { PluginRenderTicketStore } from "./render-ticket";
import type { PluginToolSnapshotStore } from "./snapshot-store";

export interface PluginCanvasServiceOptions {
  readonly pluginService: Pick<PluginService, "listLoadedRecords">;
  readonly builtInPlugins: BuiltInPluginRegistry;
  readonly snapshots: PluginToolSnapshotStore;
  readonly modelContext: PluginModelContextStore;
  readonly tickets: PluginRenderTicketStore;
  readonly resolveSessionScope?: (sessionId: string) => Promise<{
    readonly botId: string;
    readonly botPlugins: {
      readonly mode: "all" | "selected";
      readonly installIds: readonly string[];
      readonly disabledInstallIds: readonly string[];
    };
  } | null>;
  readonly callAuthorizedTool?: (input: {
    readonly sessionId?: string;
    readonly canonicalId: string;
    readonly serverKey: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
  }) => Promise<CallToolResult>;
}

/** Generate a short deterministic inline `aify-view` handle for one tool call. */
export function buildViewHandle(
  canonicalId: string,
  viewId: string,
  snapshotId: string
): string {
  const short = createHash("sha256")
    .update(`${canonicalId}:${viewId}:${snapshotId}`)
    .digest("hex")
    .slice(0, 8);
  return `v-${short}`;
}

function isBotAllowed(
  installId: string,
  defaultForAllBots: boolean,
  botPlugins: {
    readonly mode: "all" | "selected";
    readonly installIds: readonly string[];
    readonly disabledInstallIds: readonly string[];
  }
): boolean {
  if (botPlugins.disabledInstallIds.includes(installId)) {
    return false;
  }
  if (botPlugins.installIds.includes(installId)) {
    return true;
  }
  return botPlugins.mode === "all" && defaultForAllBots;
}

/**
 * Coordinates Plugin View descriptors, render tickets, sidecar snapshots,
 * `ui/update-model-context`, and `tools/call` guardrails across external and
 * Built-in Plugins.
 */
export function createPluginCanvasService(options: PluginCanvasServiceOptions) {
  const {
    pluginService,
    builtInPlugins,
    snapshots,
    modelContext,
    tickets,
    resolveSessionScope,
    callAuthorizedTool,
  } = options;

  const listAllViewDescriptors = (input?: {
    readonly botPlugins?: {
      readonly mode: "all" | "selected";
      readonly installIds: readonly string[];
      readonly disabledInstallIds: readonly string[];
    };
  }): PluginViewDescriptor[] => {
    const out: PluginViewDescriptor[] = [];

    for (const def of builtInPlugins.list()) {
      const installId = `builtin:${def.canonicalId}`;
      if (!builtInPlugins.isEnabled(def.canonicalId)) {
        continue;
      }
      if (
        input?.botPlugins !== undefined &&
        !isBotAllowed(installId, true, input.botPlugins)
      ) {
        continue;
      }
      out.push(...builtInPlugins.listViewDescriptors(def));
    }

    for (const { record, snapshot } of pluginService.listLoadedRecords()) {
      if (!record.enabled || record.status !== "active") {
        continue;
      }
      if (
        input?.botPlugins !== undefined &&
        !isBotAllowed(
          record.installId,
          record.defaultForAllBots,
          input.botPlugins
        )
      ) {
        continue;
      }
      out.push(
        ...viewDescriptorsFromManifest({
          manifest: snapshot.manifest,
          installId: record.installId,
          canonicalId: record.canonicalId,
          origin: record.kind === "plugin" ? "plugin" : "registry",
          scope: "operator",
          disabledComponents: new Set(record.disabledComponents),
        })
      );
    }

    return out;
  };

  const findViewWithRoot = (
    canonicalId: string,
    viewId: string
  ): {
    readonly descriptor: PluginViewDescriptor;
    readonly rootPath?: string;
  } | null => {
    const builtIn = builtInPlugins.get(canonicalId);
    if (builtIn) {
      if (!builtInPlugins.isEnabled(canonicalId)) {
        return null;
      }
      const match = builtInPlugins
        .listViewDescriptors(builtIn)
        .find((d) => d.viewId === viewId);
      return match ? { descriptor: match, rootPath: builtIn.rootPath } : null;
    }

    for (const { record, snapshot } of pluginService.listLoadedRecords()) {
      if (record.canonicalId !== canonicalId) {
        continue;
      }
      if (!record.enabled || record.status !== "active") {
        return null;
      }
      const match = viewDescriptorsFromManifest({
        manifest: snapshot.manifest,
        installId: record.installId,
        canonicalId: record.canonicalId,
        origin: record.kind === "plugin" ? "plugin" : "registry",
        scope: "operator",
        disabledComponents: new Set(record.disabledComponents),
      }).find((d) => d.viewId === viewId);
      return match ? { descriptor: match, rootPath: snapshot.rootPath } : null;
    }
    return null;
  };

  return {
    async listSessionViews(sessionId: string): Promise<PluginViewDescriptor[]> {
      const ctx = resolveSessionScope
        ? await resolveSessionScope(sessionId)
        : null;
      return listAllViewDescriptors(
        ctx ? { botPlugins: ctx.botPlugins } : undefined
      ).filter((d) => d.slot === "toolView" || d.slot === "panelTab");
    },

    listOperatorPages(): PluginViewDescriptor[] {
      return listAllViewDescriptors().filter(
        (d) => d.slot === "page" && d.scope === "operator"
      );
    },

    /** Match an executed MCP tool call to a declared `ui.toolView` or `_meta.ui.resourceUri`. */
    captureToolViewSnapshot(input: {
      readonly sessionId: string;
      readonly serverCanonicalId?: string;
      readonly serverKey?: string;
      readonly serverName: string;
      readonly toolName: string;
      readonly toolMeta?: Record<string, unknown>;
      readonly toolInput: unknown;
      readonly redactedResult: CallToolResult;
    }): PluginViewUiRef | undefined {
      const descriptors = listAllViewDescriptors();
      const matched = descriptors.find((d) => {
        if (d.slot !== "toolView") {
          return false;
        }
        if (
          input.serverCanonicalId !== undefined &&
          d.canonicalId !== input.serverCanonicalId
        ) {
          return false;
        }
        if (
          input.serverKey !== undefined &&
          d.serverKey !== undefined &&
          d.serverKey !== input.serverKey
        ) {
          return false;
        }
        return d.tools?.includes(input.toolName) ?? false;
      });

      const metaUi = input.toolMeta?.ui as
        | { resourceUri?: unknown }
        | undefined;
      const resourceUri =
        typeof metaUi?.resourceUri === "string"
          ? metaUi.resourceUri
          : matched?.entry.startsWith("ui://")
            ? matched.entry
            : undefined;

      if (!matched && !resourceUri) {
        return undefined;
      }

      const canonicalId =
        matched?.canonicalId ??
        input.serverCanonicalId ??
        `mcp:${input.serverName}`;
      const viewId = matched?.viewId ?? input.toolName;
      const serverKey =
        matched?.serverKey ?? input.serverKey ?? input.serverName;

      const entry = matched?.entry ?? resourceUri!;
      const trust = matched?.trust ?? "plugin";
      const snapshot = snapshots.save({
        sessionId: input.sessionId,
        canonicalId,
        viewId,
        serverKey,
        toolName: input.toolName,
        entry,
        ...(resourceUri === undefined ? {} : { resourceUri }),
        trust,
        toolInput: input.toolInput,
        result: input.redactedResult,
      });
      if (!snapshot) {
        return undefined;
      }

      return {
        snapshotId: snapshot.snapshotId,
        viewHandle: buildViewHandle(canonicalId, viewId, snapshot.snapshotId),
        ...(matched?.installId === undefined
          ? {}
          : { installId: matched.installId }),
        canonicalId,
        viewId,
        title: matched?.title ?? input.toolName,
        entry,
        ...(resourceUri === undefined ? {} : { resourceUri }),
        trust,
        serverKey,
        serverName: input.serverName,
        toolName: input.toolName,
        ...(matched?.allowedTools === undefined
          ? {}
          : { allowedTools: matched.allowedTools }),
        ...(matched?.csp === undefined ? {} : { csp: matched.csp }),
        ...(matched?.permissions === undefined
          ? {}
          : { permissions: matched.permissions }),
        ...(matched?.prefersBorder === undefined
          ? {}
          : { prefersBorder: matched.prefersBorder }),
      };
    },

    resolveViewTarget(input: {
      readonly sessionId?: string;
      readonly canonicalId: string;
      readonly viewId: string;
      readonly snapshotId?: string;
    }): {
      readonly installId?: string;
      readonly canonicalId: string;
      readonly viewId: string;
      readonly entry: string;
      readonly resourceUri?: string;
      readonly trust: "plugin" | "untrusted-content";
      readonly serverKey?: string;
      readonly allowedTools?: readonly string[];
      readonly csp?: PluginViewDescriptor["csp"];
      readonly rootPath?: string;
    } | null {
      const found = findViewWithRoot(input.canonicalId, input.viewId);
      if (found) {
        const { descriptor, rootPath } = found;
        return {
          ...(descriptor.installId === undefined
            ? {}
            : { installId: descriptor.installId }),
          canonicalId: descriptor.canonicalId,
          viewId: descriptor.viewId,
          entry: descriptor.entry,
          ...(descriptor.entry.startsWith("ui://")
            ? { resourceUri: descriptor.entry }
            : {}),
          trust: descriptor.trust,
          ...(descriptor.serverKey === undefined
            ? {}
            : { serverKey: descriptor.serverKey }),
          ...(descriptor.allowedTools === undefined
            ? {}
            : { allowedTools: descriptor.allowedTools }),
          ...(descriptor.csp === undefined ? {} : { csp: descriptor.csp }),
          ...(rootPath === undefined ? {} : { rootPath }),
        };
      }
      if (input.sessionId === undefined || input.snapshotId === undefined) {
        return null;
      }
      const snapshot = snapshots.get(input.sessionId, input.snapshotId);
      if (
        !snapshot ||
        snapshot.canonicalId !== input.canonicalId ||
        snapshot.viewId !== input.viewId ||
        snapshot.entry === undefined
      ) {
        return null;
      }
      return {
        canonicalId: snapshot.canonicalId,
        viewId: snapshot.viewId,
        entry: snapshot.entry,
        ...(snapshot.resourceUri === undefined
          ? {}
          : { resourceUri: snapshot.resourceUri }),
        trust: snapshot.trust ?? "plugin",
        serverKey: snapshot.serverKey,
      };
    },

    createRenderTicket(input: {
      readonly sessionId?: string;
      readonly canonicalId: string;
      readonly viewId: string;
      readonly snapshotId?: string;
      readonly approvedDomains?: readonly string[];
      readonly serverOrigin?: string;
      readonly htmlContent?: string;
      readonly useProxyWrapper?: boolean;
    }): {
      readonly ticket: string;
      readonly renderUrl: string;
      readonly trust: "plugin" | "untrusted-content";
      readonly expiresAt: number;
    } | null {
      const target = this.resolveViewTarget({
        ...(input.sessionId === undefined
          ? {}
          : { sessionId: input.sessionId }),
        canonicalId: input.canonicalId,
        viewId: input.viewId,
        ...(input.snapshotId === undefined
          ? {}
          : { snapshotId: input.snapshotId }),
      });
      if (!target) {
        return null;
      }

      const ticket = tickets.mint({
        ...(input.sessionId === undefined
          ? {}
          : { sessionId: input.sessionId }),
        ...(target.installId === undefined
          ? {}
          : { installId: target.installId }),
        canonicalId: target.canonicalId,
        viewId: target.viewId,
        entry: target.entry,
        ...(target.rootPath === undefined ? {} : { rootPath: target.rootPath }),
        trust: target.trust,
        ...(target.serverKey === undefined
          ? {}
          : { serverKey: target.serverKey }),
        ...(target.resourceUri === undefined
          ? {}
          : { resourceUri: target.resourceUri }),
        ...(target.allowedTools === undefined
          ? {}
          : { allowedTools: target.allowedTools }),
        ...(target.csp === undefined ? {} : { csp: target.csp }),
        approvedDomains: input.approvedDomains ?? [],
        ...(input.serverOrigin === undefined
          ? {}
          : { serverOrigin: input.serverOrigin }),
        ...(input.htmlContent === undefined
          ? {}
          : { htmlContent: input.htmlContent }),
      });

      const base = `/api/plugin-sandbox/render/${encodeURIComponent(ticket.ticket)}`;
      return {
        ticket: ticket.ticket,
        renderUrl: input.useProxyWrapper ? `${base}?proxy=1` : base,
        trust: target.trust,
        expiresAt: ticket.expiresAt,
      };
    },

    getToolSnapshot(sessionId: string, snapshotId: string) {
      return snapshots.get(sessionId, snapshotId);
    },

    /**
     * Authorize and dispatch a `tools/call` originating from a sandboxed Plugin View.
     *
     * Enforces:
     * 1. Owning plugin must exist and be enabled (and not quarantined).
     * 2. Target server must belong to the owning plugin (or its declared server key).
     * 3. For `trust === "untrusted-content"`, `toolName` must be in `allowedTools`.
     */
    async callViewTool(input: {
      readonly sessionId?: string;
      readonly canonicalId: string;
      readonly viewId: string;
      readonly serverKey?: string;
      readonly toolName: string;
      readonly args: Record<string, unknown>;
    }): Promise<
      | { readonly ok: true; readonly result: CallToolResult }
      | {
          readonly ok: false;
          readonly code: "NOT_FOUND" | "PERMISSION_DENIED" | "UNAVAILABLE";
          readonly message: string;
        }
    > {
      const found = findViewWithRoot(input.canonicalId, input.viewId);
      if (!found) {
        return {
          ok: false,
          code: "NOT_FOUND",
          message: `Plugin View "${input.canonicalId}:${input.viewId}" is not active.`,
        };
      }

      const { descriptor } = found;
      const targetServerKey = input.serverKey ?? descriptor.serverKey;
      if (!targetServerKey) {
        return {
          ok: false,
          code: "PERMISSION_DENIED",
          message: "This Plugin View has no bound MCP server.",
        };
      }

      if (
        descriptor.serverKey !== undefined &&
        targetServerKey !== descriptor.serverKey
      ) {
        return {
          ok: false,
          code: "PERMISSION_DENIED",
          message: `Plugin View may only call tools on its owning server "${descriptor.serverKey}".`,
        };
      }

      const bareTool =
        splitMcpToolName(input.toolName)?.toolName ?? input.toolName;
      if (descriptor.trust === "untrusted-content") {
        const allowlist = descriptor.allowedTools ?? [];
        if (
          !allowlist.includes(bareTool) &&
          !allowlist.includes(input.toolName)
        ) {
          return {
            ok: false,
            code: "PERMISSION_DENIED",
            message: `Tool "${bareTool}" is not in allowedTools for untrusted-content view "${descriptor.viewId}".`,
          };
        }
      }

      if (!callAuthorizedTool) {
        return {
          ok: false,
          code: "UNAVAILABLE",
          message: "Tool execution dispatcher is not configured.",
        };
      }

      try {
        const result = await callAuthorizedTool({
          ...(input.sessionId === undefined
            ? {}
            : { sessionId: input.sessionId }),
          canonicalId: descriptor.canonicalId,
          serverKey: targetServerKey,
          toolName: bareTool,
          args: input.args,
        });
        return { ok: true, result };
      } catch (error) {
        return {
          ok: false,
          code: "UNAVAILABLE",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },

    updateModelContext(input: {
      readonly sessionId: string;
      readonly viewKey: string;
      readonly canonicalId?: string;
      readonly title: string;
      readonly content: string;
    }) {
      return modelContext.set(input);
    },

    listModelContext(sessionId: string): PluginViewModelContextEntry[] {
      return modelContext.list(sessionId);
    },

    clearModelContext(sessionId: string, viewKey?: string): void {
      modelContext.clear(sessionId, viewKey);
    },

    deleteSession(sessionId: string): void {
      snapshots.deleteSession(sessionId);
      modelContext.deleteSession(sessionId);
    },
  };
}

export type PluginCanvasService = ReturnType<typeof createPluginCanvasService>;
