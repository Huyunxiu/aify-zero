import type { Decorator, Preview } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { useLayoutEffect } from "react";

import { LangProvider, useLang } from "../src/blocks/lang-provider";
import { SubagentOpenerProvider } from "../src/blocks/subagent-open";
import { ThemeProvider, useTheme } from "../src/blocks/theme-provider";
import { AnchoredToastProvider, ToastProvider } from "../src/components/toast";
import { TooltipProvider } from "../src/components/tooltip";
import type { Lang } from "../src/i18n";
import type { Mode, PaletteChoice } from "../src/theme";
import { paletteNames } from "../src/theme";

import "../src/styles/globals.css";

/** The toolbar values. Each one names a choice the shipping apps also offer. */
type StoryGlobals = {
  language?: Lang;
  mode?: Mode;
  palette?: PaletteChoice;
};

/** One item per shipped palette, named by the registry rather than by hand. */
const PALETTE_ITEMS = paletteNames().map((name) => ({
  title: name.charAt(0).toUpperCase() + name.slice(1),
  value: name,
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
 * palette.
 */
function ToolbarEnvironment({
  children,
  language,
  mode,
  palette,
}: {
  readonly children: ReactNode;
  readonly language?: Lang;
  readonly mode?: Mode;
  readonly palette?: PaletteChoice;
}) {
  const { setPalette, setTheme } = useTheme();
  const { setLang } = useLang();

  useLayoutEffect(() => {
    if (palette !== undefined) {
      setPalette(palette);
    }
  }, [palette, setPalette]);

  useLayoutEffect(() => {
    setTheme(mode ?? "dark");
  }, [mode, setTheme]);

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
  const { language, mode, palette } = context.globals as StoryGlobals;

  return (
    <ThemeProvider defaultTheme="dark">
      <LangProvider>
        <TooltipProvider>
          <ToastProvider>
            <AnchoredToastProvider>
              <SubagentOpenerProvider value={NO_SUBAGENT_SELECTION}>
                <ToolbarEnvironment
                  language={language}
                  mode={mode}
                  palette={palette}
                >
                  <div className="min-h-screen bg-background text-foreground">
                    <Story />
                  </div>
                </ToolbarEnvironment>
              </SubagentOpenerProvider>
            </AnchoredToastProvider>
          </ToastProvider>
        </TooltipProvider>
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
    palette: {
      description: "The palette",
      name: "Palette",
      toolbar: {
        icon: "paintbrush",
        items: PALETTE_ITEMS,
        title: "Palette",
      },
    },
  },
  initialGlobals: {
    language: "en-US",
    mode: "dark",
    palette: "system",
  },
  parameters: {
    controls: { expanded: true },
  },
};

export default preview;
