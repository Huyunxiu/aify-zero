import type { ArtifactFileEntry } from "@workspace/agent-client";
import { Button } from "@workspace/ui/components/button";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@workspace/ui/icons";
import { cn } from "@workspace/ui/lib/utils";
import * as React from "react";
import { useTranslation } from "react-i18next";

export type ImageGalleryPreviewProps = {
  readonly files: readonly ArtifactFileEntry[];
  readonly buildFileUrl: (relativePath: string) => string;
  readonly initialPath?: string | null;
};

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;

/** Single-image and multi-image gallery previewer with zoom and keyboard navigation. */
export function ImageGalleryPreview({
  files,
  buildFileUrl,
  initialPath,
}: ImageGalleryPreviewProps) {
  const { t } = useTranslation();
  const initialIndex = React.useMemo(() => {
    if (!initialPath) {
      return 0;
    }
    const idx = files.findIndex((file) => file.relativePath === initialPath);
    return Math.max(idx, 0);
  }, [files, initialPath]);

  const [index, setIndex] = React.useState(initialIndex);
  const [zoom, setZoom] = React.useState(1);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setIndex(initialIndex);
    setZoom(1);
    setFailed(false);
  }, [initialIndex, files]);

  const current = files[index] ?? files[0];
  const canNavigate = files.length > 1;

  const move = React.useCallback(
    (delta: number) => {
      if (files.length <= 1) {
        return;
      }
      setIndex((prev) => (prev + delta + files.length) % files.length);
      setFailed(false);
    },
    [files.length]
  );

  const galleryRef = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    const element = galleryRef.current;
    if (!element) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        move(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        move(1);
      }
    };
    element.addEventListener("keydown", onKeyDown);
    return () => element.removeEventListener("keydown", onKeyDown);
  }, [move]);

  if (!current) {
    return null;
  }

  return (
    <section
      aria-label={t("artifacts.kinds.gallery")}
      className="flex h-full flex-col outline-none"
      data-part="artifact-image-gallery"
      ref={galleryRef}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          {canNavigate ? (
            <>
              <Button
                aria-label={t("artifacts.previousImage")}
                onClick={() => move(-1)}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <ChevronLeftIcon className="size-3.5" />
              </Button>
              <span className="tabular-nums text-muted-foreground">
                {index + 1} / {files.length}
              </span>
              <Button
                aria-label={t("artifacts.nextImage")}
                onClick={() => move(1)}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <ChevronRightIcon className="size-3.5" />
              </Button>
            </>
          ) : null}
          <span className="truncate text-muted-foreground">
            {current.relativePath}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            aria-label={t("artifacts.zoomOut")}
            disabled={zoom <= MIN_ZOOM}
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z - ZOOM_STEP))}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <ZoomOutIcon className="size-3.5" />
          </Button>
          <Button
            aria-label={t("artifacts.zoomReset")}
            className="px-1.5 tabular-nums text-xs"
            onClick={() => setZoom(1)}
            size="xs"
            type="button"
            variant="ghost"
          >
            {Math.round(zoom * 100)}%
          </Button>
          <Button
            aria-label={t("artifacts.zoomIn")}
            disabled={zoom >= MAX_ZOOM}
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z + ZOOM_STEP))}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <ZoomInIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        {failed ? (
          <p className="text-muted-foreground text-sm">
            {t("artifacts.unavailable")}
          </p>
        ) : (
          <img
            alt={current.relativePath}
            className="max-h-full max-w-full rounded border border-border object-contain transition-transform duration-150"
            onError={() => setFailed(true)}
            src={buildFileUrl(current.relativePath)}
            style={zoom === 1 ? undefined : { transform: `scale(${zoom})` }}
          />
        )}
      </div>

      {canNavigate ? (
        <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-t bg-muted/40 px-3 py-2">
          {files.map((file, idx) => (
            <button
              aria-label={file.relativePath}
              className={cn(
                "size-12 shrink-0 overflow-hidden rounded border transition-colors",
                idx === index
                  ? "border-primary ring-2 ring-primary/30"
                  : "border-border opacity-70 hover:opacity-100"
              )}
              key={file.relativePath}
              onClick={() => {
                setIndex(idx);
                setFailed(false);
              }}
              type="button"
            >
              <img
                alt={file.relativePath}
                className="size-full object-cover"
                src={buildFileUrl(file.relativePath)}
              />
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
