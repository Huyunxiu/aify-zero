/**
 * The tools that read and write Bot Memory.
 *
 * Each tool names one operation on the two ports, and the host does the rest.
 * The tools that change a file are separate from the tools that read: a
 * built-in Subagent inherits the read tools and never the write ones.
 *
 * @module
 */

import {
  MEMORY_READ_DEFAULT_LIMIT,
  MEMORY_READ_MAX_LIMIT,
  TRANSCRIPT_READ_MAX_TURNS,
  TRANSCRIPT_SEARCH_TOTAL_CAP,
} from "@workspace/agent-client";
import type {
  MemoryDeleteInput,
  MemoryDeleteOutput,
  MemoryEditInput,
  MemoryEditOutput,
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

const LIST_DESCRIPTION = `
List every file in this Bot's Memory Directory.

MEMORY.md is the Memory Index. Every other Markdown file is a Memory Note. Read a note with memory-read when its topic applies to the task.
`;

const READ_DESCRIPTION = `
Read one file from this Bot's Memory Directory.

Read MEMORY.md first: it maps the notes. The path is relative to the Memory Directory. Use offset and limit to page through a long note.
`;

const WRITE_DESCRIPTION = `
Create or replace one file in this Bot's Memory Directory.

Use it for a durable preference, a verified fact, a recurring decision, or a lesson that stays true across sessions. Do not copy project source code, command output, or the state of the current task. Keep each item short.

The path must end in .md. MEMORY.md is the index: keep it a short map of the notes.
`;

const EDIT_DESCRIPTION = `
Replace one exact string in a memory file.

The old text must appear exactly once; the tool refuses a missing or ambiguous match. Read the file first. This tool keeps the rest of the file as it is, so it is safer than writing the whole file again.
`;

const DELETE_DESCRIPTION = `
Delete one file from this Bot's Memory Directory.

Use it when a note is stale or wrong and no correct replacement exists. To correct one item, use memory-edit.
`;

const SEARCH_TRANSCRIPTS_DESCRIPTION = `
Search the settled transcripts of this Bot's earlier sessions.

Use it to recover a detail that a Memory Note does not hold. It searches the main sessions of this Bot, in Chinese or English. It does not search the current session, subagents, or other Bots.

Each hit names a session, a title, a time, a role, and a short excerpt. Read more with read-transcript.

The total counts at most ${TRANSCRIPT_SEARCH_TOTAL_CAP} hits; ${TRANSCRIPT_SEARCH_TOTAL_CAP} means at least that many.
`;

const READ_TRANSCRIPT_DESCRIPTION = `
Read a page of turns from one earlier session of this Bot.

Pass a session id from search-transcripts. Set limit to keep the page small. The answer gives the next offset; stop when it is null.
`;

const LIST_LIMIT = 500;

const memoryListInput = z.object({});

const createMemoryListTool = (store: MemoryPort) =>
  tool({
    description: LIST_DESCRIPTION,
    inputSchema: memoryListInput,
    execute: async (): Promise<MemoryListOutput> => {
      const files = await store.list();

      return {
        code: "ok",
        output: {
          files: files.slice(0, LIST_LIMIT).map((file) => ({
            path: file.path,
            kind: file.kind,
            bytes: file.bytes,
          })),
        },
        metadata: { count: files.length },
      };
    },
  });

const memoryReadInputSchema = z.object({
  path: z.string().min(1).describe("Path inside the Memory Directory."),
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
    execute: async ({ path, offset, limit }): Promise<MemoryReadOutput> => {
      try {
        const view = await store.read({
          path,
          ...(offset === undefined ? {} : { offset }),
          ...(limit === undefined ? {} : { limit }),
        });
        const start = offset ?? 1;

        return {
          code: "ok",
          output: view.content,
          metadata: {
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
  path: z.string().min(1).describe("Path inside the Memory Directory."),
  content: z.string().describe("The whole file body."),
}) satisfies z.ZodType<MemoryWriteInput>;

const createMemoryWriteTool = (store: MemoryPort) =>
  tool({
    description: WRITE_DESCRIPTION,
    inputSchema: memoryWriteInputSchema,
    execute: async ({ path, content }): Promise<MemoryWriteOutput> => {
      try {
        const result = await store.write({ path, content });

        return {
          code: "ok",
          output: `${result.created ? "Created" : "Updated"} ${result.path} (${result.lines} lines).`,
          metadata: {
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
          metadata: { path, created: false, bytes: 0, lines: 0 },
        };
      }
    },
  });

const memoryEditInputSchema = z.object({
  path: z.string().min(1).describe("Path inside the Memory Directory."),
  oldText: z.string().min(1).describe("The exact text to replace."),
  newText: z.string().describe("The replacement text."),
}) satisfies z.ZodType<MemoryEditInput>;

const createMemoryEditTool = (store: MemoryPort) =>
  tool({
    description: EDIT_DESCRIPTION,
    inputSchema: memoryEditInputSchema,
    execute: async ({ path, oldText, newText }): Promise<MemoryEditOutput> => {
      try {
        const result = await store.edit({ path, oldText, newText });

        return {
          code: "ok",
          output: `Replaced ${result.replacements} occurrence(s) in ${path}.`,
          metadata: {
            path,
            replacements: result.replacements,
            bytes: result.bytes,
          },
        };
      } catch (error) {
        return {
          code: "error",
          output: error instanceof Error ? error.message : String(error),
          metadata: { path, replacements: 0, bytes: 0 },
        };
      }
    },
  });

const memoryDeleteInputSchema = z.object({
  path: z.string().min(1).describe("Path inside the Memory Directory."),
  reason: z.string().optional().describe("Why the file is obsolete."),
}) satisfies z.ZodType<MemoryDeleteInput>;

const createMemoryDeleteTool = (store: MemoryPort) =>
  tool({
    description: DELETE_DESCRIPTION,
    inputSchema: memoryDeleteInputSchema,
    execute: async ({ path }): Promise<MemoryDeleteOutput> => {
      try {
        const result = await store.remove({ path });

        return {
          code: "ok",
          output: result.removed
            ? `Deleted ${path}.`
            : `${path} was not found.`,
          metadata: { path, removed: result.removed },
        };
      } catch (error) {
        return {
          code: "error",
          output: error instanceof Error ? error.message : String(error),
          metadata: { path, removed: false },
        };
      }
    },
  });

const searchTranscriptsInputSchema = z.object({
  query: z.string().min(2).describe("Words to find, in Chinese or English."),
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

/** The tools every session with Bot Memory can call. */
export const createMemoryReadTools = (input: {
  memory: MemoryPort;
  recall: TranscriptRecallPort;
}): ToolSet => ({
  "memory-list": createMemoryListTool(input.memory),
  "memory-read": createMemoryReadTool(input.memory),
  "search-transcripts": createSearchTranscriptsTool(input.recall),
  "read-transcript": createReadTranscriptTool(input.recall),
});

/** The tools only a main session and a consolidation pass can call. */
export const createMemoryWriteTools = (memory: MemoryPort): ToolSet => ({
  "memory-write": createMemoryWriteTool(memory),
  "memory-edit": createMemoryEditTool(memory),
  "memory-delete": createMemoryDeleteTool(memory),
});
