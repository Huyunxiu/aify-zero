import { createHash, randomUUID } from "node:crypto";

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
import type {
  PluginRenderTicketStore,
  StaticDeliverableTicketBinding,
} from "./render-ticket";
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
  type ViewBinding = {
    readonly sessionId: string;
    readonly canonicalId: string;
    readonly viewId: string;
    readonly serverKey: string;
    readonly rootPath: string;
    readonly snapshotId?: string;
  };
  const bindings = new Map<string, ViewBinding>();

  const buildPluginViewDescriptors = (
    sessionId?: string
  ): {
    descriptors: (PluginViewDescriptor & { rootPath?: string })[];
    roots: Map<string, string>;
  } => {
    const descriptors = listAllViewDescriptors();
    const roots = new Map<string, string>();
    for (const def of builtInPlugins.list()) {
      if (def.rootPath !== undefined) {
        roots.set(`builtin:${def.canonicalId}`, def.rootPath);
      } else {
        roots.set(`builtin:${def.canonicalId}`, def.dataDir);
      }
    }
    for (const { record, snapshot } of pluginService.listLoadedRecords()) {
      roots.set(record.installId, snapshot.rootPath);
    }
    void sessionId;
    return {
      descriptors: descriptors.map((d) => ({
        ...d,
        ...(d.installId === undefined
          ? {}
          : { rootPath: roots.get(d.installId) }),
        ...(d.installId === undefined ? {} : { serverKey: d.serverKey }),
      })),
      roots,
    };
  };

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
      ).filter(
        (d) =>
          d.slot === "toolView" ||
          d.slot === "panelTab" ||
          d.slot === "fileViewer"
      );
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
      readonly rootPath?: string;
      readonly serverName: string;
      readonly toolName: string;
      readonly toolMeta?: Record<string, unknown>;
      readonly toolInput: unknown;
      readonly redactedResult: CallToolResult;
    }): PluginViewUiRef | undefined {
      const viewRoot = buildPluginViewDescriptors(input.sessionId);
      const matched = viewRoot.descriptors.find((d) => {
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

      const canonicalId =
        matched?.canonicalId ??
        input.serverCanonicalId ??
        `mcp:${input.serverName}`;
      const declaredView =
        matched === undefined && resourceUri === undefined
          ? findViewWithRoot(canonicalId, input.toolName)
          : null;
      if (
        declaredView !== null &&
        input.serverKey !== undefined &&
        input.serverKey !== declaredView.descriptor.serverKey
      ) {
        return undefined;
      }
      if (!matched && !resourceUri && !declaredView) {
        return undefined;
      }
      const viewId = matched?.viewId ?? input.toolName;
      const serverKey =
        matched?.serverKey ?? input.serverKey ?? input.serverName;

      const entry =
        matched?.entry ??
        resourceUri ??
        (declaredView !== null
          ? `plugin-canvas://${canonicalId}/${viewId}`
          : undefined);
      if (entry === undefined) {
        return undefined;
      }
      const trust =
        matched?.trust ?? declaredView?.descriptor.trust ?? "plugin";
      const allowedTools =
        matched?.allowedTools ?? declaredView?.descriptor.allowedTools;
      const rootPath =
        input.rootPath ??
        matched?.rootPath ??
        (matched === undefined
          ? findViewWithRoot(canonicalId, viewId)?.rootPath
          : buildPluginViewDescriptors().roots.get(matched.installId ?? "")) ??
        "";
      const snapshot = snapshots.save({
        sessionId: input.sessionId,
        canonicalId,
        viewId,
        serverKey,
        toolName: input.toolName,
        entry,
        ...(resourceUri === undefined ? {} : { resourceUri }),
        ...(allowedTools === undefined ? {} : { allowedTools }),
        trust,
        ...(rootPath === "" ? {} : { rootPath }),
        toolInput: input.toolInput,
        result: input.redactedResult,
      });
      if (!snapshot) {
        return undefined;
      }
      const captured = {
        sessionId: input.sessionId,
        canonicalId,
        viewId,
        serverKey,
        ...(allowedTools === undefined ? {} : { allowedTools }),
        trust,
        ...(matched?.rootPath === undefined
          ? {}
          : { rootPath: matched.rootPath }),
      };
      const bindingKey = randomUUID();
      snapshots.setCaptureBinding(input.sessionId, bindingKey, {
        ...captured,
        rootPath,
      });
      return {
        bindingId: bindingKey,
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
        ...(rootPath === "" ? {} : { rootPath }),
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
      readonly permissions?: readonly string[];
      readonly sessionId?: string;
    } | null {
      const found = findViewWithRoot(input.canonicalId, input.viewId);
      if (found) {
        // Emit only the view contract, not the filesystem location.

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
          ...(input.sessionId === undefined
            ? {}
            : { sessionId: input.sessionId }),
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
        ...(snapshot.allowedTools === undefined
          ? {}
          : { allowedTools: snapshot.allowedTools }),
        ...(snapshot.rootPath === undefined
          ? {}
          : { rootPath: snapshot.rootPath }),
      };
    },

    createStandaloneTicket(input: {
      readonly canonicalId: string;
      readonly viewId: string;
      readonly approvedDomains?: readonly string[];
      readonly htmlContent?: string;
      readonly serverOrigin?: string;
      readonly useProxyWrapper?: boolean;
    }): {
      readonly ticket: string;
      readonly renderUrl: string;
      readonly trust: "plugin" | "untrusted-content";
      readonly expiresAt: number;
      readonly bindingAuthority: string;
      readonly rootPath?: string;
      readonly entry: string;
      readonly serverKey?: string;
      readonly canonicalId: string;
      readonly viewId: string;
    } | null {
      const found = findViewWithRoot(input.canonicalId, input.viewId);
      if (!found) {
        return null;
      }
      const { descriptor, rootPath } = found;
      const { trust } = descriptor;
      const hasAssets =
        builtInPlugins.get(descriptor.canonicalId)?.assetsRoot !== undefined;
      const ticket = tickets.mint({
        canonicalId: descriptor.canonicalId,
        viewId: descriptor.viewId,
        entry: descriptor.entry,
        trust,
        ...(hasAssets ? { allowBuiltinAssets: true } : {}),
        ...(rootPath === undefined ? {} : { rootPath }),
        ...(descriptor.serverKey === undefined
          ? {}
          : { serverKey: descriptor.serverKey }),
        ...(descriptor.entry.startsWith("ui://")
          ? { resourceUri: descriptor.entry }
          : {}),
        approvedDomains:
          trust === "plugin" ? (input.approvedDomains ?? []) : [],
        ...(trust === "plugin" && input.htmlContent !== undefined
          ? { htmlContent: input.htmlContent }
          : {}),
      });
      const base = `/api/plugin-sandbox/render/${encodeURIComponent(ticket.ticket)}`;
      return {
        ticket: ticket.ticket,
        renderUrl: input.useProxyWrapper ? `${base}?proxy=1` : base,
        trust,
        expiresAt: ticket.expiresAt,
        canonicalId: ticket.canonicalId,
        viewId: ticket.viewId,
        bindingAuthority: `${descriptor.canonicalId}:`,
        entry: descriptor.entry,
        ...(rootPath === undefined ? {} : { rootPath }),
        ...(descriptor.serverKey === undefined
          ? {}
          : { serverKey: descriptor.serverKey }),
      };
    },

    /** Mint a session-bound frame for a declared panel tab, which has no tool snapshot. */
    async createPanelTabTicket(input: {
      readonly sessionId: string;
      readonly canonicalId: string;
      readonly viewId: string;
      readonly approvedDomains?: readonly string[];
      readonly serverOrigin?: string;
      readonly htmlContent?: string;
      readonly useProxyWrapper?: boolean;
      readonly fileViewerTarget?: StaticDeliverableTicketBinding;
    }): Promise<{
      readonly ticket: string;
      readonly renderUrl: string;
      readonly fileUrl?: string;
      readonly trust: "plugin" | "untrusted-content";
      readonly expiresAt: number;
      readonly bindingAuthority: string;
      readonly rootPath?: string;
      readonly serverKey?: string;
      readonly installId?: string;
      readonly entry: string;
      readonly resourceUri?: string;
      readonly allowedTools?: readonly string[];
      readonly csp?: PluginViewDescriptor["csp"];
      readonly permissions?: readonly string[];
      readonly canonicalId: string;
      readonly viewId: string;
    } | null> {
      const sessionViews = await this.listSessionViews(input.sessionId);
      const expectedSlot =
        input.fileViewerTarget !== undefined ? "fileViewer" : "panelTab";
      const listed = sessionViews.find(
        (view) =>
          view.slot === expectedSlot &&
          view.canonicalId === input.canonicalId &&
          view.viewId === input.viewId
      );
      if (!listed) {
        return null;
      }
      const descriptor = buildPluginViewDescriptors(
        input.sessionId
      ).descriptors.find(
        (view) =>
          view.slot === listed.slot &&
          view.installId === listed.installId &&
          view.canonicalId === input.canonicalId &&
          view.viewId === input.viewId
      );
      if (!descriptor) {
        return null;
      }
      const resourceUri = descriptor.entry.startsWith("ui://")
        ? descriptor.entry
        : undefined;
      const hasAssets =
        builtInPlugins.get(descriptor.canonicalId)?.assetsRoot !== undefined;
      const ticket = tickets.mint({
        sessionId: input.sessionId,
        ...(descriptor.installId === undefined
          ? {}
          : { installId: descriptor.installId }),
        canonicalId: descriptor.canonicalId,
        viewId: descriptor.viewId,
        entry: descriptor.entry,
        trust: descriptor.trust,
        ...(hasAssets ? { allowBuiltinAssets: true } : {}),
        ...(descriptor.rootPath === undefined
          ? {}
          : { rootPath: descriptor.rootPath }),
        ...(descriptor.serverKey === undefined
          ? {}
          : { serverKey: descriptor.serverKey }),
        ...(resourceUri === undefined ? {} : { resourceUri }),
        ...(descriptor.allowedTools === undefined
          ? {}
          : { allowedTools: descriptor.allowedTools }),
        ...(descriptor.csp === undefined ? {} : { csp: descriptor.csp }),
        ...(descriptor.permissions === undefined
          ? {}
          : { permissions: descriptor.permissions }),
        ...(input.htmlContent === undefined
          ? {}
          : { htmlContent: input.htmlContent }),
        ...(input.serverOrigin === undefined
          ? {}
          : { serverOrigin: input.serverOrigin }),
        ...(listed.slot === "fileViewer" && input.fileViewerTarget !== undefined
          ? { fileViewerTarget: input.fileViewerTarget }
          : {}),
        approvedDomains:
          descriptor.trust === "plugin" ? (input.approvedDomains ?? []) : [],
      });
      const base = `/api/plugin-sandbox/render/${encodeURIComponent(ticket.ticket)}`;
      return {
        ...ticket,
        renderUrl: input.useProxyWrapper ? `${base}?proxy=1` : base,
        ...(listed.slot === "fileViewer" && input.fileViewerTarget !== undefined
          ? { fileUrl: `${base}/__file` }
          : {}),
        bindingAuthority: `${descriptor.canonicalId}:`,
        canonicalId: ticket.canonicalId,
        viewId: ticket.viewId,
        serverKey: descriptor.serverKey,
        ...(descriptor.installId === undefined
          ? {}
          : { installId: descriptor.installId }),
        ...(resourceUri === undefined ? {} : { resourceUri }),
        ...(descriptor.allowedTools === undefined
          ? {}
          : { allowedTools: descriptor.allowedTools }),
        ...(descriptor.csp === undefined ? {} : { csp: descriptor.csp }),
        ...(descriptor.permissions === undefined
          ? {}
          : { permissions: descriptor.permissions }),
      };
    },

    createRenderTicket(input: {
      readonly sessionId?: string;
      readonly ancestorSessionIds?: readonly string[];
      readonly canonicalId: string;
      readonly viewId: string;
      readonly snapshotId?: string;
      readonly approvedDomains?: readonly string[];
      readonly serverOrigin?: string;
      readonly htmlContent?: string;
      readonly bindingId?: string;
      readonly useProxyWrapper?: boolean;
    }): {
      readonly ticket: string;
      readonly renderUrl: string;
      readonly trust: "plugin" | "untrusted-content";
      readonly expiresAt: number;
      readonly bindingAuthority: string;
      readonly rootPath?: string;
      readonly serverKey?: string;
      readonly installId?: string;
      readonly entry: string;
      readonly resourceUri?: string;
      readonly allowedTools?: readonly string[];
      readonly csp?: PluginViewDescriptor["csp"];
      readonly permissions?: readonly string[];
      readonly canonicalId: string;
      readonly viewId: string;
    } | null {
      if (input.bindingId === undefined) {
        if (input.sessionId !== undefined) {
          const found = findViewWithRoot(input.canonicalId, input.viewId);
          if (!found || found.descriptor.slot !== "panelTab") {
            return null;
          }
          const { descriptor, rootPath } = found;
          const hasAssets =
            builtInPlugins.get(descriptor.canonicalId)?.assetsRoot !==
            undefined;
          const bindingId = randomUUID();
          bindings.set(bindingId, {
            sessionId: input.sessionId,
            canonicalId: descriptor.canonicalId,
            viewId: descriptor.viewId,
            serverKey: descriptor.serverKey ?? "",
            rootPath: rootPath ?? "",
          });
          const ticket = tickets.mint({
            sessionId: input.sessionId,
            ...(descriptor.installId === undefined
              ? {}
              : { installId: descriptor.installId }),
            canonicalId: descriptor.canonicalId,
            viewId: descriptor.viewId,
            entry: descriptor.entry,
            trust: descriptor.trust,
            bindingId,
            ...(hasAssets ? { allowBuiltinAssets: true } : {}),
            ...(rootPath === undefined ? {} : { rootPath }),
            ...(descriptor.serverKey === undefined
              ? {}
              : { serverKey: descriptor.serverKey }),
            ...(descriptor.allowedTools === undefined
              ? {}
              : { allowedTools: descriptor.allowedTools }),
            ...(descriptor.csp === undefined ? {} : { csp: descriptor.csp }),
            approvedDomains:
              descriptor.trust === "plugin"
                ? (input.approvedDomains ?? [])
                : [],
          });
          const base = `/api/plugin-sandbox/render/${encodeURIComponent(ticket.ticket)}`;
          return {
            ...ticket,
            renderUrl: input.useProxyWrapper ? `${base}?proxy=1` : base,
            bindingAuthority: `panel:${bindingId}`,
            canonicalId: ticket.canonicalId,
            viewId: ticket.viewId,
            ...(descriptor.serverKey === undefined
              ? {}
              : { serverKey: descriptor.serverKey }),
            ...(descriptor.installId === undefined
              ? {}
              : { installId: descriptor.installId }),
            ...(descriptor.allowedTools === undefined
              ? {}
              : { allowedTools: descriptor.allowedTools }),
            ...(descriptor.csp === undefined ? {} : { csp: descriptor.csp }),
            ...(descriptor.permissions === undefined
              ? {}
              : { permissions: descriptor.permissions }),
          };
        }
        return this.createStandaloneTicket(input);
      }
      if (input.sessionId === undefined) {
        return null;
      }
      const ancestorSessionIds = input.ancestorSessionIds ?? [];
      let captured = snapshots.getCaptureBinding(
        input.sessionId,
        input.bindingId
      );
      if (captured === undefined) {
        for (const ancestorSessionId of ancestorSessionIds) {
          captured = snapshots.getCaptureBinding(
            ancestorSessionId,
            input.bindingId
          );
          if (captured !== undefined) {
            break;
          }
        }
      }
      // One capture can back several frames: inline, panel, fullscreen, or a
      // React render replay. Each ticket still gets its own render authority.
      const bound = bindings.get(input.bindingId);
      if (!captured && !bound) {
        return null;
      }
      const original = (bound ?? captured)!;
      if (
        (original.sessionId !== input.sessionId &&
          !ancestorSessionIds.includes(original.sessionId)) ||
        original.canonicalId !== input.canonicalId ||
        original.viewId !== input.viewId
      ) {
        return null;
      }
      const live = this.resolveViewTarget({
        sessionId: input.sessionId,
        canonicalId: original.canonicalId,
        viewId: original.viewId,
        ...(captured !== undefined && input.snapshotId !== undefined
          ? { snapshotId: input.snapshotId }
          : {}),
      });
      if (!live) {
        return null;
      }
      if (captured && live.serverKey !== captured.serverKey) {
        return null;
      }
      if (
        captured &&
        findViewWithRoot(live.canonicalId, live.viewId) === null
      ) {
        return null;
      }
      const trust =
        captured !== undefined || live.trust === "untrusted-content"
          ? ("untrusted-content" as const)
          : (live.trust ?? ("plugin" as const));
      const snapshot =
        captured !== undefined && input.snapshotId !== undefined
          ? snapshots.get(input.sessionId, input.snapshotId)
          : null;
      const capturedResourceUri =
        snapshot?.canonicalId === live.canonicalId &&
        snapshot.viewId === live.viewId
          ? snapshot.resourceUri
          : undefined;
      const resourceUri = capturedResourceUri ?? live.resourceUri;
      const entry = resourceUri ?? live.entry;
      const rootPath =
        bound?.rootPath ??
        captured?.rootPath ??
        findViewWithRoot(live.canonicalId, live.viewId)?.rootPath;
      const bindingId = randomUUID();
      if (rootPath !== undefined) {
        bindings.set(bindingId, {
          sessionId: input.sessionId,
          canonicalId: captured?.canonicalId ?? live.canonicalId,
          viewId: captured?.viewId ?? live.viewId,
          serverKey: captured?.serverKey ?? live.serverKey ?? "",
          rootPath,
          ...(captured === undefined ? {} : { snapshotId: input.snapshotId }),
        });
      }
      const hasAssets =
        builtInPlugins.get(live.canonicalId)?.assetsRoot !== undefined;
      const ticket = tickets.mint({
        sessionId: input.sessionId,
        ...(live.installId === undefined ? {} : { installId: live.installId }),
        canonicalId: live.canonicalId,
        viewId: live.viewId,
        entry,
        trust,
        ...(hasAssets ? { allowBuiltinAssets: true } : {}),
        ...(resourceUri === undefined ? {} : { resourceUri }),
        ...(live.allowedTools === undefined
          ? {}
          : { allowedTools: live.allowedTools }),
        ...(live.csp === undefined ? {} : { csp: live.csp }),
        ...(trust === "untrusted-content" && input.htmlContent !== undefined
          ? { htmlContent: input.htmlContent }
          : {}),
        bindingId,
        ...(rootPath === undefined ? {} : { rootPath }),
        approvedDomains:
          trust === "plugin" ? (input.approvedDomains ?? []) : [],
      });
      const base = `/api/plugin-sandbox/render/${encodeURIComponent(ticket.ticket)}`;
      return {
        ...ticket,
        renderUrl: input.useProxyWrapper ? `${base}?proxy=1` : base,
        bindingAuthority: `${input.bindingId}:${bindingId}`,
        canonicalId: ticket.canonicalId,
        viewId: ticket.viewId,
        serverKey: live.serverKey,
        ...(live.installId === undefined ? {} : { installId: live.installId }),
        ...(resourceUri === undefined ? {} : { resourceUri }),
        ...(live.allowedTools === undefined
          ? {}
          : { allowedTools: live.allowedTools }),
        ...(live.csp === undefined ? {} : { csp: live.csp }),
      };
    },

    getViewBinding(
      canonicalId: string,
      viewId: string
    ): ViewBinding | undefined {
      for (const binding of bindings.values()) {
        if (binding.canonicalId === canonicalId && binding.viewId === viewId) {
          return binding;
        }
      }
      return undefined;
    },

    getToolSnapshot(
      sessionId: string,
      snapshotId: string,
      ancestorSessionIds: readonly string[] = []
    ) {
      return (
        snapshots.get(sessionId, snapshotId) ??
        ancestorSessionIds
          .map((ancestorSessionId) =>
            snapshots.get(ancestorSessionId, snapshotId)
          )
          .find((snapshot) => snapshot !== null) ??
        null
      );
    },

    /** Resolve only the host-issued authority that a page presents. */
    confirmMount(handle: string): ViewBinding | undefined {
      const binding = bindings.get(handle.slice(handle.indexOf(":") + 1));
      return binding === undefined
        ? undefined
        : this.getRenderAuthority(handle);
    },

    getRenderAuthority(handle: string): ViewBinding | undefined {
      return bindings.get(handle.slice(handle.indexOf(":") + 1));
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
      readonly bindingId?: string;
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
      const rec =
        input.bindingId === undefined || input.sessionId === undefined
          ? undefined
          : snapshots.getCaptureBinding(input.sessionId, input.bindingId);
      const bound =
        input.bindingId === undefined
          ? undefined
          : (bindings.get(input.bindingId) ?? rec);
      if (
        bound &&
        (!findViewWithRoot(bound.canonicalId, bound.viewId) ||
          bound.canonicalId !== input.canonicalId ||
          bound.viewId !== input.viewId)
      ) {
        return {
          ok: false,
          code: "NOT_FOUND",
          message: "Plugin View binding is no longer active.",
        };
      }
      const found = bound
        ? null
        : findViewWithRoot(input.canonicalId, input.viewId);
      if (!found && !bound) {
        return {
          ok: false,
          code: "NOT_FOUND",
          message: "Plugin View is not active.",
        };
      }
      if (bound && bound.sessionId !== input.sessionId) {
        return {
          ok: false,
          code: "PERMISSION_DENIED",
          message: "View binding belongs to another session.",
        };
      }
      const descriptor = found?.descriptor ?? {
        canonicalId: rec!.canonicalId,
        viewId: rec!.viewId,
        serverKey: rec!.serverKey,
        trust: rec?.trust ?? ("untrusted-content" as const),
        ...(rec?.allowedTools === undefined
          ? {}
          : { allowedTools: rec.allowedTools }),
      };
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
      for (const [key, value] of bindings) {
        if (value.sessionId === sessionId) {
          bindings.delete(key);
        }
      }
      tickets.deleteSession(sessionId);
      snapshots.deleteSession(sessionId);
      modelContext.deleteSession(sessionId);
    },
  };
}

export type PluginCanvasService = ReturnType<typeof createPluginCanvasService>;
