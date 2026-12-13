import { createAutomationTools } from "../../tools/automations";
import { Capabilities } from "../capabilities";
import type { ExtensionAPI, ExtensionOptions } from "../types";
import { Extension } from "../types";

const DEFAULT_OPTIONS: ExtensionOptions = { id: "automations-tools" };

/** The heading every variant of this section carries. */
const HEADING = "## Automations";

const AUTOMATIONS_GUIDANCE = `${HEADING}

You can manage this Bot's Automations: \`automation-create\`, \`automation-list\`, \`automation-update\`, and \`automation-delete\`.

- An Automation is a task that runs again and again on a cadence. A timer is not one: a timer wakes this chat once.
- Every Automation belongs to this Bot, not to this chat. \`automation-list\` shows them from any chat with the Bot.
- The prompt is the whole instruction of every run. A run reads it in a session that did not see this chat, so name the files, the checks, and the outcome.
- \`automation-delete\` deletes the runs too. Deleting this chat does not delete an Automation.`;

/**
 * The Automation management extension: it registers the four Automation tools.
 *
 * The host builds the port, so this package never learns where an Automation is
 * stored or how a firing starts a run. Without the port there is nothing to
 * manage, so the tools are absent rather than registered and always failing.
 */
export class AutomationsToolsExtension extends Extension {
  constructor(options: ExtensionOptions = DEFAULT_OPTIONS) {
    super(options);
  }

  init(api: ExtensionAPI): void {
    if (api.environment.automations === undefined) {
      return;
    }

    const approvalPolicy = api.use(Capabilities.approvalPolicy);
    const tools = createAutomationTools({
      agentContext: api.environment,
      approvalPolicy,
    });

    for (const [name, automationTool] of Object.entries(tools)) {
      api.tool(name, automationTool, { dynamic: false });
    }

    api.instructionsSection({
      id: `${this.id}:guidance`,
      // With the other tool guidance: it describes what this Run can do.
      priority: 50,
      render: () => AUTOMATIONS_GUIDANCE,
      // A Subagent never receives these tools, so the section tells it nothing.
      renderForSubagent: () => "",
    });
  }
}
