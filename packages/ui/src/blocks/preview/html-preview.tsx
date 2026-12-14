import { ArtifactSourceView, useArtifactTextSource } from "./source-view";

export type HtmlPreviewProps = {
  readonly url: string;
  readonly title: string;
  readonly filename: string;
  readonly mode: "preview" | "source";
  readonly reloadKey?: number;
  readonly text?: string;
};

/**
 * Interactive HTML / Generative UI previewer running in an opaque-origin
 * sandbox (`allow-scripts` only — never `allow-same-origin`).
 */
export function HtmlPreview({
  url,
  title,
  filename,
  mode,
  reloadKey = 0,
  text,
}: HtmlPreviewProps) {
  const source = useArtifactTextSource({
    url,
    text,
    enabled: mode === "source",
  });

  if (mode === "source") {
    return (
      <ArtifactSourceView
        content={source.content}
        filename={filename}
        id={url}
        isError={source.isError}
        isPending={source.isPending}
      />
    );
  }

  return (
    <iframe
      className="h-full w-full border-0 bg-background"
      data-part="artifact-html-frame"
      key={`${url}-${reloadKey}`}
      sandbox="allow-scripts"
      src={url}
      title={title}
    />
  );
}
