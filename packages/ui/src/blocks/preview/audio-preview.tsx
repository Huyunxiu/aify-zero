export type AudioPreviewProps = {
  readonly url: string;
  readonly title: string;
};

/** Native HTML5 audio player backed by Range-streaming byte routes. */
export function AudioPreview({ url, title }: AudioPreviewProps) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 p-6"
      data-part="deliverable-audio-preview"
    >
      <p className="max-w-md truncate font-medium text-foreground text-sm">
        {title}
      </p>
      <audio
        aria-label={title}
        className="w-full max-w-md"
        controls
        preload="metadata"
        src={url}
      >
        <track kind="captions" />
      </audio>
    </div>
  );
}
