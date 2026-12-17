import { ARTIFACT_KINDS } from "@workspace/agent-client";
import z from "zod";

export const listSessionArtifactsInput = z.object({
  sessionId: z.string().min(1),
  includeArchived: z.boolean().optional(),
});

export const listBotArtifactsInput = z.object({
  botId: z.string().min(1),
  kind: z.enum(ARTIFACT_KINDS).optional(),
  includeArchived: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

export const getArtifactInput = z.object({
  artifactId: z.string().min(1),
});

export const archiveArtifactInput = z.object({
  artifactId: z.string().min(1),
  archived: z.boolean(),
});

export const deleteArtifactRevisionInput = z.object({
  artifactId: z.string().min(1),
  revisionId: z.string().min(1),
});

export const deleteArtifactInput = z.object({
  artifactId: z.string().min(1),
});

export const restoreArtifactInput = z.object({
  artifactId: z.string().min(1),
  revisionId: z.string().min(1),
  targetPath: z.string().min(1).optional(),
});

export const prepareLocalOpenArtifactInput = z.object({
  artifactId: z.string().min(1),
  revisionId: z.string().min(1),
});

export const adoptArtifactIntoSessionInput = z.object({
  sourceArtifactId: z.string().min(1),
  sourceRevisionId: z.string().min(1).optional(),
  targetSessionId: z.string().min(1).optional(),
  botId: z.string().min(1).optional(),
  key: z.string().min(1).optional(),
  title: z.string().min(1).max(120).optional(),
});
