import { createTraceTools } from "../../tools/trace";
import type { TraceQueryPort } from "../../trace/query-port";
import type { ExtensionAPI, ExtensionOptions } from "../types";
import { Extension } from "../types";

export interface TraceToolsExtensionOptions extends ExtensionOptions {
  /** Host-supplied read-only Trace query port. */
  readonly traceQuery: TraceQueryPort;
}

const TRACE_GUIDANCE = `## Trace analysis

You have three read-only tools to inspect session latency, token usage, retries, tool outputs, sidecars, and subagent trees: \`trace-overview\`, \`trace-query\`, and \`trace-inspect\`.

- Start with \`trace-overview\` to see active duration vs human approval wait time, Self vs Total token spend, cache hit rate, slowest tools, largest outputs, and recent errors.
- Pass \`sessionId: "list-recent"\` to \`trace-overview\` to find other recent sessions when analyzing past runs.
- Use \`trace-query\` to filter spans by kind, tool name, status, duration, or token count, then call \`trace-inspect\` only on specific spans that need raw payload inspection.`;

/**
 * Registers the three read-only AI self-analysis tools on a session.
 */
export class TraceToolsExtension extends Extension {
  readonly #traceQuery: TraceQueryPort;

  constructor(options: TraceToolsExtensionOptions) {
    super(options);
    this.#traceQuery = options.traceQuery;
  }

  init(api: ExtensionAPI): void {
    const currentSessionId = api.environment.sessionId;
    const tools = createTraceTools({
      query: this.#traceQuery,
      currentSessionId,
    });

    for (const [name, traceTool] of Object.entries(tools)) {
      api.tool(name, traceTool);
    }

    api.instructionsSection({
      id: `${this.id}:guidance`,
      priority: 50,
      render: () => TRACE_GUIDANCE,
      renderForSubagent: (availableTools) =>
        availableTools.includes("trace-overview") ? TRACE_GUIDANCE : "",
    });
  }
}
