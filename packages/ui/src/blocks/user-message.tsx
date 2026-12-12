import { renderToReactElement } from "@tiptap/static-renderer";
import type {
  AgentExtensionPart,
  AgentUserPart,
  AgentUserTurn,
} from "@workspace/agent-client";
import { isAgentExtensionPart, isAgentFilePart } from "@workspace/agent-client";
import { nanoid } from "nanoid";

import {
  Attachment,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
} from "../blocks/attachments";
import { CopyButton } from "../components/copy-button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../components/tooltip";
import { useTouchPrimary } from "../hooks/use-touch-primary";
import { getUserMessageText } from "../lib/user-parts";
import { cn } from "../lib/utils";
import { Message, MessageActions, MessageContent } from "./message";
import { UserAvatar } from "./message-avatar";
import { PROMPT_TEXT_EXTENSIONS } from "./prompt-mention";
import { textToJSONContent } from "./prompt-tag";
import { ExtensionStepView, getExtensionPartView } from "./steps/extension";
import { SystemNotice, systemNoticeOf } from "./system-notice";

/**
 * 用户消息的附件。
 *
 * 顶层用户消息和 assistant turn 里的 steering step 共用它；`onRemove` 不传，
 * 历史消息里的附件因此不显示删除按钮。
 */
export const UserMessageAttachments = ({
  parts,
}: {
  parts: AgentUserPart[];
}) => {
  const files = parts.filter(isAgentFilePart).map((file) => ({
    filename: file.filename,
    id: nanoid(),
    mediaType: file.mediaType,
    type: file.type,
    url: file.url,
  }));

  if (files.length === 0) {
    return null;
  }

  return (
    <Attachments
      className="flex items-start flex-wrap gap-2 ml-auto w-fit"
      variant="grid"
    >
      {files.map((file, i) => (
        <Attachment
          data={file}
          key={`${file.type}-${file.mediaType}-${file.filename}-${i}`}
        >
          <AttachmentPreview />
          <AttachmentRemove />
        </Attachment>
      ))}
    </Attachments>
  );
};

/** Draws a question's text, with its tags rebuilt as mentions. */
const renderPromptText = (text: string) =>
  renderToReactElement({
    content: textToJSONContent(text),
    extensions: PROMPT_TEXT_EXTENSIONS,
  });

/** 用户消息的正文；空文本不渲染外壳。 */
export const UserMessageText = ({ parts }: { parts: AgentUserPart[] }) => {
  const text = getUserMessageText(parts);

  if (text.length === 0) {
    return null;
  }

  return (
    <div className="size-full [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      {renderPromptText(text)}
    </div>
  );
};

type UserMessageProps = {
  turn: AgentUserTurn;
  onFork?: (turnId: string) => void;
};

export const UserMessage = ({ turn }: UserMessageProps) => {
  const isTouch = useTouchPrimary();
  // A user turn wraps exactly one user step, so flattening gives back the flat
  // part list the rendering below was written against.
  const parts: AgentUserPart[] = turn.content.flatMap((step) => step.content);
  const text = getUserMessageText(parts);
  const extensionParts = parts.filter(
    (part): part is AgentExtensionPart =>
      isAgentExtensionPart(part) &&
      (part.visibility === "visible" ||
        getExtensionPartView(part.pluginId, part.kind) !== undefined)
  );
  const notice = turn.content
    .map((step) => systemNoticeOf(step.source))
    .find((entry) => entry !== undefined);

  // System notices render as compact timeline markers instead of user bubbles.
  if (notice !== undefined) {
    return (
      <SystemNotice
        {...(notice.labelKey === undefined
          ? { label: notice.label }
          : { labelKey: notice.labelKey })}
        parts={parts}
      />
    );
  }

  return (
    <Message avatar={<UserAvatar />} from="user" className="group">
      <UserMessageAttachments parts={parts} />
      {extensionParts.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {extensionParts.map((part) => (
            <ExtensionStepView key={part.id} part={part} status="complete" />
          ))}
        </div>
      )}
      <MessageContent>
        <UserMessageText parts={parts} />
      </MessageContent>
      {text.length > 0 && (
        <MessageActions
          className={cn(
            !isTouch && [
              "opacity-0 pointer-events-none transition-opacity duration-150",
              "group-hover:opacity-100 group-hover:pointer-events-auto",
              "group-focus-within:opacity-100 group-focus-within:pointer-events-auto",
            ]
          )}
        >
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger render={<div />}>
                <CopyButton
                  className="text-muted-foreground"
                  size="icon-sm"
                  variant="ghost"
                  label="Copy"
                  message={text}
                />
              </TooltipTrigger>
              <TooltipContent>
                <p>Copy to clipboard</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </MessageActions>
      )}
    </Message>
  );
};
