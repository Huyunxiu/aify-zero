import type { ArtifactKind, ArtifactRevision } from "@workspace/agent-client";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import { DownloadIcon, ExternalLinkIcon, RotateCwIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { supportsSourceToggle } from "./artifact-preview";
import {
  artifactFileUrl,
  primaryArtifactFile,
  triggerOpenArtifactInSystemApp,
} from "./artifact-url";

export type ArtifactRevisionControlsProps = {
  readonly revisions: readonly ArtifactRevision[];
  readonly activeRevision: ArtifactRevision;
  readonly kind: ArtifactKind;
  readonly mode: "preview" | "source";
  readonly onSelectRevision: (revision: ArtifactRevision) => void;
  readonly onModeChange: (mode: "preview" | "source") => void;
  readonly onReload: () => void;
};

/** Revision pills, preview/source switch, and HTML reload button shared across Artifact views. */
export function ArtifactRevisionControls({
  revisions,
  activeRevision,
  kind,
  mode,
  onSelectRevision,
  onModeChange,
  onReload,
}: ArtifactRevisionControlsProps) {
  const { t } = useTranslation();

  return (
    <>
      <div className="flex items-center gap-1">
        {revisions.map((rev) => (
          <Button
            key={rev.id}
            onClick={() => onSelectRevision(rev)}
            size="xs"
            type="button"
            variant={rev.id === activeRevision.id ? "secondary" : "ghost"}
          >
            v{rev.revisionNumber}
          </Button>
        ))}
      </div>
      {supportsSourceToggle(kind) ? (
        <div className="flex items-center gap-1 border-l pl-1.5">
          <Button
            onClick={() => onModeChange("preview")}
            size="xs"
            type="button"
            variant={mode === "preview" ? "secondary" : "ghost"}
          >
            {t("artifacts.modePreview")}
          </Button>
          <Button
            onClick={() => onModeChange("source")}
            size="xs"
            type="button"
            variant={mode === "source" ? "secondary" : "ghost"}
          >
            {t("artifacts.modeSource")}
          </Button>
        </div>
      ) : null}
      {kind === "html" && mode === "preview" ? (
        <Button
          aria-label={t("artifacts.reload")}
          onClick={onReload}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <RotateCwIcon className="size-3.5" />
        </Button>
      ) : null}
    </>
  );
}

export type ArtifactExportControlsProps = {
  readonly artifactId: string;
  readonly kind: ArtifactKind;
  readonly sessionId: string;
  readonly revision: ArtifactRevision;
  readonly title: string;
  readonly showLabels?: boolean;
};

/** Shared Download and Desktop Open actions for an Artifact Revision. */
export function ArtifactExportControls({
  artifactId,
  kind,
  sessionId,
  revision,
  title,
  showLabels = false,
}: ArtifactExportControlsProps) {
  const { t } = useTranslation();
  const primaryFile = primaryArtifactFile(revision.files, revision.entryPath);
  const downloadHref = primaryFile
    ? artifactFileUrl(sessionId, revision.id, primaryFile.relativePath, {
        download: true,
      })
    : undefined;

  return (
    <>
      {downloadHref ? (
        <a
          aria-label={t("artifacts.download")}
          className={buttonVariants({
            size: showLabels ? "xs" : "icon-xs",
            variant: "ghost",
          })}
          download={primaryFile?.relativePath ?? title}
          href={downloadHref}
          title={t("artifacts.download")}
        >
          <DownloadIcon className="size-3.5" />
          {showLabels ? t("artifacts.download") : null}
        </a>
      ) : null}
      {hasDesktopBridge() && primaryFile !== undefined ? (
        <Button
          aria-label={t("artifacts.openExternal")}
          onClick={() => {
            triggerOpenArtifactInSystemApp({
              artifactId,
              sessionId,
              revisionId: revision.id,
              kind,
              primaryFilePath: primaryFile.relativePath,
            });
          }}
          size={showLabels ? "xs" : "icon-xs"}
          title={t("artifacts.openExternal")}
          type="button"
          variant="ghost"
        >
          <ExternalLinkIcon className="size-3.5" />
          {showLabels ? t("artifacts.openExternal") : null}
        </Button>
      ) : null}
    </>
  );
}
