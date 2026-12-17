/**
 * The extension that gives one session its cross-session Memory.
 *
 * The extension resolves one frozen Memory Snapshot in `init` so writes during
 * a Run never mutate the active System Prompt prefix. The section renders at
 * priority 110—after `This session` at 100—preserving the upstream prefix cache
 * (ADR 0029, ADR 0072).
 *
 * Main Sessions and Dreaming mount it in `write` mode; built-in Subagents,
 * Delegated Bots, Side Sessions, and Automation Sessions mount it in `read`
 * mode.
 *
 * @module
 */

import { MEMORY_SECTION_ID } from "@workspace/agent-client";
import type { MemoryScope } from "@workspace/agent-client";

import type { ExtensionAPI, ExtensionOptions } from "../extensions/types";
import { Extension } from "../extensions/types";
import { createMemoryReadTools, createMemoryWriteTools } from "./tools";
import type { MemoryPort, TranscriptRecallPort } from "./types";

/** The section runs after `environment:session` at priority 100. */
export const MEMORY_SECTION_PRIORITY = 110;

/** What the session may do with Memory. */
export type MemoryExtensionMode = "read" | "write";

/** Who mounted the Memory Extension. */
export type MemoryExtensionCaller = "main" | "dream";

export interface MemoryExtensionOptions extends ExtensionOptions {
  readonly memory: MemoryPort;
  readonly recall: TranscriptRecallPort;
  /** `write` on a Main Session and Dreaming; `read` everywhere else. */
  readonly mode: MemoryExtensionMode;
  readonly caller?: MemoryExtensionCaller;
  /** Asynchronous non-blocking hook notified before compaction runs. */
  readonly onPreCompact?: (sessionId: string) => Promise<void> | void;
}

/**
 * Render one Memory Snapshot block.
 *
 * Guidance stays lightweight and names precedence across scopes without rigid
 * save-only rules. The snapshot text is frozen for the session; empty snapshots
 * render a brief absence note so tools remain discoverable.
 */
export function renderMemoryBlock(input: {
  snapshot: string | null;
  scopes: readonly MemoryScope[];
  mode: MemoryExtensionMode;
  caller?: MemoryExtensionCaller;
}): string {
  const scopeList = input.scopes.join(", ");
  const writeLines =
    input.mode === "write"
      ? input.caller === "dream"
        ? [
            "- Update MEMORY.md and topic Memory Notes using memory-write, memory-edit, and memory-delete. PINNED.md is read-only during Dreaming.",
          ]
        : [
            "- When you learn something clearly worth keeping across sessions—or when the Operator asks to remember a rule—save it with memory-write or memory-edit in the matching scope (PINNED.md for explicit standing rules).",
            "- Keep MEMORY.md a compact map of topic notes; move detailed explanations or playbooks into topic .md files.",
          ]
      : [
          "- This session reads memory only. It cannot change a file. Report durable findings to the session that started it.",
        ];

  const missingLines =
    input.snapshot === null
      ? [
          "- No Memory Index or Pinned Memory exists yet for these scopes.",
          ...(input.mode === "write" && input.caller !== "dream"
            ? [
                "- Create MEMORY.md in the appropriate scope when durable knowledge worth preserving across sessions emerges.",
              ]
            : []),
        ]
      : [];

  return [
    "## Memory",
    "",
    `Active Memory Scopes (${scopeList}) hold durable cross-session knowledge. Precedence when rules conflict: AGENTS.md / Bot instructions > PINNED.md > project > bot > operator.`,
    "",
    "- Use memory-read when a topic listed in MEMORY.md applies to the task, and search-transcripts / read-transcript to recover past session details.",
    ...writeLines,
    ...missingLines,
    ...(input.snapshot === null ? [] : ["", input.snapshot.trimEnd()]),
  ].join("\n");
}

/**
 * Cross-session Memory for one session.
 */
export class MemoryExtension extends Extension {
  readonly #memory: MemoryPort;
  readonly #recall: TranscriptRecallPort;
  readonly #mode: MemoryExtensionMode;
  readonly #caller: MemoryExtensionCaller;
  readonly #onPreCompact:
    | ((sessionId: string) => Promise<void> | void)
    | undefined;
  #snapshot: string | null = null;

  constructor(options: MemoryExtensionOptions) {
    super(options);
    this.#memory = options.memory;
    this.#recall = options.recall;
    this.#mode = options.mode;
    this.#caller = options.caller ?? "main";
    this.#onPreCompact = options.onPreCompact;
  }

  async init(api: ExtensionAPI): Promise<void> {
    this.#snapshot = await this.#memory.snapshot({
      instructionsDigest: api.instructionsDigest(),
    });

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

      if (this.#onPreCompact !== undefined) {
        const notify = this.#onPreCompact;
        api.on("pre_compact", (event) => {
          void Promise.resolve(notify(event.sessionId)).catch(() => null);
        });
      }
    }

    api.instructionsSection({
      id: MEMORY_SECTION_ID,
      priority: MEMORY_SECTION_PRIORITY,
      render: () =>
        renderMemoryBlock({
          snapshot: this.#snapshot,
          scopes: this.#memory.scopes,
          mode: this.#mode,
          caller: this.#caller,
        }),
      renderForSubagent: () =>
        renderMemoryBlock({
          snapshot: this.#snapshot,
          scopes: this.#memory.scopes,
          mode: "read",
        }),
    });
  }
}
