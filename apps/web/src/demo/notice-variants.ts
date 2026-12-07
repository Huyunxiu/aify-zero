/**
 * The three completion-notice designs.
 *
 * The development page and the screenshot script read this one table, so a
 * variant cannot change its address in one place and keep the old one in the
 * other.
 */
export const NOTICE_VARIANTS = [
  {
    key: "compact",
    marker: "default",
    param: "1",
    shape: "rounded-md px-2 py-1.5",
  },
  { key: "header", marker: "border", param: "2", shape: "px-2" },
  {
    key: "separator",
    marker: "separator",
    param: "3",
    shape: "rounded-md py-1",
  },
] as const;

export type NoticeVariant = (typeof NOTICE_VARIANTS)[number]["key"];

/** The row for one variant. A known key always finds its row. */
export const noticeVariant = (key: NoticeVariant) =>
  NOTICE_VARIANTS.find((item) => item.key === key) ?? NOTICE_VARIANTS[0];
