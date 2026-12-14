/**
 * Protocol types and limits for versioned session Artifacts and Bot portfolios.
 *
 * Shared across `agent`, `server`, and `ui` so revision shapes, digests, and
 * size caps have one authority.
 */

/** Canonical Artifact presentation kinds recognized by the workbench. */
export const ARTIFACT_KINDS = [
  "image",
  "gallery",
  "html",
  "video",
  "markdown",
  "pdf",
  "csv",
  "office",
  "bundle",
  "file",
] as const;

export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** Maximum byte size of a single file inside one Artifact Revision (1 GiB). */
export const ARTIFACT_MAX_FILE_BYTES = 1024 * 1024 * 1024;

/** Maximum total byte size of one Artifact Revision (2 GiB). */
export const ARTIFACT_MAX_REVISION_BYTES = 2 * 1024 * 1024 * 1024;

/** Maximum number of files inside one Artifact Revision bundle. */
export const ARTIFACT_MAX_FILES = 200;

/** Allowed format for a session-scoped Artifact `key`. */
export const ARTIFACT_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/u;

/** One immutable file stored inside an Artifact Revision. */
export interface ArtifactFileEntry {
  readonly relativePath: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly mediaType: string;
  readonly width?: number;
  readonly height?: number;
}

/** One numbered immutable snapshot (`v1`, `v2`, ...) of an Artifact. */
export interface ArtifactRevision {
  readonly id: string;
  readonly artifactId: string;
  readonly sessionId: string;
  readonly revisionNumber: number;
  readonly turnId: string | null;
  readonly stepId: string | null;
  readonly toolCallId: string | null;
  readonly description: string | null;
  readonly entryPath: string | null;
  readonly sourcePath: string | null;
  readonly totalBytes: number;
  readonly fileCount: number;
  readonly files: readonly ArtifactFileEntry[];
  readonly createdAt: number;
}

/** Session Artifact header paired with its latest active revision. */
export interface ArtifactSummary {
  readonly id: string;
  readonly sessionId: string;
  readonly botId: string;
  readonly key: string;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly latestRevision: number;
  readonly archivedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly currentRevision: ArtifactRevision;
}

/** Full Artifact view including all active revisions in ascending order. */
export interface ArtifactDetail extends ArtifactSummary {
  readonly revisions: readonly ArtifactRevision[];
}

/** Lightweight Artifact pointer carried inside `TurnSummary` for `Artifact Strip`. */
export interface TurnArtifactSummary {
  readonly artifactId: string;
  readonly key: string;
  readonly revisionNumber: number;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly thumbPath?: string;
}

/** Structured Artifact summary attached to a Subagent `Completion Notice`. */
export interface SubagentArtifactSummary {
  readonly artifactId: string;
  readonly key: string;
  readonly revisionNumber: number;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly sourcePath: string | null;
}

/** Bot-level portfolio item aggregating an Artifact with its source session metadata. */
export interface BotArtifactItem extends ArtifactSummary {
  readonly sessionTitle: string;
  readonly sessionKind: "main" | "subagent" | "side" | "automation";
}

/** Whether a string is a valid Artifact object SHA-256 digest (64 lower-case hex chars). */
export function isArtifactDigest(value: string): boolean {
  return /^[\da-f]{64}$/u.test(value);
}

/** Whether a string is a valid session-scoped Artifact `key`. */
export function isValidArtifactKey(value: string): boolean {
  return ARTIFACT_KEY_PATTERN.test(value);
}
