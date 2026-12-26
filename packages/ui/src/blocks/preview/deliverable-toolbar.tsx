import { resolveFileViewer } from "@workspace/agent-client";
import type { DeliverableRevision } from "@workspace/agent-client";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import {
  DownloadIcon,
  ExternalLinkIcon,
  RotateCwIcon,
} from "@workspace/ui/icons";
import { hasDesktopBridge } from "@workspace/ui/lib/desktop";
import { useTranslation } from "react-i18next";

import { DELIVERABLE_UI_FEATURES } from "./deliverable-ui-features";
import {
  deliverableFileUrl,
  primaryDeliverableFile,
  triggerOpenDeliverableInSystemApp,
} from "./deliverable-url";

export type DeliverableRevisionControlsProps = {
  readonly revisions: readonly DeliverableRevision[];
  readonly activeRevision: DeliverableRevision;
  readonly mode: "preview" | "source";
  readonly onSelectRevision: (revision: DeliverableRevision) => void;
  readonly onModeChange: (mode: "preview" | "source") => void;
  readonly onReload: () => void;
};

/** Revision pills, preview/source switch, and reload trigger shared across Output views. */
export function DeliverableRevisionControls({
  revisions,
  activeRevision,
  mode,
  onSelectRevision,
  onModeChange,
  onReload,
}: DeliverableRevisionControlsProps) {
  const { t } = useTranslation();
  const primaryFile = primaryDeliverableFile(
    activeRevision.files,
    activeRevision.entryPath
  );
  const canToggleSource =
    primaryFile !== undefined &&
    resolveFileViewer({
      path: primaryFile.relativePath,
      mediaType: primaryFile.mediaType,
      files: activeRevision.files,
      entryPath: activeRevision.entryPath,
    }).supportsSourceToggle;
  const isHtml =
    primaryFile !== undefined && /\.html?$/iu.test(primaryFile.relativePath);

  const revisionPills = DELIVERABLE_UI_FEATURES.revisionPills ? (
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

  const sourceToggle = canToggleSource ? (
    <div
      className={
        DELIVERABLE_UI_FEATURES.revisionPills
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
        {t("outputs.modePreview")}
      </Button>
      <Button
        aria-pressed={mode === "source"}
        onClick={() => onModeChange("source")}
        size="xs"
        type="button"
        variant={mode === "source" ? "secondary" : "ghost"}
      >
        {t("outputs.modeSource")}
      </Button>
    </div>
  ) : null;

  return (
    <>
      {revisionPills}
      {sourceToggle}
      {isHtml ? (
        <Button
          aria-label={t("outputs.reload")}
          onClick={onReload}
          size="icon-xs"
          title={t("outputs.reload")}
          type="button"
          variant="ghost"
        >
          <RotateCwIcon className="size-3.5" />
        </Button>
      ) : null}
    </>
  );
}

export type DeliverableExportControlsProps = {
  readonly deliverableId: string;
  readonly sessionId: string;
  readonly revision: DeliverableRevision;
  readonly title: string;
  readonly showLabels?: boolean;
};

/** Shared Download and Desktop Open actions for a Deliverable Revision. */
export function DeliverableExportControls({
  deliverableId,
  sessionId,
  revision,
  title,
  showLabels = false,
}: DeliverableExportControlsProps) {
  const { t } = useTranslation();
  const primaryFile = primaryDeliverableFile(
    revision.files,
    revision.entryPath
  );
  const downloadHref = primaryFile
    ? deliverableFileUrl(sessionId, revision.id, primaryFile.relativePath, {
        download: true,
      })
    : undefined;

  return (
    <>
      {downloadHref ? (
        <a
          aria-label={t("outputs.download")}
          className={buttonVariants({
            size: showLabels ? "xs" : "icon-xs",
            variant: "ghost",
          })}
          download={primaryFile?.relativePath ?? title}
          href={downloadHref}
          title={t("outputs.download")}
        >
          <DownloadIcon className="size-3.5" />
          {showLabels ? t("outputs.download") : null}
        </a>
      ) : null}
      {hasDesktopBridge() && primaryFile !== undefined ? (
        <Button
          aria-label={t("outputs.openExternal")}
          onClick={() => {
            triggerOpenDeliverableInSystemApp({
              deliverableId,
              revisionId: revision.id,
            });
          }}
          size={showLabels ? "xs" : "icon-xs"}
          title={t("outputs.openExternal")}
          type="button"
          variant="ghost"
        >
          <ExternalLinkIcon className="size-3.5" />
          {showLabels ? t("outputs.openExternal") : null}
        </Button>
      ) : null}
    </>
  );
}
