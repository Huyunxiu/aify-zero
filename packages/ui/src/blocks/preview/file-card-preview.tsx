import type { DeliverableKind } from "@workspace/agent-client";
import { Badge } from "@workspace/ui/components/badge";
import { Button, buttonVariants } from "@workspace/ui/components/button";
import {
  DownloadIcon,
  ExternalLinkIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  PackageIcon,
  PresentationIcon,
} from "@workspace/ui/icons";
import { useCanOpenLocally } from "@workspace/ui/lib/desktop";
import { useTranslation } from "react-i18next";

import { extensionOfPath, formatDeliverableBytes } from "./deliverable-url";
import { ExternalOpenSplitButton } from "./external-open-menu";

export type FileCardPreviewProps = {
  readonly title: string;
  readonly filename: string;
  readonly kind: DeliverableKind;
  readonly mediaType?: string;
  readonly totalBytes: number;
  readonly fileCount: number;
  readonly description?: string | null;
  readonly downloadUrl: string;
  readonly onOpenExternal?: () => void;
  readonly resolveExternalPath?: () => Promise<string>;
};

function iconForFile(kind: DeliverableKind, filename: string) {
  const ext = extensionOfPath(filename);
  if (
    ext === ".pptx" ||
    ext === ".ppt" ||
    ext === ".key" ||
    kind === "presentation"
  ) {
    return PresentationIcon;
  }
  if (
    ext === ".xlsx" ||
    ext === ".xls" ||
    ext === ".csv" ||
    ext === ".tsv" ||
    kind === "spreadsheet"
  ) {
    return FileSpreadsheetIcon;
  }
  if (kind === "bundle") {
    return PackageIcon;
  }
  return FileTextIcon;
}

/** Card previewer for Office documents, bundles, and generic binary deliverables. */
export function FileCardPreview({
  title,
  filename,
  kind,
  mediaType,
  totalBytes,
  fileCount,
  description,
  downloadUrl,
  onOpenExternal,
  resolveExternalPath,
}: FileCardPreviewProps) {
  const { t } = useTranslation();
  const canOpen = useCanOpenLocally();
  const Icon = iconForFile(kind, filename);
  const ext = extensionOfPath(filename).replace(/^\./, "").toUpperCase();

  return (
    <div
      className="flex h-full items-center justify-center p-6"
      data-part="deliverable-file-card"
    >
      <div className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-card p-5">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
            <Icon className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="truncate font-medium text-foreground text-sm">
                {title}
              </p>
              <Badge variant="secondary">
                {ext || t(`outputs.kinds.${kind}`)}
              </Badge>
            </div>
            <p className="mt-0.5 truncate font-mono text-muted-foreground text-xs">
              {filename}
            </p>
          </div>
        </div>

        {description ? (
          <p className="text-muted-foreground text-xs leading-relaxed">
            {description}
          </p>
        ) : null}

        <div className="flex items-center gap-3 text-muted-foreground text-xs">
          <span>{formatDeliverableBytes(totalBytes)}</span>
          {fileCount > 1 ? (
            <span>{t("outputs.filesCount", { count: fileCount })}</span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <a
            className={buttonVariants({ size: "sm", variant: "default" })}
            download={filename}
            href={downloadUrl}
          >
            <DownloadIcon className="size-3.5" />
            {t("outputs.download")}
          </a>
          {canOpen && resolveExternalPath !== undefined ? (
            <ExternalOpenSplitButton
              filename={filename}
              kind="file"
              mediaType={mediaType}
              resolvePath={resolveExternalPath}
              size="sm"
              variant="outline"
            />
          ) : canOpen && onOpenExternal !== undefined ? (
            <Button
              onClick={onOpenExternal}
              size="sm"
              type="button"
              variant="outline"
            >
              <ExternalLinkIcon className="size-3.5" />
              {t("outputs.openExternal")}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
