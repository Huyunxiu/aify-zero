/**
 * Scope-aware host-side tools that read and write cross-session Memory.
 *
 * Read and recall tools mount for every session and Subagent; write tools mount
 * only in a Main Session or a Dreaming run.
 *
 * @module
 */

import {
  MEMORY_READ_DEFAULT_LIMIT,
  MEMORY_READ_MAX_LIMIT,
  MEMORY_SCOPES,
  TRANSCRIPT_READ_MAX_TURNS,
  TRANSCRIPT_SEARCH_TOTAL_CAP,
} from "@workspace/agent-client";
import type {
  MemoryDeleteInput,
  MemoryDeleteOutput,
  MemoryEditInput,
  MemoryEditOutput,
  MemoryListInput,
  MemoryListOutput,
  MemoryReadInput,
  MemoryReadOutput,
  MemoryWriteInput,
  MemoryWriteOutput,
  ReadTranscriptInput,
  ReadTranscriptOutput,
  SearchTranscriptsInput,
  SearchTranscriptsOutput,
} from "@workspace/agent-client";
import { tool } from "ai";
import type { ToolSet } from "ai";
import { z } from "zod";

import type { MemoryPort, TranscriptRecallPort } from "./types";

const scopeSchema = z
  .enum(MEMORY_SCOPES)
  .optional()
  .describe(
    "Memory scope: 'operator' (all Bots), 'bot' (this Bot, default), or 'project' (shared across Bots on this Project)."
  );

const scopeIdSchema = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Target id from the Dreaming prompt, required when that scope has more than one target."
  );

const LIST_DESCRIPTION = `
List files across Memory Scopes or inside one scope.

Each scope holds optional PINNED.md (explicit Operator rules), MEMORY.md (Memory Index), and topic Memory Notes. Read a note with memory-read when its topic applies.
`;

const READ_DESCRIPTION = `
Read one file from a Memory Scope ('operator', 'bot', or 'project').

Read MEMORY.md first to see topic links. Defaults to 'bot' when scope is omitted. Use offset and limit to page through long notes.
`;

const WRITE_DESCRIPTION = `
Create or replace a Memory Note, Memory Index, or PINNED.md file in a Memory Scope.

Choose scope carefully: 'operator' for personal preferences across Bots, 'bot' for Bot-specific methods, and 'project' for repository architecture, rules, and findings shared across Bots. Keep MEMORY.md as a compact map of topic notes, and use PINNED.md only when the Operator asks to pin a standing rule.
`;

const EDIT_DESCRIPTION = `
Replace one exact string in a memory file within a Memory Scope.

The old text must appear exactly once. Read the file first.
`;

const DELETE_DESCRIPTION = `
Delete one obsolete Memory Note in a Memory Scope.

Prefer memory-edit when updating an item; delete only when a note is wholly superseded or wrong.
`;

const SEARCH_TRANSCRIPTS_DESCRIPTION = `
Search settled main-session transcripts (including concise tool-action skeletons).

Use scope='bot' (default) to search this Bot's sessions, or scope='project' to search across all Bots on the attached Project. Excludes the current session, subagents, and deleted sessions.

Total counts at most ${TRANSCRIPT_SEARCH_TOTAL_CAP} hits.
`;

const READ_TRANSCRIPT_DESCRIPTION = `
Read a page of turns from an earlier main session found via search-transcripts.

Pass a session id and paginate with offset/limit until nextOffset is null.
`;

const LIST_LIMIT = 500;

const memoryListInput = z.object({
  scope: scopeSchema,
  scopeId: scopeIdSchema,
}) satisfies z.ZodType<MemoryListInput>;

const createMemoryListTool = (store: MemoryPort) =>
  tool({
    description: LIST_DESCRIPTION,
    inputSchema: memoryListInput,
    execute: async ({ scope, scopeId }): Promise<MemoryListOutput> => {
      try {
        if (scope === undefined && scopeId !== undefined) {
          throw new Error("Pass scope when you pass scopeId.");
        }
        const files = await store.list(
          scope === undefined
            ? undefined
            : {
                scope,
                ...(scopeId === undefined ? {} : { scopeId }),
              }
        );

        return {
          code: "ok",
          output: {
            files: files.slice(0, LIST_LIMIT).map((file) => ({
              scope: file.scope,
              scopeId: file.scopeId,
              path: file.path,
              kind: file.kind,
              bytes: file.bytes,
            })),
          },
          metadata: { count: files.length },
        };
      } catch (error) {
        return {
          code: "error",
          message: error instanceof Error ? error.message : String(error),
          output: { files: [] },
          metadata: { count: 0 },
        };
      }
    },
  });

const memoryReadInputSchema = z.object({
  scope: scopeSchema,
  scopeId: scopeIdSchema,
  path: z.string().min(1).describe("Relative path inside the Memory Scope."),
  offset: z.number().int().min(1).optional().describe("First line, 1-based."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MEMORY_READ_MAX_LIMIT)
    .optional()
    .describe(`Number of lines. Defaults to ${MEMORY_READ_DEFAULT_LIMIT}.`),
}) satisfies z.ZodType<MemoryReadInput>;

const createMemoryReadTool = (store: MemoryPort) =>
  tool({
    description: READ_DESCRIPTION,
    inputSchema: memoryReadInputSchema,
    execute: async ({
      scope,
      scopeId,
      path,
      offset,
      limit,
    }): Promise<MemoryReadOutput> => {
      const targetScope = scope ?? "bot";
      try {
        const view = await store.read({
          scope: targetScope,
          ...(scopeId === undefined ? {} : { scopeId }),
          path,
          ...(offset === undefined ? {} : { offset }),
          ...(limit === undefined ? {} : { limit }),
        });
        const start = offset ?? 1;

        return {
          code: "ok",
          output: view.content,
          metadata: {
            scope: view.scope,
            ...(scopeId === undefined ? {} : { scopeId }),
            path: view.path,
            offset: start,
            limit: view.content.split("\n").length,
            totalLines: view.totalLines,
            truncated: view.truncated,
            bytes: view.bytes,
          },
        };
      } catch (error) {
        return {
          code: "error",
          output: error instanceof Error ? error.message : String(error),
          metadata: {
            scope: targetScope,
            ...(scopeId === undefined ? {} : { scopeId }),
            path,
            offset: offset ?? 1,
            limit: 0,
            totalLines: 0,
            truncated: false,
            bytes: 0,
          },
        };
      }
    },
  });

const memoryWriteInputSchema = z.object({
  scope: scopeSchema,
  scopeId: scopeIdSchema,
  path: z.string().min(1).describe("Relative path inside the Memory Scope."),
  content: z.string().describe("The whole file body."),
}) satisfies z.ZodType<MemoryWriteInput>;

const createMemoryWriteTool = (store: MemoryPort) =>
  tool({
    description: WRITE_DESCRIPTION,
    inputSchema: memoryWriteInputSchema,
    execute: async ({
      scope,
      scopeId,
      path,
      content,
    }): Promise<MemoryWriteOutput> => {
      const targetScope = scope ?? "bot";
      try {
        const result = await store.write({
          scope: targetScope,
          ...(scopeId === undefined ? {} : { scopeId }),
          path,
          content,
        });

        return {
          code: "ok",
          output: `${result.created ? "Created" : "Updated"} ${result.scope}:${result.path} (${result.lines} lines).`,
          metadata: {
            scope: result.scope,
            ...(scopeId === undefined ? {} : { scopeId }),
            path: result.path,
            created: result.created,
            bytes: result.bytes,
            lines: result.lines,
          },
        };
      } catch (error) {
        return {
          code: "error",
          output: error instanceof Error ? error.message : String(error),
          metadata: {
            scope: targetScope,
            ...(scopeId === undefined ? {} : { scopeId }),
            path,
            created: false,
            bytes: 0,
            lines: 0,
          },
        };
      }
    },
  });

const memoryEditInputSchema = z.object({
  scope: scopeSchema,
  scopeId: scopeIdSchema,
  path: z.string().min(1).describe("Relative path inside the Memory Scope."),
  oldText: z.string().min(1).describe("The exact text to replace."),
  newText: z.string().describe("The replacement text."),
}) satisfies z.ZodType<MemoryEditInput>;

const createMemoryEditTool = (store: MemoryPort) =>
  tool({
    description: EDIT_DESCRIPTION,
    inputSchema: memoryEditInputSchema,
    execute: async ({
      scope,
      scopeId,
      path,
      oldText,
      newText,
    }): Promise<MemoryEditOutput> => {
      const targetScope = scope ?? "bot";
      try {
        const result = await store.edit({
          scope: targetScope,
          ...(scopeId === undefined ? {} : { scopeId }),
          path,
          oldText,
          newText,
        });

        return {
          code: "ok",
          output: `Replaced ${result.replacements} occurrence(s) in ${result.scope}:${path}.`,
          metadata: {
            scope: result.scope,
            ...(scopeId === undefined ? {} : { scopeId }),
            path,
            replacements: result.replacements,
            bytes: result.bytes,
          },
        };
      } catch (error) {
        return {
          code: "error",
          output: error instanceof Error ? error.message : String(error),
          metadata: {
            scope: targetScope,
            ...(scopeId === undefined ? {} : { scopeId }),
            path,
            replacements: 0,
            bytes: 0,
          },
        };
      }
    },
  });

const memoryDeleteInputSchema = z.object({
  scope: scopeSchema,
  scopeId: scopeIdSchema,
  path: z.string().min(1).describe("Relative path inside the Memory Scope."),
  reason: z.string().optional().describe("Why the file is obsolete."),
}) satisfies z.ZodType<MemoryDeleteInput>;

const createMemoryDeleteTool = (store: MemoryPort) =>
  tool({
    description: DELETE_DESCRIPTION,
    inputSchema: memoryDeleteInputSchema,
    execute: async ({ scope, scopeId, path }): Promise<MemoryDeleteOutput> => {
      const targetScope = scope ?? "bot";
      try {
        const result = await store.remove({
          scope: targetScope,
          ...(scopeId === undefined ? {} : { scopeId }),
          path,
        });

        return {
          code: "ok",
          output: result.removed
            ? `Deleted ${result.scope}:${path}.`
            : `${result.scope}:${path} was not found.`,
          metadata: {
            scope: result.scope,
            ...(scopeId === undefined ? {} : { scopeId }),
            path,
            removed: result.removed,
          },
        };
      } catch (error) {
        return {
          code: "error",
          output: error instanceof Error ? error.message : String(error),
          metadata: {
            scope: targetScope,
            ...(scopeId === undefined ? {} : { scopeId }),
            path,
            removed: false,
          },
        };
      }
    },
  });

const searchTranscriptsInputSchema = z.object({
  query: z.string().min(2).describe("Words to find, in Chinese or English."),
  scope: z
    .enum(["bot", "project"])
    .optional()
    .describe(
      "Search this Bot's sessions ('bot', default) or all Bots on the attached Project ('project')."
    ),
  from: z.string().optional().describe("Earliest date, YYYY-MM-DD."),
  to: z.string().optional().describe("Latest date, YYYY-MM-DD."),
  projectId: z.string().optional().describe("Only sessions of this project."),
  limit: z.number().int().min(1).max(50).optional(),
}) satisfies z.ZodType<SearchTranscriptsInput>;

/** Parse a `YYYY-MM-DD` bound into a millisecond instant, or undefined. */
function dateBound(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) {
    return undefined;
  }

  const at = Date.parse(`${value.trim()}T00:00:00.000Z`);

  return Number.isFinite(at) ? at : undefined;
}

const createSearchTranscriptsTool = (recall: TranscriptRecallPort) =>
  tool({
    description: SEARCH_TRANSCRIPTS_DESCRIPTION,
    inputSchema: searchTranscriptsInputSchema,
    execute: async ({
      query,
      scope,
      from,
      to,
      projectId,
      limit,
    }): Promise<SearchTranscriptsOutput> => {
      try {
        const fromAt = dateBound(from);
        const toAt = dateBound(to);
        const page = await recall.search({
          query,
          ...(scope === undefined ? {} : { scope }),
          ...(fromAt === undefined ? {} : { from: fromAt }),
          ...(toAt === undefined ? {} : { to: toAt + 86_400_000 - 1 }),
          ...(projectId === undefined ? {} : { projectId }),
          ...(limit === undefined ? {} : { limit }),
        });

        return {
          code: "ok",
          output: { hits: page.hits, total: page.total },
          metadata: { count: page.hits.length, total: page.total },
        };
      } catch (error) {
        return {
          code: "error",
          message: error instanceof Error ? error.message : String(error),
          output: { hits: [], total: 0 },
          metadata: { count: 0, total: 0 },
        };
      }
    },
  });

const readTranscriptInputSchema = z.object({
  sessionId: z.string().min(1),
  offset: z.number().int().min(0).optional().describe("First turn, 0-based."),
  limit: z.number().int().min(1).max(TRANSCRIPT_READ_MAX_TURNS).optional(),
}) satisfies z.ZodType<ReadTranscriptInput>;

const createReadTranscriptTool = (recall: TranscriptRecallPort) =>
  tool({
    description: READ_TRANSCRIPT_DESCRIPTION,
    inputSchema: readTranscriptInputSchema,
    execute: async ({
      sessionId,
      offset,
      limit,
    }): Promise<ReadTranscriptOutput> => {
      try {
        const page = await recall.read({
          sessionId,
          ...(offset === undefined ? {} : { offset }),
          ...(limit === undefined ? {} : { limit }),
        });

        return {
          code: "ok",
          output: {
            title: page.title,
            turns: page.turns,
            total: page.total,
            nextOffset: page.nextOffset,
          },
          metadata: {
            sessionId,
            offset: offset ?? 0,
            limit: limit ?? page.turns.length,
            total: page.total,
          },
        };
      } catch (error) {
        return {
          code: "error",
          message: error instanceof Error ? error.message : String(error),
          output: {
            title: "",
            turns: [],
            total: 0,
            nextOffset: null,
          },
          metadata: {
            sessionId,
            offset: offset ?? 0,
            limit: 0,
            total: 0,
          },
        };
      }
    },
  });

/** The tools every session with Memory can call. */
export const createMemoryReadTools = (input: {
  memory: MemoryPort;
  recall: TranscriptRecallPort;
}): ToolSet => ({
  "memory-list": createMemoryListTool(input.memory),
  "memory-read": createMemoryReadTool(input.memory),
  "search-transcripts": createSearchTranscriptsTool(input.recall),
  "read-transcript": createReadTranscriptTool(input.recall),
});

/** The tools only a Main Session or Dreaming pass can call. */
export const createMemoryWriteTools = (memory: MemoryPort): ToolSet => ({
  "memory-write": createMemoryWriteTool(memory),
  "memory-edit": createMemoryEditTool(memory),
  "memory-delete": createMemoryDeleteTool(memory),
});
