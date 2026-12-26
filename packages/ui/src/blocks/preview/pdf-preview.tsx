export type PdfPreviewProps = {
  readonly url: string;
  readonly title: string;
};

/** Browser-native embedded PDF document previewer. */
export function PdfPreview({ url, title }: PdfPreviewProps) {
  return (
    <iframe
      className="h-full w-full border-0 bg-background"
      data-part="deliverable-pdf-frame"
      src={url}
      title={title}
    />
  );
}
