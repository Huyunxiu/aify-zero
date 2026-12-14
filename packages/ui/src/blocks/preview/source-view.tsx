import type { CodeViewItem, FileContents } from "@pierre/diffs";
import { CodeView } from "@pierre/diffs/react";
import type { CodeViewReactOptions } from "@pierre/diffs/react";
import { useQuery } from "@tanstack/react-query";
import { useOptionalTheme } from "@workspace/ui/blocks/theme-provider";
import type { ThemeId } from "@workspace/ui/theme";
import { DEFAULT_THEME_ID, themeSyntaxThemes } from "@workspace/ui/theme";
import * as React from "react";
import { useTranslation } from "react-i18next";

export const CODE_VIEW_STYLE = { height: "100%", overflow: "auto" } as const;

export type DiffLayout = "unified" | "split";

export const DEFAULT_DIFF_LAYOUT: DiffLayout = "unified";

export function diffLayoutOf(stored: string | null): DiffLayout {
  return stored === "split" ? "split" : DEFAULT_DIFF_LAYOUT;
}

/**
 * Shared options for file, artifact source, and diff code previews.
 *
 * Keeps the background transparent so syntax tokens follow the active surface while
 * drawing the theme's matching syntax theme.
 */
export function codeViewOptions({
  isDark,
  layout = DEFAULT_DIFF_LAYOUT,
  themeId = DEFAULT_THEME_ID,
}: {
  readonly isDark: boolean;
  readonly layout?: DiffLayout;
  readonly themeId?: ThemeId;
}): CodeViewReactOptions<undefined, undefined> {
  const syntax = themeSyntaxThemes(themeId);
  return {
    theme: { dark: syntax.dark.diff, light: syntax.light.diff },
    themeType: isDark ? "dark" : "light",
    diffStyle: layout,
    overflow: "wrap",
    disableFileHeader: true,
    unsafeCSS: ":host { --diffs-bg: transparent; }",
  };
}

/** Fetch text source for HTML, Markdown, or CSV when inline text is not supplied. */
export function useArtifactTextSource(input: {
  readonly url?: string;
  readonly text?: string;
  readonly enabled?: boolean;
}) {
  const enabled =
    (input.enabled ?? true) &&
    input.text === undefined &&
    input.url !== undefined;
  const query = useQuery({
    queryKey: ["artifact-text-source", input.url],
    queryFn: async () => {
      if (!input.url) {
        return "";
      }
      const response = await fetch(input.url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.text();
    },
    enabled,
    retry: false,
  });

  return {
    content: input.text ?? query.data ?? "",
    isPending: input.text === undefined && enabled && query.isPending,
    isError: input.text === undefined && enabled && query.isError,
  };
}

/** Shared source-code viewer backed by `@pierre/diffs` CodeView. */
export function ArtifactSourceView({
  content,
  filename,
  id,
  isPending,
  isError,
}: {
  readonly content: string;
  readonly filename: string;
  readonly id: string;
  readonly isPending: boolean;
  readonly isError: boolean;
}) {
  const { t } = useTranslation();
  const theme = useOptionalTheme();
  const isDark = (theme?.resolvedMode ?? "light") === "dark";
  const themeId = theme?.themeId ?? DEFAULT_THEME_ID;

  const items = React.useMemo<CodeViewItem<undefined>[]>(
    () => [
      {
        file: { contents: content, name: filename } satisfies FileContents,
        id,
        type: "file",
      },
    ],
    [content, filename, id]
  );
  const options = React.useMemo(
    () => codeViewOptions({ isDark, themeId }),
    [isDark, themeId]
  );

  if (isPending) {
    return (
      <p className="p-4 text-muted-foreground text-sm">
        {t("artifacts.loading")}
      </p>
    );
  }
  if (isError) {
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
