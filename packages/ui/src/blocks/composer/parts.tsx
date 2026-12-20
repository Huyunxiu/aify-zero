import { DropdownMenuItem } from "@workspace/ui/components/dropdown-menu";
import {
  InputGroupAddon,
  InputGroupButton,
} from "@workspace/ui/components/input-group";
import { Spinner } from "@workspace/ui/components/spinner";
import { CornerDownLeftIcon, ImageIcon, XIcon } from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import type { ChatStatus } from "ai";
import type { ComponentProps } from "react";
import { useCallback } from "react";

import type { ComposerDraftFile } from "../../lib/composer-draft";
import {
  Attachment,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
} from "../attachments";
import { useComposerRuntime, useComposerState } from "./composer";

type ComposerAttachmentItemProps = {
  attachment: ComposerDraftFile;
  onRemove: (id: string) => void;
};

const ComposerAttachmentItem = ({
  attachment,
  onRemove,
}: ComposerAttachmentItemProps) => {
  const handleRemove = useCallback(
    () => onRemove(attachment.id),
    [onRemove, attachment.id]
  );

  return (
    <Attachment data={attachment} onRemove={handleRemove}>
      <AttachmentPreview />
      <AttachmentRemove />
    </Attachment>
  );
};

/** Draws the Attachments of the Draft, and nothing when the Draft holds none. */
export const ComposerAttachments = () => {
  const { draft, removeFile } = useComposerRuntime();
  const { files } = useComposerState(draft);

  if (files.length === 0) {
    return null;
  }

  return (
    <Attachments variant="grid">
      {files.map((file) => (
        <ComposerAttachmentItem
          attachment={file}
          key={file.id}
          onRemove={removeFile}
        />
      ))}
    </Attachments>
  );
};

export type ComposerFooterProps = Omit<
  ComponentProps<typeof InputGroupAddon>,
  "align"
>;

export const ComposerFooter = ({
  className,
  ...props
}: ComposerFooterProps) => (
  <InputGroupAddon
    align="block-end"
    className={cn("justify-between gap-1", className)}
    {...props}
  />
);

export type ComposerToolsProps = ComponentProps<"div">;

export const ComposerTools = ({ className, ...props }: ComposerToolsProps) => (
  <div
    className={cn("flex min-w-0 items-center gap-1", className)}
    {...props}
  />
);

export type ComposerAddAttachmentsProps = ComponentProps<
  typeof DropdownMenuItem
> & {
  label?: string;
};

/** Opens the file dialog of the Composer that holds this menu item. */
export const ComposerAddAttachments = ({
  label = "Add photos or files",
  ...props
}: ComposerAddAttachmentsProps) => {
  const { openFileDialog } = useComposerRuntime();

  return (
    <DropdownMenuItem
      {...props}
      onClick={(event) => {
        event.preventDefault();
        openFileDialog();
      }}
    >
      <ImageIcon className="mr-2 size-4" /> {label}
    </DropdownMenuItem>
  );
};

export type ComposerSubmitProps = Omit<
  ComponentProps<typeof InputGroupButton>,
  "disabled"
> & {
  disabled?: boolean;
  /** The accessible name; the Composer passes what a send means right now. */
  label?: string;
  status?: ChatStatus;
};

/**
 * Sends the Draft.
 *
 * The Draft decides when a send is possible: an empty Draft, or a caller that
 * cannot take a send, disables the button.
 */
export const ComposerSubmit = ({
  children,
  className,
  disabled,
  label,
  size = "icon-sm",
  status,
  variant = "default",
  ...props
}: ComposerSubmitProps) => {
  const { canSubmit, draft } = useComposerRuntime();
  const { isEmpty } = useComposerState(draft);

  let Icon = <CornerDownLeftIcon className="size-4" />;

  if (status === "submitted") {
    Icon = <Spinner />;
  } else if (status === "error") {
    Icon = <XIcon className="size-4" />;
  }

  return (
    <InputGroupButton
      aria-label={label ?? "Submit"}
      className={cn(className)}
      disabled={Boolean(disabled) || !canSubmit || isEmpty}
      size={size}
      type="submit"
      variant={variant}
      {...props}
    >
      {children ?? Icon}
    </InputGroupButton>
  );
};

export type ComposerStopProps = ComponentProps<typeof InputGroupButton> & {
  onStop: () => void;
};

/**
 * Stops the current turn.
 *
 * The control takes the shape of the send button, and only the glyph inside
 * tells them apart. Stopping is a separate act from sending, so the reader
 * reaches it without emptying the Draft.
 */
export const ComposerStop = ({
  className,
  onStop,
  size = "icon-sm",
  variant = "default",
  ...props
}: ComposerStopProps) => (
  <InputGroupButton
    aria-label="Stop"
    className={cn(className)}
    onClick={() => onStop()}
    size={size}
    type="button"
    variant={variant}
    {...props}
  >
    <span
      aria-hidden="true"
      className="size-2.5 rounded-[2px] bg-primary-foreground"
    />
  </InputGroupButton>
);
