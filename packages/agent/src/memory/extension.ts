/**
 * The extension that gives one session its Bot Memory.
 *
 * The extension loads one snapshot of `MEMORY.md` in `init`, so a write during a
 * Run reaches the prompt on the next Run and never inside the current one. The
 * section runs at priority 110: after `This session` at 100, so both values that
 * change on their own sit at the tail of the prompt and the prefix before them
 * stays cacheable (ADR 0029, ADR 0061).
 *
 * A main session mounts it in write mode. A built-in Subagent and a Delegated
 * Bot read the index and the notes and get no write tool, so only a main
 * session and a Memory Consolidation pass change memory files.
 *
 * @module
 */

import type { ExtensionAPI, ExtensionOptions } from "../extensions/types";
import { Extension } from "../extensions/types";
import { createMemoryReadTools, createMemoryWriteTools } from "./tools";
import type { MemoryPort, TranscriptRecallPort } from "./types";

/** The section runs after `environment:session` at priority 100. */
export const MEMORY_SECTION_PRIORITY = 110;

/** What the session may do with Bot Memory. */
export type MemoryExtensionMode = "read" | "write";

export interface MemoryExtensionOptions extends ExtensionOptions {
  readonly memory: MemoryPort;
  readonly recall: TranscriptRecallPort;
  /** `write` on a main session and a consolidation pass; `read` everywhere else. */
  readonly mode: MemoryExtensionMode;
  /** Where the block runs; defaults to {@link MEMORY_SECTION_PRIORITY}. */
  readonly sectionPriority?: number;
}

/**
 * Render one Bot Memory block.
 *
 * The guidance explains what belongs in memory and what does not. The index is
 * the snapshot the extension loaded, not the file on disk: one Run reads one
 * body of bytes.
 * @param input.index - the index snapshot, or null when the file is absent.
 * @param input.mode - whether this session may change the files.
 * @returns the block text.
 */
export function renderMemoryBlock(input: {
  index: string | null;
  mode: MemoryExtensionMode;
}): string {
  const writeLines =
    input.mode === "write"
      ? [
          "- Use memory-write to create or replace a file, memory-edit to change one exact string, and memory-delete to remove a stale note.",
          "- Keep MEMORY.md a short map of the notes. Put the full text of a topic in its note.",
        ]
      : [
          "- This session reads memory only. It cannot change a file. Report a durable item to the session that started it.",
        ];

  const missingLines =
    input.index === null
      ? [
          "- MEMORY.md does not exist yet.",
          ...(input.mode === "write"
            ? [
                "- Create it with memory-write when you learn something that must stay true across sessions.",
              ]
            : []),
        ]
      : [];

  return [
    "## Bot Memory",
    "",
    "Bot Memory is this Bot's durable knowledge. It holds preferences, verified facts, recurring decisions, and lessons that stay true across sessions.",
    "",
    "- Read MEMORY.md first. It is the Memory Index and maps the notes.",
    "- Read a note with memory-read when its topic applies to the task.",
    "- Keep each item short. Do not copy project source code, command output, or the state of the current task.",
    ...writeLines,
    ...missingLines,
    ...(input.index === null
      ? []
      : [
          "",
          '<memory_index path="MEMORY.md">',
          input.index.trimEnd(),
          "</memory_index>",
        ]),
  ].join("\n");
}

/**
 * Bot Memory for one session.
 *
 * `render` states what this session may do. `renderForSubagent` keeps the same
 * index and states the read-only limit: a built-in Subagent inherits the
 * sections of its parent, not its extensions.
 */
export class MemoryExtension extends Extension {
  readonly #memory: MemoryPort;
  readonly #recall: TranscriptRecallPort;
  readonly #mode: MemoryExtensionMode;
  readonly #sectionPriority: number;
  #index: string | null = null;

  constructor(options: MemoryExtensionOptions) {
    super(options);
    this.#memory = options.memory;
    this.#recall = options.recall;
    this.#mode = options.mode;
    this.#sectionPriority = options.sectionPriority ?? MEMORY_SECTION_PRIORITY;
  }

  async init(api: ExtensionAPI): Promise<void> {
    // One snapshot per Run: a tool that writes now must not change this prompt.
    this.#index = await this.#memory.snapshotIndex();

    for (const [name, memoryTool] of Object.entries(
      createMemoryReadTools({ memory: this.#memory, recall: this.#recall })
    )) {
      api.tool(name, memoryTool);
    }

    if (this.#mode === "write") {
      for (const [name, memoryTool] of Object.entries(
        createMemoryWriteTools(this.#memory)
      )) {
        api.tool(name, memoryTool);
      }
    }

    api.instructionsSection({
      id: `${this.id}:index`,
      priority: this.#sectionPriority,
      render: () => renderMemoryBlock({ index: this.#index, mode: this.#mode }),
      renderForSubagent: () =>
        renderMemoryBlock({ index: this.#index, mode: "read" }),
    });
  }
}
