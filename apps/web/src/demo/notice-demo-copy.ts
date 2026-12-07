/**
 * The development page keeps its own words.
 *
 * The demo mounts only in development, so its copy stays out of the shared
 * catalogs and out of a production build.
 */
import { useLang } from "@workspace/ui/blocks/lang-provider";
import type { Lang } from "@workspace/ui/i18n";

export type NoticeDemoCopy = {
  readonly title: string;
  readonly variant: {
    readonly compact: string;
    readonly header: string;
    readonly separator: string;
  };
  readonly state: {
    readonly completed: string;
    readonly failed: string;
    readonly fired: string;
  };
  readonly viewOutput: string;
  readonly useLightTheme: string;
  readonly useDarkTheme: string;
};

const COPY: Record<Lang, NoticeDemoCopy> = {
  "en-US": {
    state: { completed: "Completed", failed: "Failed", fired: "Fired" },
    title: "Completion notice",
    useDarkTheme: "Use dark theme",
    useLightTheme: "Use light theme",
    variant: { compact: "Compact", header: "Header", separator: "Separator" },
    viewOutput: "View output",
  },
  "zh-CN": {
    state: { completed: "已完成", failed: "失败", fired: "已触发" },
    title: "完成通知",
    useDarkTheme: "使用深色主题",
    useLightTheme: "使用浅色主题",
    variant: { compact: "紧凑", header: "表头", separator: "分隔" },
    viewOutput: "查看输出",
  },
};

/** The page copy in the active language. */
export const useNoticeDemoCopy = (): NoticeDemoCopy => COPY[useLang().lang];
