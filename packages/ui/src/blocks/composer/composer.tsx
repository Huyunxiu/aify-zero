import { InputGroup } from "@workspace/ui/components/input-group";
import { cn } from "@workspace/ui/lib/utils";
import type {
  ChangeEvent,
  DragEvent,
  DragEventHandler,
  HTMLAttributes,
  SubmitEvent,
} from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";

import type {
  ComposerDraft,
  ComposerDraftError,
  ComposerDraftState,
  ComposerQuestion,
} from "../../lib/composer-draft";
import { createComposerDraft } from "../../lib/composer-draft";
import { browserDraftPorts } from "./ports";

export type UseComposerDraftOptions = {
  accept?: string;
  /** An initial editor document, when the caller already holds one. */
  initialDoc?: unknown;
  /** Initial text; it is the source when no document is given. */
  initialText?: string;
  maxFileSize?: number;
  onError?: (error: ComposerDraftError) => void;
};

/**
 * Creates the Draft of one Composer and disposes its URLs when it goes.
 *
 * The Draft is created above the Composer, because a Composer can leave the
 * screen while its Draft must stay: a held questionnaire takes the Composer's
 * place, and the reader's text and Attachments come back with it.
 */
export const useComposerDraft = ({
  accept,
  initialDoc,
  initialText,
  maxFileSize,
  onError,
}: UseComposerDraftOptions): ComposerDraft => {
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const draft = useMemo(() => {
    const created = createComposerDraft({
      accept,
      maxFileSize,
      onError: (error) => onErrorRef.current?.(error),
      ports: browserDraftPorts,
    });

    if (initialText !== undefined && initialText !== "") {
      created.setFromEditor({
        doc: initialDoc ?? null,
        isTextEmpty: initialText.trim() === "",
        text: initialText,
      });
    }

    return created;
  }, [accept, initialDoc, initialText, maxFileSize]);

  useEffect(() => () => draft.dispose(), [draft]);

  return draft;
};

/** Reads the Draft. Every part that draws its state uses this. */
export const useComposerState = (draft: ComposerDraft): ComposerDraftState => {
  const subscribe = useCallback(
    (listener: () => void) => draft.subscribe(listener),
    [draft]
  );
  const getSnapshot = useCallback(() => draft.getState(), [draft]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

type ComposerRuntime = {
  canSubmit: boolean;
  draft: ComposerDraft;
  openFileDialog: () => void;
  removeFile: (id: string) => void;
  submit: () => void;
};

const ComposerRuntimeContext = createContext<ComposerRuntime | null>(null);

/**
 * Reads what a part of the Composer needs to act.
 *
 * The value is stable across a keystroke; a part that draws the Draft's state
 * reads it with {@link useComposerState} instead.
 */
export const useComposerRuntime = (): ComposerRuntime => {
  const runtime = useContext(ComposerRuntimeContext);
  if (runtime === null) {
    throw new Error("useComposerRuntime must be used inside a Composer");
  }
  return runtime;
};

export type ComposerProps = Omit<
  HTMLAttributes<HTMLFormElement>,
  "onError" | "onSubmit"
> & {
  /**
   * Whether the Composer takes Attachments.
   *
   * A caller that cannot store a file turns it off: the file input and the
   * drop target are gone, so no file can enter a Draft that will drop it.
   */
  attachments?: boolean;
  /** Whether the caller can take a send at all; the Draft decides the rest. */
  canSubmit?: boolean;
  draft: ComposerDraft;
  /**
   * Extra classes for the bordered box.
   *
   * A dialog that stretches the Composer gives the box the height, so the
   * editor fills the card and scrolls inside it.
   */
  inputGroupClassName?: string;
  multiple?: boolean;
  onSubmit: (question: ComposerQuestion) => Promise<void> | void;
};

/**
 * The block where the reader writes one question.
 *
 * The Composer draws the form, the file input, and the parts around the
 * editor. It asks the Draft to send, and the Draft owns the order of a send.
 */
export const Composer = ({
  attachments = true,
  canSubmit = true,
  children,
  className,
  draft,
  inputGroupClassName,
  multiple,
  onSubmit,
  ...props
}: ComposerProps) => {
  const formRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const openFileDialog = useCallback(() => inputRef.current?.click(), []);
  const submit = useCallback(() => formRef.current?.requestSubmit(), []);
  const removeFile = useCallback((id: string) => draft.remove(id), [draft]);

  const runtime = useMemo<ComposerRuntime>(
    () => ({ canSubmit, draft, openFileDialog, removeFile, submit }),
    [canSubmit, draft, openFileDialog, removeFile, submit]
  );

  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      if (event.currentTarget.files) {
        draft.add(event.currentTarget.files);
      }
      // Reset the value, so the reader can pick a file they removed before.
      event.currentTarget.value = "";
    },
    [draft]
  );

  const handleSubmit = useCallback(
    (event: SubmitEvent<HTMLFormElement>) => {
      event.preventDefault();
      void draft.send(onSubmit);
    },
    [draft, onSubmit]
  );

  const handleDragOver: DragEventHandler<HTMLFormElement> = useCallback(
    (event: DragEvent<HTMLFormElement>) => {
      if (attachments && event.dataTransfer.types.includes("Files")) {
        event.preventDefault();
      }
    },
    [attachments]
  );

  const handleDrop: DragEventHandler<HTMLFormElement> = useCallback(
    (event: DragEvent<HTMLFormElement>) => {
      if (!attachments || !event.dataTransfer.types.includes("Files")) {
        return;
      }
      event.preventDefault();
      draft.add(event.dataTransfer.files);
    },
    [attachments, draft]
  );

  return (
    <ComposerRuntimeContext.Provider value={runtime}>
      <form
        data-part="composer"
        className={cn("w-full", className)}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onSubmit={handleSubmit}
        ref={formRef}
        {...props}
      >
        {attachments ? (
          <input
            accept={draft.limits.accept}
            aria-label="Upload files"
            className="hidden"
            multiple={multiple}
            onChange={handleChange}
            ref={inputRef}
            title="Upload files"
            type="file"
          />
        ) : null}
        <InputGroup
          className={cn(
            "overflow-hidden has-disabled:bg-transparent has-disabled:opacity-100 dark:has-disabled:transparent",
            inputGroupClassName
          )}
        >
          {children}
        </InputGroup>
      </form>
    </ComposerRuntimeContext.Provider>
  );
};
