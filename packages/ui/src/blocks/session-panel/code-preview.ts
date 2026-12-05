/**
 * 代码视图的公共设置。
 *
 * 文件视图和改动视图上下摞着同一种内容区：一块自己滚动的代码区域。两边的
 * 主题、底色和滚动方式必须一致，否则切标签页时背景和高亮会跳。
 */
import type { CodeViewReactOptions } from "@pierre/diffs/react";
import type { PaletteChoice } from "@workspace/ui/theme";
import { paletteSyntaxThemes, SHIPPING_PALETTE } from "@workspace/ui/theme";

/** 内容区自己滚动，撑满面板剩下的高度。 */
export const CODE_VIEW_STYLE = { height: "100%", overflow: "auto" } as const;

/** 差异的排布：堆叠（上下）或并排（左右）。 */
export type DiffLayout = "unified" | "split";

/** 默认堆叠：一行占满宽度，长行更好读。 */
export const DEFAULT_DIFF_LAYOUT: DiffLayout = "unified";

/**
 * 存储里的排布换回取值；不认识的一律按默认算。
 *
 * @param stored - `localStorage` 里读到的原文；没有就是 null。
 * @returns 堆叠或并排。
 */
export function diffLayoutOf(stored: string | null): DiffLayout {
  return stored === "split" ? "split" : DEFAULT_DIFF_LAYOUT;
}

/**
 * Shared options for file and diff code previews.
 *
 * Keeps the background transparent so syntax tokens follow the active surface while
 * drawing the palette's matching syntax theme.
 */
export function codeViewOptions({
  isDark,
  layout = DEFAULT_DIFF_LAYOUT,
  palette = SHIPPING_PALETTE,
}: {
  readonly isDark: boolean;
  readonly layout?: DiffLayout;
  readonly palette?: PaletteChoice;
}): CodeViewReactOptions<undefined, undefined> {
  const syntax = paletteSyntaxThemes(palette);
  return {
    theme: { dark: syntax.dark.diff, light: syntax.light.diff },
    themeType: isDark ? "dark" : "light",
    diffStyle: layout,
    overflow: "wrap",
    disableFileHeader: true,
    unsafeCSS: ":host { --diffs-bg: transparent; }",
  };
}
