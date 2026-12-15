import type { ArtifactFileEntry } from "@workspace/agent-client";

export {
  extensionOfPath,
  formatArtifactBytes,
  mediaTypeOfPath,
  workspacePreviewKindOf,
} from "@workspace/agent-client";

/** Build the server URL for one file inside a snapshotted Artifact Revision. */
export function artifactFileUrl(
  sessionId: string,
  revisionId: string,
  relativePath: string,
  options?: { readonly download?: boolean }
): string {
  const base =
    typeof document !== "undefined" ? document.baseURI : "http://localhost/";
  const encodedPath = relativePath
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const url = new URL(
    `api/artifact/${encodeURIComponent(sessionId)}/${encodeURIComponent(revisionId)}/${encodedPath}`,
    base
  );
  if (options?.download) {
    url.searchParams.set("download", "1");
  }
  return url.href;
}

/** Pick the primary entry file for a revision. */
export function primaryArtifactFile(
  files: readonly ArtifactFileEntry[],
  entryPath: string | null
): ArtifactFileEntry | undefined {
  if (entryPath !== null) {
    const exact = files.find((file) => file.relativePath === entryPath);
    if (exact) {
      return exact;
    }
  }
  return files[0];
}
