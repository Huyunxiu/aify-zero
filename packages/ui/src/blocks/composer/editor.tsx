import type { Content } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, ReactRenderer, useEditor } from "@tiptap/react";
import type {
  SuggestionKeyDownProps,
  SuggestionProps,
} from "@tiptap/suggestion";
import type { SkillInfo } from "@workspace/agent-client";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@workspace/ui/components/command";
import { cn } from "@workspace/ui/lib/utils";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import type { ComponentRef } from "react";

import {
  PROMPT_MENTION_SUGGESTION,
  PROMPT_STARTER_KIT,
  PromptMention,
} from "../prompt-mention";
import {
  PromptCommandTag,
  PromptSkillTag,
  textToJSONContent,
} from "../prompt-tag";
import { useComposerRuntime } from "./composer";

import "./editor.css";

export type AgentSkill = SkillInfo & {
  type: "skill";
};

export type AgentCommand = {
  id: string;
  type: "command";
  name: string;
  description: string;
};

type PromptResource = AgentSkill | AgentCommand;

const contentFromDraft = (doc: unknown, text: string): Content =>
  (doc ?? textToJSONContent(text)) as Content;

type SuggestionType = {
  id: string;
  label: string;
};

const MentionDropdown = forwardRef(
  (props: SuggestionProps<PromptResource, SuggestionType>, ref) => {
    const commandRootRef = useRef<ComponentRef<typeof Command>>(null);

    // Commands only take effect at the start of the text, so offer them only
    // when the trigger is at the very beginning of the document. This also
    // covers the initialItems shown before the search resolves.
    const isAtTextStart =
      props.editor.state.doc.textBetween(0, props.range.from) === "";
    const items = isAtTextStart
      ? props.items
      : props.items.filter((item) => item.type !== "command");

    const selectItem = (item?: PromptResource) => {
      if (item?.type === "skill") {
        const skill = {
          name: item.name,
          path: item.location,
        };
        props.command({
          id: PromptSkillTag.render(skill),
          label: PromptSkillTag.renderLabel(skill),
        });
      } else if (item?.type === "command") {
        const command = { id: item.id };
        props.command({
          id: PromptCommandTag.render(command),
          label: PromptCommandTag.renderLabel(command),
        });
      }
    };

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }: { event: KeyboardEvent }) => {
        // Don't select an item while an IME composition is in flight
        if (event.key === "Enter" && event.isComposing) {
          return false;
        }

        if (
          event.key === "ArrowUp" ||
          event.key === "ArrowDown" ||
          event.key === "Enter"
        ) {
          // Re-dispatch navigation keys on the Command root so its internal
          // state (highlight, Enter selection) drives the dropdown.
          commandRootRef.current?.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: event.key,
              bubbles: true,
              cancelable: true,
            })
          );
          return true;
        }

        return false;
      },
    }));

    const { skill, command } = Object.groupBy(items, (e) => e.type) as {
      skill?: AgentSkill[];
      command?: AgentCommand[];
    };

    return (
      <Command
        ref={commandRootRef}
        loop
        className="z-50 max-h-(--available-height) w-72 min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-0 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95"
      >
        <CommandList className="scroll-fade">
          <CommandEmpty>No results found.</CommandEmpty>
          {command?.length && (
            <CommandGroup heading="Command">
              {command.map((c) => (
                <CommandItem
                  key={c.id}
                  value={c.id}
                  onSelect={() => {
                    selectItem(c);
                  }}
                >
                  <span>{c.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {command?.length && <CommandSeparator />}
          {skill?.length && (
            <CommandGroup heading="Skill">
              {skill.map((c) => (
                <CommandItem
                  key={`${c.category}-${c.location}`}
                  value={`${c.category}-${c.location}`}
                  onSelect={() => {
                    selectItem(c);
                  }}
                >
                  <span>{c.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
        </CommandList>
      </Command>
    );
  }
);

MentionDropdown.displayName = "MentionDropdown";

const searchPromptResources = (
  promptResources: PromptResource[],
  query?: string
): PromptResource[] => {
  if (!query) {
    return promptResources;
  }

  const keyword = query.toLowerCase();
  return promptResources.filter((resource) =>
    resource.name.toLowerCase().includes(keyword)
  );
};

export type ComposerEditorProps = {
  /** The accessible name of the editor. Defaults to the placeholder. */
  ariaLabel?: string;
  /** Extra classes for the editor surface, such as a taller empty state. */
  className?: string;
  commands: AgentCommand[];
  /**
   * A number that changes when the reader asked for the Composer.
   *
   * The Session counts the requests. The editor moves the caret to the end of
   * the text, so typing can start at once.
   */
  focusRequest?: number;
  /** Marks the editor invalid, and the Input Group with it. */
  invalid?: boolean;
  /** Runs on Cmd/Ctrl+Enter. The editor owns the key while the menu is closed. */
  onSaveShortcut?: () => void;
  placeholder?: string;
  skills: AgentSkill[];
  /** Whether Enter submits the Composer. A caller that saves a form says no. */
  submitOnEnter?: boolean;
};

/**
 * The text of the Draft.
 *
 * The editor is the source of the text: every update pushes the text and the
 * document into the Draft, and the Draft writes back only when it restores a
 * send that failed.
 */
export const ComposerEditor = ({
  ariaLabel,
  className,
  commands,
  focusRequest = 0,
  invalid = false,
  onSaveShortcut,
  placeholder = "What would you like to know?",
  skills,
  submitOnEnter = true,
}: ComposerEditorProps) => {
  const { canSubmit, draft, submit } = useComposerRuntime();
  const mentionRef = useRef(false);
  const composingRef = useRef(false);
  const resourcesRef = useRef({ commands, skills });
  const canSubmitRef = useRef(canSubmit);
  canSubmitRef.current = canSubmit;

  useEffect(() => {
    resourcesRef.current.commands = commands;
    resourcesRef.current.skills = skills;
  }, [commands, skills]);

  /**
   * Handles the keys the editor owns.
   *
   * It reads the Draft at event time: a keyboard event fires long after the
   * render that created this handler, and the Draft is the live answer.
   */
  const handleKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      if (event.defaultPrevented || mentionRef.current) {
        return false;
      }

      if (event.key === "Enter") {
        if (composingRef.current || event.isComposing) {
          return false;
        }
        if ((event.metaKey || event.ctrlKey) && onSaveShortcut !== undefined) {
          event.preventDefault();
          onSaveShortcut();
          return true;
        }
        if (!submitOnEnter || event.shiftKey) {
          return false;
        }
        const { isEmpty } = draft.getState();
        if (!canSubmitRef.current || isEmpty) {
          return false;
        }
        event.preventDefault();
        submit();
        return true;
      }

      if (event.key === "Backspace") {
        const { files, text } = draft.getState();
        const last = files.at(-1);
        if (text === "" && last !== undefined) {
          event.preventDefault();
          draft.remove(last.id);
          return true;
        }
      }

      return false;
    },
    [draft, onSaveShortcut, submit, submitOnEnter]
  );

  const handleKeyDownRef = useRef(handleKeyDown);
  handleKeyDownRef.current = handleKeyDown;

  const editor = useEditor({
    enableInputRules: true,
    enablePasteRules: true,
    editorProps: {
      attributes: {
        "aria-label": ariaLabel ?? placeholder,
        "aria-multiline": "true",
        ...(invalid ? { "aria-invalid": "true" } : {}),
        "data-slot": "input-group-control",
        class:
          "w-full outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 rounded-none border-0 bg-transparent shadow-none disabled:bg-transparent dark:bg-transparent dark:disabled:bg-transparent",
        role: "textbox",
      },
      handleKeyDown: (_view, event) => handleKeyDownRef.current(event),
    },
    extensions: [
      PROMPT_STARTER_KIT,
      Placeholder.configure({ placeholder }),
      PromptMention.configure({
        suggestions: [
          {
            ...PROMPT_MENTION_SUGGESTION,
            initialItems: [
              ...resourcesRef.current.commands,
              ...resourcesRef.current.skills,
            ],
            items: ({ query }) =>
              searchPromptResources(
                [
                  ...resourcesRef.current.commands,
                  ...resourcesRef.current.skills,
                ],
                query
              ),
            render: () => {
              let component: ReactRenderer<unknown, any>;
              let unmount: (() => void) | null = null;

              return {
                onStart(props: SuggestionProps<string, SuggestionType>) {
                  component = new ReactRenderer(MentionDropdown, {
                    props,
                    editor: props.editor,
                  });

                  // The plugin mounts the element, positions it, and keeps it anchored.
                  unmount = props.mount(component.element);
                  mentionRef.current = true;
                },
                onUpdate(props: SuggestionProps<string, SuggestionType>) {
                  component.updateProps(props);
                },
                onKeyDown(props: SuggestionKeyDownProps) {
                  if (props.event.key === "Escape") {
                    component.destroy();
                    return true;
                  }
                  const handlers = component.ref as {
                    onKeyDown?: (props: SuggestionKeyDownProps) => boolean;
                  };
                  return handlers.onKeyDown?.(props) ?? false;
                },
                onExit() {
                  unmount?.();
                  component.destroy();
                  mentionRef.current = false;
                },
              };
            },
          },
        ],
      }),
    ],
    content: contentFromDraft(draft.getState().doc, draft.getState().text),
    onUpdate: ({ editor: currentEditor }) => {
      draft.setFromEditor({
        doc: currentEditor.getJSON(),
        isTextEmpty: currentEditor.isEmpty,
        text: currentEditor.getText(),
      });
    },
  });

  /**
   * Binds this editor to the Draft.
   *
   * A Draft outlives the Composer, so a fresh editor first writes what the
   * Draft already holds, and only then starts reporting its own text.
   */
  useEffect(() => {
    if (editor === null) {
      return;
    }

    const port = {
      clear: () => {
        editor.commands.clearContent(true);
      },
      write: (doc: unknown, text: string) => {
        editor.commands.setContent(contentFromDraft(doc, text), {
          emitUpdate: true,
        });
      },
    };
    draft.setEditor(port);

    const state = draft.getState();
    if (state.doc === null && state.text === "") {
      draft.setFromEditor({
        doc: editor.getJSON(),
        isTextEmpty: editor.isEmpty,
        text: editor.getText(),
      });
    } else {
      port.write(state.doc, state.text);
    }

    return () => {
      draft.setEditor(null);
    };
  }, [draft, editor]);

  // The editor attributes are read once, when the editor is made; the error is
  // raised later, so the live DOM receives the change here.
  useEffect(() => {
    if (editor === null) {
      return;
    }

    if (invalid) {
      editor.view.dom.setAttribute("aria-invalid", "true");
    } else {
      editor.view.dom.removeAttribute("aria-invalid");
    }
  }, [editor, invalid]);

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);
  const handleCompositionEnd = useCallback(() => {
    composingRef.current = false;
  }, []);

  // A focus request runs one frame late. The request waits for the covering
  // dialog to be gone, and its focus restore would otherwise take the caret.
  useEffect(() => {
    if (focusRequest === 0 || editor === null) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      editor.commands.focus();
    });

    return () => {
      cancelAnimationFrame(frame);
    };
  }, [editor, focusRequest]);

  return (
    <EditorContent
      className={cn(
        "flex w-full border-input px-2.5 text-base transition-colors outline-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm flex-1 resize-none rounded-none border-0 bg-transparent py-2 shadow-none disabled:bg-transparent dark:bg-transparent dark:disabled:bg-transparent field-sizing-content max-h-48 min-h-16 overflow-scroll",
        className
      )}
      editor={editor}
      onCompositionEnd={handleCompositionEnd}
      onCompositionStart={handleCompositionStart}
    />
  );
};
