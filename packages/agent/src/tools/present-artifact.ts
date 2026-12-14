import type {
  PresentArtifactInput,
  PresentArtifactOutput,
} from "@workspace/agent-client";
import { isValidArtifactKey } from "@workspace/agent-client";
import type { Sandbox } from "@workspace/sandbox";
import { getErrorMessage } from "@workspace/shared/errors";
import { tool } from "ai";
import type { Tool } from "ai";
import { z } from "zod";

import type { AgentContext } from "../agent-context";
import { inferArtifactKind, saveArtifactSnapshot } from "../artifacts";
import type { ArtifactStorePort } from "../artifacts";
import type { Subagents } from "../extensions/capabilities";

export interface PresentArtifactToolDeps {
  readonly sessionId: string;
  readonly blobOwnerSessionId?: string;
  readonly botId: string;
  readonly sessionDir: string;
  readonly primaryProjectDir: string;
  readonly projectDirs: readonly string[];
  readonly botWorkspaceDir?: string;
  readonly sandbox: Sandbox;
  readonly artifacts: ArtifactStorePort;
  readonly subagents?: Pick<Subagents, "list">;
  readonly isSubagent: boolean;
}

const DESCRIPTION = `Present a final deliverable or visual preview as a versioned Artifact in the session workbench.

- Use a short lowercase slug \`key\` (e.g. \`landing-page\`, \`nav-preview\`, \`sales-report\`).
- Reusing the same \`key\` appends the next version (v2, v3, ...) while preserving all earlier versions.
- Changing to a different deliverable? Use a new \`key\` (e.g. \`header-preview\`).
- Pass \`paths\` with one file, multiple files (for an image gallery), or a directory (for a multi-file web bundle).
- Or pass \`adoptFrom\` to promote an Artifact already presented by a Subagent into the main session zero-copy.`;

const INPUT_SCHEMA = z.object({
  key: z
    .string()
    .describe(
      "Stable lowercase slug identifying this Artifact within the session (a-z, 0-9, ., _, -)."
    ),
  title: z
    .string()
    .min(1)
    .max(120)
    .describe("Short human-readable title shown on the Artifact card."),
  paths: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe(
      "Workspace file or directory paths to snapshot as this Artifact Revision."
    ),
  entryPath: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Relative entry file inside a multi-file bundle (defaults to index.html if present)."
    ),
  description: z
    .string()
    .max(500)
    .optional()
    .describe("Short note describing what changed in this revision."),
  adoptFrom: z
    .object({
      subagentName: z.string().min(1),
      key: z.string().min(1),
      revision: z.number().int().positive().optional(),
    })
    .optional()
    .describe(
      "Adopt an Artifact presented by a Subagent zero-copy into this session."
    ),
});

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Create the `present-artifact` tool bound to one session and store port. */
export function createPresentArtifactTool(
  deps: PresentArtifactToolDeps
): Tool<PresentArtifactInput, PresentArtifactOutput, AgentContext> {
  return tool<PresentArtifactInput, PresentArtifactOutput, AgentContext>({
    description: DESCRIPTION,
    inputSchema: INPUT_SCHEMA,
    async execute(input, options): Promise<PresentArtifactOutput> {
      if (!isValidArtifactKey(input.key)) {
        return {
          code: "error",
          output:
            "Invalid artifact key. Use 1-80 lowercase letters, digits, dots, underscores, or hyphens starting with a letter or digit.",
        };
      }

      const hasPaths = input.paths !== undefined && input.paths.length > 0;
      const hasAdopt = input.adoptFrom !== undefined;

      if (hasPaths === hasAdopt) {
        return {
          code: "error",
          output: "Pass either `paths` or `adoptFrom`, never both or neither.",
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
                "Subagents cannot adopt artifacts from other subagents. Pass workspace `paths` directly.",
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

          const result = await deps.artifacts.adoptFromSubagent({
            targetSessionId: deps.sessionId,
            targetBotId: deps.botId,
            targetKey: input.key,
            targetTitle: input.title,
            description: input.description ?? null,
            subagentSessionId: match.sessionId,
            sourceKey: input.adoptFrom.key,
            revisionNumber: input.adoptFrom.revision,
            turnId,
            stepId,
            toolCallId,
          });

          return {
            code: "ok",
            output: `Adopted subagent artifact "${input.adoptFrom.key}" as "${result.artifact.key}" (v${result.artifact.latestRevision}, ${result.artifact.kind}, ${result.artifact.currentRevision.fileCount} file(s), ${formatBytes(result.artifact.currentRevision.totalBytes)}).`,
            metadata: { artifact: result.turnSummary },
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

        const snapshot = await saveArtifactSnapshot({
          paths: input.paths!,
          sessionDir: deps.sessionDir,
          allowedRoots,
          primaryProjectDir: deps.primaryProjectDir,
          ...(input.entryPath === undefined
            ? {}
            : { entryPath: input.entryPath }),
        });

        const kind = inferArtifactKind(snapshot.files, snapshot.entryPath);
        const result = await deps.artifacts.present({
          sessionId: deps.sessionId,
          botId: deps.botId,
          key: input.key,
          title: input.title,
          kind,
          files: snapshot.files,
          entryPath: snapshot.entryPath,
          sourcePath: snapshot.sourcePath,
          totalBytes: snapshot.totalBytes,
          fileCount: snapshot.fileCount,
          blobOwnerSessionId: deps.blobOwnerSessionId ?? deps.sessionId,
          description: input.description ?? null,
          turnId,
          stepId,
          toolCallId,
        });

        return {
          code: "ok",
          output: `Presented artifact "${result.artifact.key}" (v${result.artifact.latestRevision}, ${result.artifact.kind}, ${result.artifact.currentRevision.fileCount} file(s), ${formatBytes(result.artifact.currentRevision.totalBytes)}).`,
          metadata: { artifact: result.turnSummary },
        };
      } catch (error) {
        return {
          code: "error",
          output: getErrorMessage(error) ?? "Failed to present artifact.",
        };
      }
    },
  });
}
