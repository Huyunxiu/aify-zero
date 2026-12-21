import { useRouter } from "@tanstack/react-router";
import type {
  ArtifactFileEntry,
  ArtifactKind,
  ArtifactRevision,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { toast } from "@workspace/ui/components/toast";
import {
  hasDesktopBridge,
  isDesktopShell,
  openExternalUrl,
  openLocalPath,
} from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { i18n } from "../../i18n";

export {
  extensionOfPath,
  formatArtifactBytes,
  mediaTypeOfPath,
  workspacePreviewKindOf,
} from "@workspace/agent-client";

function encodeRelativeArtifactPath(relativePath: string): string {
  return relativePath
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/** Build the server URL for one file inside a snapshotted Artifact Revision. */
export function artifactFileUrl(
  sessionId: string,
  revisionId: string,
  relativePath: string,
  options?: { readonly download?: boolean }
): string {
  const base =
    typeof document !== "undefined" ? document.baseURI : "http://localhost/";
  const encodedPath = encodeRelativeArtifactPath(relativePath);
  const url = new URL(
    `api/artifact/${encodeURIComponent(sessionId)}/${encodeURIComponent(revisionId)}/${encodedPath}`,
    base
  );
  if (options?.download) {
    url.searchParams.set("download", "1");
  }
  return url.href;
}

/** Accept an absolute HTTP(S) URL typed into the inline HTML address bar. */
export function resolveHtmlPreviewUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/** Address shown in the inline HTML bar: the server HTTP URL when Desktop reports one. */
export function artifactHtmlAddressUrl(
  sessionId: string,
  revisionId: string,
  relativePath: string
): string {
  const origin =
    typeof window !== "undefined"
      ? window.aifyDesktop?.getServerStatus()?.origin
      : undefined;
  if (origin !== undefined) {
    const external = artifactExternalFileUrl(
      origin,
      sessionId,
      revisionId,
      relativePath
    );
    if (external !== null) {
      return external;
    }
  }
  return artifactFileUrl(sessionId, revisionId, relativePath);
}

/**
 * Keep an optional inline HTML address override for one Artifact Revision.
 * Changing the revision or Artifact changes `defaultUrl` and drops the override.
 */
export function useHtmlPreviewLocation(
  defaultUrl: string | undefined,
  defaultDisplayUrl: string | undefined = defaultUrl
): {
  readonly url: string | undefined;
  readonly displayUrl: string | undefined;
  readonly navigate: (url: string) => void;
} {
  const [override, setOverride] = React.useState<{
    readonly base: string | undefined;
    readonly url: string;
  } | null>(null);
  const overridden = override !== null && override.base === defaultUrl;
  const url = overridden ? override.url : defaultUrl;
  const displayUrl = overridden
    ? override.url
    : (defaultDisplayUrl ?? defaultUrl);
  const navigate = React.useCallback(
    (next: string) => {
      setOverride({ base: defaultUrl, url: next });
    },
    [defaultUrl]
  );
  return { displayUrl, navigate, url };
}

type ArtifactDetailWithLocalPaths = Awaited<
  ReturnType<typeof client.artifact.get>
>;

/** Build the shared preview inputs for the active Artifact Revision. */
export function useArtifactPreviewLinks(
  detail: ArtifactDetailWithLocalPaths | undefined,
  activeRevision: ArtifactRevision | undefined
): {
  readonly htmlLocation: ReturnType<typeof useHtmlPreviewLocation>;
  readonly localEntryPath: string | undefined;
  readonly openExternal: (() => void) | undefined;
} {
  const localEntryPath =
    activeRevision !== undefined
      ? detail?.localEntryPaths[activeRevision.id]
      : undefined;
  const primaryFile =
    detail?.kind === "html" && activeRevision !== undefined
      ? primaryArtifactFile(activeRevision.files, activeRevision.entryPath)
      : undefined;
  const defaultHtmlUrl =
    detail?.kind === "html" && activeRevision !== undefined && primaryFile
      ? artifactFileUrl(
          detail.sessionId,
          activeRevision.id,
          primaryFile.relativePath
        )
      : undefined;
  const defaultHtmlAddress =
    detail?.kind === "html" && activeRevision !== undefined && primaryFile
      ? artifactHtmlAddressUrl(
          detail.sessionId,
          activeRevision.id,
          primaryFile.relativePath
        )
      : undefined;
  const htmlLocation = useHtmlPreviewLocation(
    defaultHtmlUrl,
    defaultHtmlAddress
  );
  const openExternal =
    detail !== undefined && activeRevision !== undefined
      ? buildArtifactExternalOpener({
          artifactId: detail.id,
          sessionId: detail.sessionId,
          revision: activeRevision,
          kind: detail.kind,
        })
      : undefined;

  return { htmlLocation, localEntryPath, openExternal };
}

/** Build a direct HTTP(S) Artifact file URL for the system browser from the server origin. */
export function artifactExternalFileUrl(
  origin: string,
  sessionId: string,
  revisionId: string,
  relativePath: string
): string | null {
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return null;
  }
  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    return null;
  }
  const encodedPath = encodeRelativeArtifactPath(relativePath);
  return new URL(
    `/api/artifact/${encodeURIComponent(sessionId)}/${encodeURIComponent(revisionId)}/${encodedPath}`,
    parsedOrigin
  ).href;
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

export type ArtifactPageLocationInput = {
  readonly sessionId: string;
  readonly artifactId: string;
  readonly revisionNumber?: number;
  readonly mode?: "preview" | "source";
};

/** Build the TanStack Router destination for the standalone Artifact Page. */
export function artifactPageRouteTarget(input: ArtifactPageLocationInput) {
  return {
    to: "/artifacts/$sessionId/$artifactId" as const,
    params: {
      sessionId: input.sessionId,
      artifactId: input.artifactId,
    },
    search: {
      ...(input.revisionNumber === undefined
        ? {}
        : { revision: input.revisionNumber }),
      ...(input.mode === undefined ? {} : { mode: input.mode }),
    },
  };
}

/** Build the URL for the standalone Artifact Page, accounting for Desktop hash routing. */
export function artifactPageUrl(input: ArtifactPageLocationInput): string {
  const routePath = `/artifacts/${encodeURIComponent(input.sessionId)}/${encodeURIComponent(input.artifactId)}`;
  const params = new URLSearchParams();
  if (input.revisionNumber !== undefined) {
    params.set("revision", String(input.revisionNumber));
  }
  if (input.mode !== undefined) {
    params.set("mode", input.mode);
  }
  const query = params.toString();
  const pathAndQuery = query === "" ? routePath : `${routePath}?${query}`;

  if (isDesktopShell || hasDesktopBridge()) {
    const base =
      typeof window !== "undefined"
        ? `${window.location.origin}${window.location.pathname}`
        : "aify-app://app/";
    return `${base}#${pathAndQuery}`;
  }

  const origin =
    typeof window !== "undefined" ? window.location.origin : "http://localhost";
  return new URL(pathAndQuery, origin).href;
}

/** Open an Artifact in a new browser tab. */
export function openArtifactPage(input: ArtifactPageLocationInput): void {
  if (typeof window === "undefined") {
    return;
  }
  window.open(artifactPageUrl(input), "_blank", "noopener,noreferrer");
}

/** Label for the action that opens the standalone Artifact Page. */
export function useArtifactPageActionLabel(): string {
  const { t } = useTranslation();
  return hasDesktopBridge()
    ? t("artifacts.openFullScreen")
    : t("artifacts.openInNewTab");
}

type ArtifactNavigationRouter = {
  readonly navigate?: (
    target: ReturnType<typeof artifactPageRouteTarget>
  ) => Promise<void>;
};

/**
 * Return an opener that navigates in-window inside Desktop and opens a new tab
 * on Web.
 */
export function useOpenArtifactPage(): (
  input: ArtifactPageLocationInput
) => void {
  const router = useRouter({ warn: false }) as unknown as
    | ArtifactNavigationRouter
    | undefined;

  return React.useCallback(
    (input: ArtifactPageLocationInput) => {
      if (hasDesktopBridge()) {
        if (router?.navigate) {
          void router.navigate(artifactPageRouteTarget(input));
          return;
        }
        if (typeof window !== "undefined") {
          window.location.assign(artifactPageUrl(input));
        }
        return;
      }
      openArtifactPage(input);
    },
    [router]
  );
}

export type OpenArtifactInSystemAppInput = {
  readonly artifactId: string;
  readonly sessionId: string;
  readonly revisionId: string;
  readonly kind: ArtifactKind;
  readonly primaryFilePath: string;
};

/**
 * Open an Artifact in the user's system app: HTML opens via the local HTTP
 * preview URL in the system browser, and binary/text files open via a named
 * materialized file path so OS apps detect the real extension.
 */
export async function openArtifactInSystemApp(
  input: OpenArtifactInSystemAppInput
): Promise<void> {
  if (input.kind === "html") {
    const origin =
      typeof window !== "undefined"
        ? window.aifyDesktop?.getServerStatus()?.origin
        : undefined;
    const url = origin
      ? artifactExternalFileUrl(
          origin,
          input.sessionId,
          input.revisionId,
          input.primaryFilePath
        )
      : null;
    if (url === null) {
      throw new Error("API server origin is unavailable");
    }
    const opened = await openExternalUrl(url);
    if (!opened) {
      throw new Error("Desktop external opener is unavailable");
    }
    return;
  }

  const { path } = await client.artifact.prepareLocalOpen({
    artifactId: input.artifactId,
    revisionId: input.revisionId,
  });
  await openLocalPath(path);
}

/** Trigger system-app open from UI handlers and surface any failure via toast. */
export function triggerOpenArtifactInSystemApp(
  input: OpenArtifactInSystemAppInput
): void {
  void openArtifactInSystemApp(input).catch((error: unknown) => {
    toast.error(i18n.t("requestFailed"), {
      description: getErrorMessage(error),
    });
  });
}

/** Build a system-app click handler for one Artifact Revision's entry file. */
export function buildArtifactExternalOpener(input: {
  readonly artifactId: string;
  readonly sessionId: string;
  readonly revision: ArtifactRevision;
  readonly kind: ArtifactKind;
}): (() => void) | undefined {
  const primaryFile = primaryArtifactFile(
    input.revision.files,
    input.revision.entryPath
  );
  if (!primaryFile) {
    return undefined;
  }
  return () => {
    triggerOpenArtifactInSystemApp({
      artifactId: input.artifactId,
      sessionId: input.sessionId,
      revisionId: input.revision.id,
      kind: input.kind,
      primaryFilePath: primaryFile.relativePath,
    });
  };
}
