import type { CodeViewItem, FileContents } from "@pierre/diffs";
import { CodeView } from "@pierre/diffs/react";
import { useQuery } from "@tanstack/react-query";
import { useOptionalTheme } from "@workspace/ui/blocks/theme-provider";
import { DEFAULT_THEME_ID } from "@workspace/ui/theme";
import * as React from "react";
import { useTranslation } from "react-i18next";

import {
  CODE_VIEW_STYLE,
  codeViewOptions,
} from "../session-panel/code-preview";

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
  const { t } = useTranslation();
  const theme = useOptionalTheme();
  const isDark = (theme?.resolvedMode ?? "light") === "dark";
  const themeId = theme?.themeId ?? DEFAULT_THEME_ID;

  const sourceQuery = useQuery({
    queryKey: ["artifact-text-source", url],
    queryFn: async () => {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.text();
    },
    enabled: mode === "source" && text === undefined,
    retry: false,
  });

  const sourceText = text ?? sourceQuery.data ?? "";
  const items = React.useMemo<CodeViewItem<undefined>[]>(
    () => [
      {
        file: { contents: sourceText, name: filename } satisfies FileContents,
        id: url,
        type: "file",
      },
    ],
    [filename, sourceText, url]
  );
  const options = React.useMemo(
    () => codeViewOptions({ isDark, themeId }),
    [isDark, themeId]
  );

  if (mode === "source") {
    if (text === undefined && sourceQuery.isPending) {
      return (
        <p className="p-4 text-muted-foreground text-sm">
          {t("artifacts.loading")}
        </p>
      );
    }
    if (text === undefined && sourceQuery.isError) {
      return (
        <p className="p-4 text-destructive text-sm">
          {t("artifacts.unavailable")}
        </p>
      );
    }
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
