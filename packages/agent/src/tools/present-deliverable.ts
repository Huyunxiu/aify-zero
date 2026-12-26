import type {
  PresentDeliverableInput,
  PresentDeliverableOutput,
} from "@workspace/agent-client";
import {
  formatDeliverableBytes,
  isValidDeliverableKey,
} from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import { getErrorMessage } from "@workspace/shared/errors";
import { tool } from "ai";
import type { Tool } from "ai";
import { z } from "zod";

import type { AgentContext } from "../agent-context";
import { inferDeliverableKind, saveDeliverableSnapshot } from "../deliverables";
import type { DeliverableStorePort } from "../deliverables";
import type { Subagents } from "../extensions/capabilities";

export interface PresentDeliverableToolDeps {
  readonly sessionId: string;
  readonly blobOwnerSessionId?: string;
  readonly botId: string;
  readonly sessionDir: string;
  readonly primaryProjectDir: string;
  readonly projectDirs: readonly string[];
  readonly botWorkspaceDir?: string;
  readonly sandbox: Sandbox;
  readonly deliverables: DeliverableStorePort;
  readonly subagents?: Pick<Subagents, "list">;
  readonly isSubagent: boolean;
}

export const PRESENT_DELIVERABLE_DESCRIPTION = `Present a static output file or file bundle in the session Outputs panel.

- Use for finished CSV/TSV tables, PDFs, images, audio, video, code files, documents, presentations, or read-only static HTML reports.
- Do not use for interactive React or stateful web apps; use the active Artifact plugin (such as \`@aify/artifacts\`) when available.
- Reuse the same \`key\` (a-z, 0-9, ., _, -) when updating a Deliverable so v1, v2, ... stay in one chain.
- Pass \`paths\` (files or directory) or \`adoptFrom\` (promote a Subagent Deliverable zero-copy).
- For incremental updates, set \`carryFromPrevious: true\` (optionally with changed \`paths\` and \`removePaths\`), and \`baseRevision\` to guard against stale overwrites.`;

export const PRESENT_DELIVERABLE_INPUT_SCHEMA = z.object({
  key: z
    .string()
    .describe(
      "Stable lowercase slug identifying this Deliverable (a-z, 0-9, ., _, -)."
    ),
  title: z
    .string()
    .min(1)
    .max(120)
    .describe("Short title shown on the Output card."),
  paths: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe("Workspace file or directory paths to snapshot."),
  entryPath: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Relative entry file inside a multi-file bundle (defaults to index.html)."
    ),
  description: z
    .string()
    .max(500)
    .optional()
    .describe("Short note describing this revision."),
  baseRevision: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Expected current revision (0 for new); fails on mismatch."),
  carryFromPrevious: z
    .boolean()
    .optional()
    .describe(
      "Carry files from the previous revision, applying paths and removePaths."
    ),
  removePaths: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe("Relative paths to drop when carryFromPrevious is true."),
  adoptFrom: z
    .object({
      subagentName: z.string().min(1),
      key: z.string().min(1),
      revision: z.number().int().positive().optional(),
    })
    .optional()
    .describe("Adopt a Subagent Deliverable zero-copy into this session."),
});

/** Create the `present-deliverable` tool bound to one session and store port. */
export function createPresentDeliverableTool(
  deps: PresentDeliverableToolDeps
): Tool<PresentDeliverableInput, PresentDeliverableOutput, AgentContext> {
  return tool<PresentDeliverableInput, PresentDeliverableOutput, AgentContext>({
    description: PRESENT_DELIVERABLE_DESCRIPTION,
    inputSchema: PRESENT_DELIVERABLE_INPUT_SCHEMA,
    async execute(input, options): Promise<PresentDeliverableOutput> {
      if (!isValidDeliverableKey(input.key)) {
        return {
          code: "error",
          output:
            "Invalid deliverable key. Use 1-80 lowercase letters, digits, dots, underscores, or hyphens starting with a letter or digit.",
        };
      }

      const hasPaths = input.paths !== undefined && input.paths.length > 0;
      const hasAdopt = input.adoptFrom !== undefined;
      const carryFromPrevious = input.carryFromPrevious === true;
      const hasRemovePaths =
        input.removePaths !== undefined && input.removePaths.length > 0;

      if (hasAdopt && (hasPaths || carryFromPrevious || hasRemovePaths)) {
        return {
          code: "error",
          output:
            "Cannot combine `adoptFrom` with `paths`, `carryFromPrevious`, or `removePaths`.",
        };
      }

      if (hasRemovePaths && !carryFromPrevious) {
        return {
          code: "error",
          output: "`removePaths` requires `carryFromPrevious: true`.",
        };
      }

      if (!hasAdopt && !hasPaths && !carryFromPrevious) {
        return {
          code: "error",
          output: "Pass `paths`, `adoptFrom`, or `carryFromPrevious: true`.",
        };
      }

      const executionCtx = options.context;
      const turnId =
        typeof executionCtx?.currentTurnId === "string"
          ? executionCtx.currentTurnId
          : null;
      const stepId =
        typeof executionCtx?.currentStepId === "string"
          ? executionCtx.currentStepId
          : null;
      const toolCallId = options.toolCallId ?? null;

      try {
        if (input.adoptFrom !== undefined) {
          if (deps.isSubagent) {
            return {
              code: "error",
              output:
                "Subagents cannot adopt deliverables from other subagents. Pass workspace `paths` directly.",
            };
          }
          if (deps.subagents === undefined) {
            return {
              code: "error",
              output: "Subagent lookup is unavailable in this session.",
            };
          }
          const { subagents } = await deps.subagents.list();
          const requestedName = input.adoptFrom.subagentName.trim();
          const match =
            subagents.find((s) => s.name === requestedName) ??
            subagents.find(
              (s) => s.name.toLowerCase() === requestedName.toLowerCase()
            );
          if (!match) {
            return {
              code: "error",
              output: `Subagent "${input.adoptFrom.subagentName}" was not found in this session.`,
            };
          }

          const result = await deps.deliverables.adoptFromSubagent({
            targetSessionId: deps.sessionId,
            targetBotId: deps.botId,
            targetKey: input.key,
            targetTitle: input.title,
            description: input.description ?? null,
            ...(input.baseRevision === undefined
              ? {}
              : { baseRevision: input.baseRevision }),
            subagentSessionId: match.sessionId,
            sourceKey: input.adoptFrom.key,
            revisionNumber: input.adoptFrom.revision,
            turnId,
            stepId,
            toolCallId,
          });

          return {
            code: "ok",
            output: `Adopted subagent deliverable "${input.adoptFrom.key}" as "${result.deliverable.key}" (v${result.deliverable.latestRevision}, ${result.deliverable.kind}, ${result.deliverable.currentRevision.fileCount} file(s), ${formatDeliverableBytes(result.deliverable.currentRevision.totalBytes)}).`,
            metadata: { deliverable: result.turnSummary },
          };
        }

        if (!hasPaths) {
          const result = await deps.deliverables.present({
            sessionId: deps.sessionId,
            botId: deps.botId,
            key: input.key,
            title: input.title,
            kind: "file",
            files: [],
            entryPath: input.entryPath ?? null,
            sourcePath: null,
            totalBytes: 0,
            fileCount: 0,
            blobOwnerSessionId: deps.blobOwnerSessionId ?? deps.sessionId,
            description: input.description ?? null,
            ...(input.baseRevision === undefined
              ? {}
              : { baseRevision: input.baseRevision }),
            carryFromPrevious: true,
            ...(input.removePaths === undefined
              ? {}
              : { removePaths: input.removePaths }),
            turnId,
            stepId,
            toolCallId,
          });

          return {
            code: "ok",
            output: `Presented deliverable "${result.deliverable.key}" (v${result.deliverable.latestRevision}, ${result.deliverable.kind}, ${result.deliverable.currentRevision.fileCount} file(s), ${formatDeliverableBytes(result.deliverable.currentRevision.totalBytes)}).`,
            metadata: { deliverable: result.turnSummary },
          };
        }

        const allowedRoots = [
          ...new Set([
            ...deps.sandbox.describe().roots,
            ...deps.projectDirs,
            deps.sessionDir,
            ...(deps.botWorkspaceDir ? [deps.botWorkspaceDir] : []),
          ]),
        ];

        const previous = carryFromPrevious
          ? await deps.deliverables.getLatestByKey(deps.sessionId, input.key)
          : undefined;

        const snapshot = await saveDeliverableSnapshot({
          paths: input.paths!,
          sessionDir: deps.sessionDir,
          allowedRoots,
          primaryProjectDir: deps.primaryProjectDir,
          ...(previous?.currentRevision.sourcePath === undefined
            ? {}
            : { baseSourcePath: previous.currentRevision.sourcePath }),
          ...(!carryFromPrevious && input.entryPath !== undefined
            ? { entryPath: input.entryPath }
            : {}),
        });

        const kind = inferDeliverableKind(snapshot.files, snapshot.entryPath);
        const result = await deps.deliverables.present({
          sessionId: deps.sessionId,
          botId: deps.botId,
          key: input.key,
          title: input.title,
          kind,
          files: snapshot.files,
          entryPath: carryFromPrevious
            ? (input.entryPath ?? null)
            : snapshot.entryPath,
          sourcePath: snapshot.sourcePath,
          totalBytes: snapshot.totalBytes,
          fileCount: snapshot.fileCount,
          blobOwnerSessionId: deps.blobOwnerSessionId ?? deps.sessionId,
          description: input.description ?? null,
          ...(input.baseRevision === undefined
            ? {}
            : { baseRevision: input.baseRevision }),
          ...(carryFromPrevious ? { carryFromPrevious: true } : {}),
          ...(input.removePaths === undefined
            ? {}
            : { removePaths: input.removePaths }),
          turnId,
          stepId,
          toolCallId,
        });

        return {
          code: "ok",
          output: `Presented deliverable "${result.deliverable.key}" (v${result.deliverable.latestRevision}, ${result.deliverable.kind}, ${result.deliverable.currentRevision.fileCount} file(s), ${formatDeliverableBytes(result.deliverable.currentRevision.totalBytes)}).`,
          metadata: { deliverable: result.turnSummary },
        };
      } catch (error) {
        return {
          code: "error",
          output: getErrorMessage(error) ?? "Failed to present deliverable.",
        };
      }
    },
  });
}
