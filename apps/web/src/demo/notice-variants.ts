/**
 * The three completion-notice designs.
 *
 * The development page and the screenshot script read this one table, so a
 * variant cannot change its address in one place and keep the old one in the
 * other.
 */
export const NOTICE_VARIANT_ROWS = {
  compact: {
    key: "compact",
    marker: "default",
    param: "1",
    shape: "rounded-md px-2 py-1.5",
  },
  header: { key: "header", marker: "border", param: "2", shape: "px-2" },
  separator: {
    key: "separator",
    marker: "separator",
    param: "3",
    shape: "rounded-md py-1",
  },
} as const;

export type NoticeVariant = keyof typeof NOTICE_VARIANT_ROWS;

/** The rows in display order. */
export const NOTICE_VARIANTS = Object.values(NOTICE_VARIANT_ROWS);
