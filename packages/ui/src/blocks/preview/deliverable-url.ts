import { useRouter } from "@tanstack/react-router";
import type {
  DeliverableFileEntry,
  DeliverableRevision,
} from "@workspace/agent-client";
import { getErrorMessage } from "@workspace/shared/errors";
import { toast } from "@workspace/ui/components/toast";
import {
  hasDesktopBridge,
  isDesktopShell,
  openLocalPath,
} from "@workspace/ui/lib/desktop";
import { client } from "@workspace/ui/lib/transport/orpc";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { i18n } from "../../i18n";

export {
  extensionOfPath,
  formatDeliverableBytes,
  mediaTypeOfPath,
} from "@workspace/agent-client";

function encodeRelativeDeliverablePath(relativePath: string): string {
  return relativePath
    .split("/")
    .filter((segment) => segment !== "")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/** Build the server URL for one file inside a snapshotted Deliverable Revision. */
export function deliverableFileUrl(
  sessionId: string,
  revisionId: string,
  relativePath: string,
  options?: { readonly download?: boolean }
): string {
  const base =
    typeof document !== "undefined" ? document.baseURI : "http://localhost/";
  const encodedPath = encodeRelativeDeliverablePath(relativePath);
  const url = new URL(
    `api/deliverable/${encodeURIComponent(sessionId)}/${encodeURIComponent(revisionId)}/${encodedPath}`,
    base
  );
  if (options?.download) {
    url.searchParams.set("download", "1");
  }
  return url.href;
}

/** Pick the primary entry file for a Deliverable revision. */
export function primaryDeliverableFile(
  files: readonly DeliverableFileEntry[],
  entryPath: string | null
): DeliverableFileEntry | undefined {
  if (entryPath !== null) {
    const exact = files.find((file) => file.relativePath === entryPath);
    if (exact) {
      return exact;
    }
  }
  return files[0];
}

export type DeliverablePageLocationInput = {
  readonly sessionId: string;
  readonly deliverableId: string;
  readonly revisionNumber?: number;
  readonly mode?: "preview" | "source";
};

/** Build the TanStack Router destination for the standalone Output Page. */
export function deliverablePageRouteTarget(
  input: DeliverablePageLocationInput
) {
  return {
    to: "/outputs/$sessionId/$deliverableId" as const,
    params: {
      sessionId: input.sessionId,
      deliverableId: input.deliverableId,
    },
    search: {
      ...(input.revisionNumber === undefined
        ? {}
        : { revision: input.revisionNumber }),
      ...(input.mode === undefined ? {} : { mode: input.mode }),
    },
  };
}

/** Build the URL for the standalone Output Page, accounting for Desktop hash routing. */
export function deliverablePageUrl(
  input: DeliverablePageLocationInput
): string {
  const routePath = `/outputs/${encodeURIComponent(input.sessionId)}/${encodeURIComponent(input.deliverableId)}`;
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

/** Open an Output in a new browser tab. */
export function openDeliverablePage(input: DeliverablePageLocationInput): void {
  if (typeof window === "undefined") {
    return;
  }
  window.open(deliverablePageUrl(input), "_blank", "noopener,noreferrer");
}

/** Label for the action that opens the standalone Output Page. */
export function useDeliverablePageActionLabel(): string {
  const { t } = useTranslation();
  return hasDesktopBridge()
    ? t("outputs.openFullScreen")
    : t("outputs.openInNewTab");
}

type DeliverableNavigationRouter = {
  readonly navigate?: (
    target: ReturnType<typeof deliverablePageRouteTarget>
  ) => Promise<void>;
};

/**
 * Return an opener that navigates in-window inside Desktop and opens a new tab
 * on Web.
 */
export function useOpenDeliverablePage(): (
  input: DeliverablePageLocationInput
) => void {
  const router = useRouter({ warn: false }) as unknown as
    | DeliverableNavigationRouter
    | undefined;

  return React.useCallback(
    (input: DeliverablePageLocationInput) => {
      if (hasDesktopBridge()) {
        if (router?.navigate) {
          void router.navigate(deliverablePageRouteTarget(input));
          return;
        }
        if (typeof window !== "undefined") {
          window.location.assign(deliverablePageUrl(input));
        }
        return;
      }
      openDeliverablePage(input);
    },
    [router]
  );
}

export type OpenDeliverableInSystemAppInput = {
  readonly deliverableId: string;
  readonly revisionId: string;
};

/** Materialize a named local path for one Deliverable Revision on demand. */
export async function resolveDeliverableLocalPath(
  input: OpenDeliverableInSystemAppInput
): Promise<string> {
  const { path } = await client.deliverable.prepareLocalOpen({
    deliverableId: input.deliverableId,
    revisionId: input.revisionId,
  });
  return path;
}

/** Open a Deliverable in the user's system app via a named materialized file path. */
export async function openDeliverableInSystemApp(
  input: OpenDeliverableInSystemAppInput
): Promise<void> {
  const path = await resolveDeliverableLocalPath(input);
  await openLocalPath(path);
}

/** Trigger system-app open from UI handlers and surface any failure via toast. */
export function triggerOpenDeliverableInSystemApp(
  input: OpenDeliverableInSystemAppInput
): void {
  void openDeliverableInSystemApp(input).catch((error: unknown) => {
    toast.error(i18n.t("requestFailed"), {
      description: getErrorMessage(error),
    });
  });
}

/** Build a system-app click handler for one Deliverable Revision's entry file. */
export function buildDeliverableExternalOpener(input: {
  readonly deliverableId: string;
  readonly revision: DeliverableRevision;
}): (() => void) | undefined {
  const primaryFile = primaryDeliverableFile(
    input.revision.files,
    input.revision.entryPath
  );
  if (!primaryFile) {
    return undefined;
  }
  return () => {
    triggerOpenDeliverableInSystemApp({
      deliverableId: input.deliverableId,
      revisionId: input.revision.id,
    });
  };
}

type DeliverableDetailWithLocalPaths = Awaited<
  ReturnType<typeof client.deliverable.get>
>;

/** Build the shared preview links for the active Deliverable Revision. */
export function useDeliverablePreviewLinks(
  detail: DeliverableDetailWithLocalPaths | undefined,
  activeRevision: DeliverableRevision | undefined
): {
  readonly localEntryPath: string | undefined;
  readonly openExternal: (() => void) | undefined;
} {
  const localEntryPath =
    activeRevision !== undefined
      ? detail?.localEntryPaths[activeRevision.id]
      : undefined;
  const openExternal =
    detail !== undefined && activeRevision !== undefined
      ? buildDeliverableExternalOpener({
          deliverableId: detail.id,
          revision: activeRevision,
        })
      : undefined;

  return { localEntryPath, openExternal };
}
