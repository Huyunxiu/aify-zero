import { useTranslation } from "react-i18next";

import { MessageResponse } from "../transcript/message";
import { DeliverableSourceView, useDeliverableTextSource } from "./source-view";

export type MarkdownPreviewProps = {
  readonly url?: string;
  readonly filename: string;
  readonly mode: "preview" | "source";
  readonly text?: string;
};

/** Rendered Markdown and raw source previewer shared between Outputs and Files views. */
export function MarkdownPreview({
  url,
  filename,
  mode,
  text,
}: MarkdownPreviewProps) {
  const { t } = useTranslation();
  const source = useDeliverableTextSource({ url, text });

  if (mode === "source") {
    return (
      <DeliverableSourceView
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
        {t("outputs.loading")}
      </p>
    );
  }
  if (source.isError) {
    return (
      <p className="p-4 text-destructive text-sm">{t("outputs.unavailable")}</p>
    );
  }

  return (
    <div
      className="h-full overflow-auto px-6 py-5"
      data-part="deliverable-markdown-preview"
    >
      <MessageResponse>{source.content}</MessageResponse>
    </div>
  );
}
