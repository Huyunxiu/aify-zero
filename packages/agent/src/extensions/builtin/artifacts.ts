import { createPresentArtifactTool } from "../../tools/present-artifact";
import { Capabilities } from "../capabilities";
import type { ExtensionAPI, ExtensionOptions } from "../types";
import { Extension } from "../types";

const DEFAULT_OPTIONS: ExtensionOptions = { id: "artifacts" };

const HEADING = "## Artifacts";

const MAIN_GUIDANCE = `${HEADING}

Use \`present-artifact\` whenever you deliver a finished image, gallery, interactive HTML (Generative UI), video, Markdown report, PDF, CSV, or Office document for the Operator to inspect.
- Reuse the same \`key\` when iterating on an Artifact so v1, v2, and v3 stay in one version chain.
- Use a new \`key\` when pivoting to a different deliverable.
- When a Subagent reports presented Artifacts in its completion notice, use \`adoptFrom\` to surface chosen ones in the main workbench.`;

const SUBAGENT_GUIDANCE = `${HEADING}

Use \`present-artifact\` to submit final images, HTML pages, videos, or documents you produce so the parent session receives a structured list on settlement.`;

/**
 * Registers the `present-artifact` tool and usage guidance when an Artifact store
 * port is bound on the session environment.
 */
export class ArtifactsExtension extends Extension {
  constructor(options: ExtensionOptions = DEFAULT_OPTIONS) {
    super(options);
  }

  init(api: ExtensionAPI): void {
    const env = api.environment;
    if (env.artifacts === undefined) {
      return;
    }

    const subagents = api.optional(Capabilities.subagents);
    const isSubagent = env.isSubagent === true;

    api.tool(
      "present-artifact",
      createPresentArtifactTool({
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
        artifacts: env.artifacts,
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
