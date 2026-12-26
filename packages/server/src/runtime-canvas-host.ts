import type { PluginHookExtension, RunnerStartReport } from "@workspace/agent";
import type { ApprovalPolicy } from "@workspace/agent-client";

import type { PluginModelContextStore } from "./plugin/canvas/model-context-store";
import type {
  PluginRenderAuthority,
  PluginRenderTicketAuthority,
} from "./plugin/canvas/render-authority";

interface RuntimeHookHost {
  readonly environment: Parameters<
    PluginHookExtension["init"]
  >[0]["environment"];
  readonly approvalPolicy: ApprovalPolicy;
}

/** Attach the session's existing sandbox and approval context to an on-demand hook evaluation. */
export function wireHookExtension(
  extension: PluginHookExtension,
  host: RuntimeHookHost
): void {
  extension.setCanvasHost(host);
}

/** The host services exposed beyond the runner and repository handles. */
export interface ServerRuntimeServices {
  readonly pluginRenderAuthority: PluginRenderAuthority;
  readonly pluginModelContext: PluginModelContextStore;
  readonly bindRenderAuthority: (
    ticketId: string,
    authority: PluginRenderTicketAuthority
  ) => void;
}

export type RuntimeStartReport = RunnerStartReport;
