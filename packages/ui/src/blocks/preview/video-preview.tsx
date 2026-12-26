export type VideoPreviewProps = {
  readonly url: string;
  readonly title: string;
};

/** Native HTML5 video player backed by Range-streaming byte routes. */
export function VideoPreview({ url, title }: VideoPreviewProps) {
  return (
    <div
      className="flex h-full items-center justify-center p-4"
      data-part="deliverable-video-preview"
    >
      <video
        aria-label={title}
        className="max-h-full max-w-full rounded-md border border-border bg-muted"
        controls
        preload="metadata"
        src={url}
      >
        <track kind="captions" />
      </video>
    </div>
  );
}
