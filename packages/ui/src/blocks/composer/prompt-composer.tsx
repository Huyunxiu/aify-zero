import type { ApprovalPolicy } from "@workspace/agent-client";
import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { PlusIcon } from "@workspace/ui/icons";
import type { ReactNode } from "react";

import { sameModel } from "../../lib/models";
import type { ModelOption } from "../../lib/models";
import { ApprovalPolicySelect } from "../approval/approval-policy-select";
import { ModelSelect } from "../model-select";
import { ComposerButton } from "./button";
import { Composer } from "./composer";
import type { ComposerDraft, ComposerQuestion } from "./composer-draft";
import { ComposerEditor } from "./editor";
import type { AgentCommand, AgentSkill } from "./editor";
import {
  ComposerAddAttachments,
  ComposerAttachments,
  ComposerFooter,
  ComposerTools,
} from "./parts";

export type PromptComposerProps = {
  /** Whether the selected Model can take an image. */
  acceptsImage?: boolean;
  approvalPolicy: ApprovalPolicy;
  /** Whether the Composer takes Attachments and draws the add menu. */
  attachments?: boolean;
  ariaLabel?: string;
  canSubmit?: boolean;
  className?: string;
  commands: AgentCommand[];
  draft: ComposerDraft;
  editorClassName?: string;
  focusRequest?: number;
  footerClassName?: string;
  /** The controls at the end of the footer, such as send or stop. */
  footerEnd?: ReactNode;
  inheritLabel?: string;
  inputGroupClassName?: string;
  invalid?: boolean;
  model?: ModelRef;
  modelEffort?: ModelEffort;
  models: ModelOption[];
  modelTriggerId?: string;
  multiple?: boolean;
  onApprovalPolicyChange: (policy: ApprovalPolicy) => void;
  onModelChange: (model: ModelRef) => void;
  onModelEffortChange: (effort: ModelEffort) => void;
  onModelInherit?: () => void;
  onSaveShortcut?: () => void;
  onSubmit: (question: ComposerQuestion) => Promise<void> | void;
  placeholder?: string;
  /** Whether the Composer draws the Model and Approval Policy selects. */
  showConfiguration?: boolean;
  skills: AgentSkill[];
  submitOnEnter?: boolean;
  /** Extra classes for the tools row inside the footer. */
  toolsClassName?: string;
  /** The controls after the Approval Policy select, such as Allow Rules. */
  toolsEnd?: ReactNode;
};

/**
 * The shared authoring surface of a Composer.
 *
 * Both a session and an Automation use this block: the editor, the add menu,
 * the Model and Approval Policy selects, and the attachment area. A host adds
 * its own footer actions and selects around it. A session places its send and
 * stop actions at the end of the footer; an Automation places its Bot and
 * Output Mode around the Composer.
 */
export function PromptComposer({
  acceptsImage,
  approvalPolicy,
  attachments = true,
  ariaLabel,
  canSubmit = true,
  className,
  commands,
  draft,
  editorClassName,
  focusRequest,
  footerClassName,
  footerEnd,
  inheritLabel,
  inputGroupClassName,
  invalid,
  model,
  modelEffort,
  models,
  modelTriggerId,
  multiple = false,
  onApprovalPolicyChange,
  onModelChange,
  onModelEffortChange,
  onModelInherit,
  onSaveShortcut,
  onSubmit,
  placeholder,
  showConfiguration = true,
  skills,
  submitOnEnter = true,
  toolsClassName,
  toolsEnd,
}: PromptComposerProps) {
  const selectedModel = models.find((option) => sameModel(option.ref, model));

  return (
    <Composer
      attachments={attachments}
      canSubmit={canSubmit}
      className={className}
      draft={draft}
      inputGroupClassName={inputGroupClassName}
      multiple={multiple}
      onSubmit={onSubmit}
    >
      {attachments ? <ComposerAttachments /> : null}
      <ComposerEditor
        ariaLabel={ariaLabel}
        className={editorClassName}
        commands={commands}
        focusRequest={focusRequest}
        invalid={invalid}
        onSaveShortcut={onSaveShortcut}
        placeholder={placeholder}
        skills={skills}
        submitOnEnter={submitOnEnter}
      />
      <ComposerFooter className={footerClassName}>
        <ComposerTools className={toolsClassName}>
          {attachments ? (
            <DropdownMenu>
              <DropdownMenuTrigger render={<ComposerButton />}>
                <PlusIcon className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-max">
                <ComposerAddAttachments
                  disabled={!(acceptsImage ?? selectedModel?.acceptsImage)}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {showConfiguration ? (
            <>
              <ModelSelect
                inheritLabel={inheritLabel}
                model={model}
                modelEffort={modelEffort}
                models={models}
                onInherit={onModelInherit}
                onModelChange={onModelChange}
                onModelEffortChange={onModelEffortChange}
                triggerId={modelTriggerId}
              />
              <ApprovalPolicySelect
                approvalPolicy={approvalPolicy}
                onApprovalPolicyChange={onApprovalPolicyChange}
              />
              {toolsEnd}
            </>
          ) : null}
        </ComposerTools>
        {footerEnd}
      </ComposerFooter>
    </Composer>
  );
}
