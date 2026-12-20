import type { ApprovalPolicy } from "@workspace/agent-client";

import { renderApprovalNotice } from "../../approval";
import type {
  ExtensionAPI,
  ExtensionOptions,
  InstructionsSection,
} from "../types";
import { Extension } from "../types";

export type ApprovalPolicyExtensionOptions = ExtensionOptions & {
  /** The tier this session stored. */
  policy: ApprovalPolicy;
};

/**
 * Tells the model what the session's approval policy refuses.
 *
 * A refusal that says nothing costs a tool call to discover, and the model finds it by
 * trying something else. So the session says it up front, and the refusal repeats it
 * (see `TOOL_DENIED_TEXT` and the `output-denied` record). Sub sessions need no
 * registration of their own: they re-render the parent's sections.
 */
export class ApprovalPolicyExtension extends Extension {
  readonly #policy: ApprovalPolicy;

  constructor(options: ApprovalPolicyExtensionOptions) {
    super(options);
    this.#policy = options.policy;
  }

  init(api: ExtensionAPI): void {
    const notice = renderApprovalNotice(this.#policy);
    if (!notice) {
      return;
    }

    const section: InstructionsSection = {
      id: `${this.id}:approval`,
      // Right after the environment, which is the other set of facts about the
      // world this session runs in.
      priority: -5,
      render: () => notice,
      renderForSubagent: () =>
        renderApprovalNotice(this.#policy, { subagent: true }) ?? "",
    };

    api.instructionsSection(section);
  }
}
