import { useTranslation } from "react-i18next";

import { MessageResponse } from "../message";
import { ArtifactSourceView, useArtifactTextSource } from "./source-view";

export type MarkdownPreviewProps = {
  readonly url?: string;
  readonly filename: string;
  readonly mode: "preview" | "source";
  readonly text?: string;
};

/** Rendered Markdown and raw source previewer shared between Artifacts and Files views. */
export function MarkdownPreview({
  url,
  filename,
  mode,
  text,
}: MarkdownPreviewProps) {
  const { t } = useTranslation();
  const source = useArtifactTextSource({ url, text });

  if (mode === "source") {
    return (
      <ArtifactSourceView
        content={source.content}
        filename={filename}
        id={url ?? filename}
        isError={source.isError}
        isPending={source.isPending}
      />
    );
  }

  if (source.isPending) {
    return (
      <p className="p-4 text-muted-foreground text-sm">
        {t("artifacts.loading")}
      </p>
    );
  }
  if (source.isError) {
    return (
      <p className="p-4 text-destructive text-sm">
        {t("artifacts.unavailable")}
      </p>
    );
  }

  return (
    <div
      className="h-full overflow-auto px-6 py-5"
      data-part="artifact-markdown-preview"
    >
      <MessageResponse>{source.content}</MessageResponse>
    </div>
  );
}
