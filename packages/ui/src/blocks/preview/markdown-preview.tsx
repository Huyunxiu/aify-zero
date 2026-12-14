import type { CodeViewItem, FileContents } from "@pierre/diffs";
import { CodeView } from "@pierre/diffs/react";
import { useQuery } from "@tanstack/react-query";
import { useOptionalTheme } from "@workspace/ui/blocks/theme-provider";
import { DEFAULT_THEME_ID } from "@workspace/ui/theme";
import * as React from "react";
import { useTranslation } from "react-i18next";

import { MessageResponse } from "../message";
import {
  CODE_VIEW_STYLE,
  codeViewOptions,
} from "../session-panel/code-preview";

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
  const theme = useOptionalTheme();
  const isDark = (theme?.resolvedMode ?? "light") === "dark";
  const themeId = theme?.themeId ?? DEFAULT_THEME_ID;

  const query = useQuery({
    queryKey: ["artifact-markdown", url],
    queryFn: async () => {
      if (!url) {
        return "";
      }
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.text();
    },
    enabled: text === undefined && url !== undefined,
    retry: false,
  });

  const content = text ?? query.data ?? "";
  const items = React.useMemo<CodeViewItem<undefined>[]>(
    () => [
      {
        file: { contents: content, name: filename } satisfies FileContents,
        id: url ?? filename,
        type: "file",
      },
    ],
    [content, filename, url]
  );
  const options = React.useMemo(
    () => codeViewOptions({ isDark, themeId }),
    [isDark, themeId]
  );

  if (text === undefined && query.isPending) {
    return (
      <p className="p-4 text-muted-foreground text-sm">
        {t("artifacts.loading")}
      </p>
    );
  }
  if (text === undefined && query.isError) {
    return (
      <p className="p-4 text-destructive text-sm">
        {t("artifacts.unavailable")}
      </p>
    );
  }

  if (mode === "source") {
    return (
      <CodeView
        className="h-full"
        items={items}
        options={options}
        style={CODE_VIEW_STYLE}
      />
    );
  }

  return (
    <div
      className="h-full overflow-auto px-6 py-5"
      data-part="artifact-markdown-preview"
    >
      <MessageResponse>{content}</MessageResponse>
    </div>
  );
}
