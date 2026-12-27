import { createPresentDeliverableTool } from "../../tools/present-deliverable";
import { Capabilities } from "../capabilities";
import type { ExtensionAPI, ExtensionOptions } from "../types";
import { Extension } from "../types";

const DEFAULT_OPTIONS: ExtensionOptions = { id: "deliverables" };

const HEADING = "## Outputs (Deliverables)";

const MAIN_GUIDANCE = `${HEADING}

Use \`present-deliverable\` whenever you deliver a finished static file or bundle for the Operator to inspect in Outputs (images, audio, video, PDF, Markdown, CSV/TSV, code files, Office documents, or read-only static HTML reports).
- Reuse the same \`key\` when iterating on a Deliverable so v1, v2, and v3 stay in one version chain.
- Use a new \`key\` when pivoting to a different file output.
- For interactive React or stateful web applications, use the active Artifact plugin (such as \`@aify/artifacts\`) instead of \`present-deliverable\`.
- When a Subagent reports presented Deliverables in its completion notice, use \`adoptFrom\` to surface chosen ones in the main Outputs panel.`;

const SUBAGENT_GUIDANCE = `${HEADING}

Use \`present-deliverable\` to submit final static files (images, audio, video, PDF, CSV/TSV, code, or read-only static HTML reports) you produce so the parent session receives a structured list on settlement.`;

/**
 * Always-on kernel extension registering `present-deliverable` and usage guidance
 * whenever a Deliverable store port is bound on the session environment.
 */
export class DeliverablesExtension extends Extension {
  constructor(options: ExtensionOptions = DEFAULT_OPTIONS) {
    super(options);
  }

  init(api: ExtensionAPI): void {
    const env = api.environment;
    if (env.deliverables === undefined) {
      return;
    }

    const subagents = api.optional(Capabilities.subagents);
    const isSubagent = env.isSubagent === true;

    api.tool(
      "present-deliverable",
      createPresentDeliverableTool({
        sessionId: env.sessionId,
        ...(env.blobOwnerSessionId === undefined
          ? {}
          : { blobOwnerSessionId: env.blobOwnerSessionId }),
        botId: env.botId ?? "default",
        sessionDir: env.sessionDir,
        primaryProjectDir: env.primaryProjectDir,
        projectDirs: env.projectDirs,
        ...(env.botWorkspaceDir === undefined
          ? {}
          : { botWorkspaceDir: env.botWorkspaceDir }),
        sandbox: env.sandbox,
        deliverables: env.deliverables,
        ...(subagents === undefined ? {} : { subagents }),
        isSubagent,
      }),
      { dynamic: false }
    );

    api.instructionsSection({
      id: `${this.id}:guidance`,
      priority: 55,
      render: () => (isSubagent ? SUBAGENT_GUIDANCE : MAIN_GUIDANCE),
      renderForSubagent: () => SUBAGENT_GUIDANCE,
    });
  }
}
