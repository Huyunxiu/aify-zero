import { createBotTools } from "../../tools/bots";
import { Capabilities } from "../capabilities";
import type { BotToolsPort } from "../capabilities";
import type { ExtensionAPI, ExtensionOptions } from "../types";
import { Extension } from "../types";

export interface BotsToolsExtensionOptions extends ExtensionOptions {
  /** The host's Bot management surface. The extension never reads the Bot store. */
  bots: BotToolsPort;
}

/** The heading every variant of this section carries. */
const HEADING = "## Bot management";

const BOTS_GUIDANCE = `${HEADING}

You can read and change Bots: \`list-bots\`, \`get-bot\`, \`create-bot\`, and \`update-bot\`.

- Call \`list-bots({ includeOptions: true })\` before a call that names a Project, a Model, a global Skill, or a global MCP Server. It returns the values those fields accept.
- A change takes effect on the next Run of that Bot's sessions, not in this Run.
- Everyday configuration is writable: the name, the instructions, the model, the Default Project, the Approval Policy, the tool groups, the skills, the global MCP selection, the Delegation policy, and the compaction override.
- The environment, the sandbox, the private MCP Servers, the workspace path, and the avatar are read-only. The Operator sets them in the Bot settings.
- \`create-bot\` always creates a custom Bot with Bot management off. \`update-bot\` cannot turn Bot management on. It cannot set a Default Approval Policy that is looser than this session's policy.`;

/**
 * The Bot management extension: it registers the four Bot tools.
 *
 * The host builds the port, so this package never learns where a Bot is stored
 * or which fields are secret. The Approval Policy is read through the capability
 * at call time: a person can change it during the session, and a write must use
 * the policy in force when it runs.
 */
export class BotsToolsExtension extends Extension {
  readonly #bots: BotToolsPort;

  constructor(options: BotsToolsExtensionOptions) {
    super(options);
    this.#bots = options.bots;
  }

  init(api: ExtensionAPI): void {
    const approvalPolicy = api.use(Capabilities.approvalPolicy);
    const tools = createBotTools({
      bots: this.#bots,
      approvalPolicy,
    });

    for (const [name, botTool] of Object.entries(tools)) {
      api.tool(name, botTool);
    }

    api.instructionsSection({
      id: `${this.id}:guidance`,
      // With the other tool guidance: it describes what this Run can do.
      priority: 50,
      render: () => BOTS_GUIDANCE,
      // A subagent never receives these tools, so the section tells it nothing.
      renderForSubagent: () => "",
    });
  }
}
