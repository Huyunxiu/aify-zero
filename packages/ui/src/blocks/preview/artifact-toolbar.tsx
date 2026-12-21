import type { ArtifactKind, ArtifactRevision } from "@workspace/agent-client";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import {
  DownloadIcon,
  ExternalLinkIcon,
  RotateCwIcon,
} from "@workspace/ui/icons";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { supportsSourceToggle } from "./artifact-preview";
import { ARTIFACT_UI_FEATURES } from "./artifact-ui-features";
import {
  artifactFileUrl,
  primaryArtifactFile,
  resolveHtmlPreviewUrl,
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
  /** The URL shown in the HTML address bar. Only used for HTML Artifacts. */
  readonly htmlUrl?: string;
  /** Load a typed URL in the HTML preview. Only used for HTML Artifacts. */
  readonly onNavigateHtml?: (url: string) => void;
};

type HtmlAddressControlsProps = {
  readonly url: string;
  readonly onReload: () => void;
  readonly onNavigate?: (url: string) => void;
};

/** Reload button and editable address bar for the inline HTML preview. */
function HtmlAddressControls({
  url,
  onReload,
  onNavigate,
}: HtmlAddressControlsProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = React.useState(url);

  React.useEffect(() => {
    setDraft(url);
  }, [url]);

  const submit = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = resolveHtmlPreviewUrl(draft);
    if (next === null) {
      setDraft(url);
      return;
    }
    if (next === url || onNavigate === undefined) {
      onReload();
    } else {
      onNavigate(next);
    }
    setDraft(next);
  };

  return (
    <>
      <Button
        aria-label={t("artifacts.reload")}
        onClick={() => {
          setDraft(url);
          onReload();
        }}
        size="icon-xs"
        title={t("artifacts.reload")}
        type="button"
        variant="ghost"
      >
        <RotateCwIcon className="size-3.5" />
      </Button>
      <form className="min-w-0 flex-1" onSubmit={submit}>
        <Input
          aria-label={t("artifacts.htmlUrl")}
          autoCapitalize="off"
          autoCorrect="off"
          className="h-7 rounded-md bg-transparent px-2 font-mono text-xs md:text-xs"
          onChange={(event) => setDraft(event.currentTarget.value)}
          spellCheck={false}
          value={draft}
        />
      </form>
    </>
  );
}

/** Revision pills, preview/source switch, or HTML address bar shared across Artifact views. */
export function ArtifactRevisionControls({
  revisions,
  activeRevision,
  kind,
  mode,
  onSelectRevision,
  onModeChange,
  onReload,
  htmlUrl,
  onNavigateHtml,
}: ArtifactRevisionControlsProps) {
  const { t } = useTranslation();
  const revisionPills = ARTIFACT_UI_FEATURES.revisionPills ? (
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
  ) : null;
  const sourceToggle = supportsSourceToggle(kind) ? (
    <div
      className={
        ARTIFACT_UI_FEATURES.revisionPills
          ? "flex items-center gap-1 border-l pl-1.5"
          : "flex items-center gap-1"
      }
    >
      <Button
        aria-pressed={mode === "preview"}
        onClick={() => onModeChange("preview")}
        size="xs"
        type="button"
        variant={mode === "preview" ? "secondary" : "ghost"}
      >
        {t("artifacts.modePreview")}
      </Button>
      <Button
        aria-pressed={mode === "source"}
        onClick={() => onModeChange("source")}
        size="xs"
        type="button"
        variant={mode === "source" ? "secondary" : "ghost"}
      >
        {t("artifacts.modeSource")}
      </Button>
    </div>
  ) : null;

  if (kind === "html") {
    return (
      <>
        {revisionPills}
        {sourceToggle}
        <HtmlAddressControls
          onNavigate={onNavigateHtml}
          onReload={onReload}
          url={htmlUrl ?? ""}
        />
      </>
    );
  }

  return (
    <>
      {revisionPills}
      {sourceToggle}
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
