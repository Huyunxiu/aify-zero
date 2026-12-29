import type { Decorator, Preview } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { useLayoutEffect } from "react";

import { LangProvider, useLang } from "../src/blocks/lang-provider";
import { SubagentOpenerProvider } from "../src/blocks/subagent-open";
import { ThemeProvider, useTheme } from "../src/blocks/theme-provider";
import { Toaster } from "../src/components/toast";
import type { Lang } from "../src/i18n";
import enCommon from "../src/i18n/locales/en-US/common.json";
import { installPrototypeAutomationFetch } from "../src/prototypes/automations/prototype-dialog-fetch";
import { installPrototypePluginFetch } from "../src/prototypes/plugins/plugin-detail-prototype-mock";
import type { Mode, ThemeId } from "../src/theme";
import { DEFAULT_THEME_ID, themeIds } from "../src/theme";

import "../src/styles/globals.css";

installPrototypeAutomationFetch();
installPrototypePluginFetch();

/** The toolbar values. Each one names a choice the shipping apps also offer. */
type StoryGlobals = {
  language?: Lang;
  mode?: Mode;
  theme?: ThemeId;
};

/** One item per shipped theme, named by the registry and en-US locale. */
const THEME_ITEMS = themeIds().map((id) => ({
  title: enCommon.settings.appearance.theme[id],
  value: id,
}));

/**
 * The opener a story gets.
 *
 * A story draws a record; it opens nothing. A click on a subagent card reports
 * no selection instead of reaching the address, which a story has none of.
 */
const NO_SUBAGENT_SELECTION = {
  selectedSubagentSessionId: undefined,
  select: () => {
    // A story opens no record.
  },
};

/**
 * Moves the toolbar choice into the theme and language providers.
 *
 * The providers hold their own state, because the shipping apps set it once. A
 * story needs the toolbar to decide instead, so this bridge writes the toolbar
 * values into them. It runs in a layout effect, so a switch paints no old
 * theme.
 */
function ToolbarEnvironment({
  children,
  language,
  mode,
  theme,
}: {
  readonly children: ReactNode;
  readonly language?: Lang;
  readonly mode?: Mode;
  readonly theme?: ThemeId;
}) {
  const { setThemeId, setModePreference } = useTheme();
  const { setLang } = useLang();

  useLayoutEffect(() => {
    if (theme !== undefined) {
      setThemeId(theme);
    }
  }, [setThemeId, theme]);

  useLayoutEffect(() => {
    setModePreference(mode ?? "dark");
  }, [mode, setModePreference]);

  useLayoutEffect(() => {
    if (language !== undefined) {
      setLang(language);
    }
  }, [language, setLang]);

  return <>{children}</>;
}

/**
 * Mounts every provider that the shipping apps mount.
 *
 * A story gets the real theme, language, tooltip, and toast providers, so a
 * popover, a tooltip, and a notice work without any setup. The toolbar values
 * come from the story context: a decorator can read them, and a component
 * inside the decorator cannot.
 */
const withEnvironment: Decorator = (Story, context) => {
  const { language, mode, theme } = context.globals as StoryGlobals;

  return (
    <ThemeProvider defaultModePreference="dark">
      <LangProvider>
        <Toaster>
          <SubagentOpenerProvider value={NO_SUBAGENT_SELECTION}>
            <ToolbarEnvironment language={language} mode={mode} theme={theme}>
              <div className="min-h-screen bg-background text-foreground">
                <Story />
              </div>
            </ToolbarEnvironment>
          </SubagentOpenerProvider>
        </Toaster>
      </LangProvider>
    </ThemeProvider>
  );
};

const preview: Preview = {
  decorators: [withEnvironment],
  globalTypes: {
    language: {
      description: "The interface language",
      name: "Language",
      toolbar: {
        icon: "globe",
        items: [
          { title: "English", value: "en-US" },
          { title: "中文", value: "zh-CN" },
        ],
        title: "Language",
      },
    },
    mode: {
      description: "The light or dark mode",
      name: "Mode",
      toolbar: {
        icon: "mirror",
        items: [
          { title: "Light", value: "light" },
          { title: "Dark", value: "dark" },
        ],
        title: "Mode",
      },
    },
    theme: {
      description: "The interface theme",
      name: "Theme",
      toolbar: {
        icon: "paintbrush",
        items: THEME_ITEMS,
        title: "Theme",
      },
    },
  },
  initialGlobals: {
    language: "en-US",
    mode: "dark",
    theme: DEFAULT_THEME_ID,
  },
  parameters: {
    controls: { expanded: true },
  },
};

export default preview;
