import type { CodeSyntaxTheme } from "@workspace/ui/theme";
import { DEFAULT_SYNTAX_THEMES } from "@workspace/ui/theme";
import * as React from "react";
import type { GrammarState, HighlighterCore, ThemeInput } from "shiki/core";
import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

// Load each language only on first use so the initial bundle stays small.
const languages = {
  bash: () => import("shiki/langs/shellscript.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  php: () => import("shiki/langs/php.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  ruby: () => import("shiki/langs/ruby.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  svelte: () => import("shiki/langs/svelte.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  vue: () => import("shiki/langs/vue.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
};

const aliases: Record<string, keyof typeof languages> = {
  "c++": "cpp",
  cs: "csharp",
  golang: "go",
  htm: "html",
  js: "javascript",
  jsonc: "json",
  kt: "kotlin",
  md: "markdown",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  ts: "typescript",
  yml: "yaml",
  zsh: "bash",
};

// Exhaustive map for every non-default syntax theme so additions cannot miss a loader.
type ExtraCodeSyntaxTheme = Exclude<
  CodeSyntaxTheme,
  "github-light" | "github-dark"
>;

const extraThemes: Readonly<
  Record<ExtraCodeSyntaxTheme, () => Promise<ThemeInput>>
> = {
  "catppuccin-latte": () => import("shiki/themes/catppuccin-latte.mjs"),
  "catppuccin-mocha": () => import("shiki/themes/catppuccin-mocha.mjs"),
  dracula: () => import("shiki/themes/dracula.mjs"),
};

let highlighter: Promise<HighlighterCore> | undefined;

function getHighlighter() {
  highlighter ??= createHighlighterCore({
    themes: [
      import("shiki/themes/github-light.mjs"),
      import("shiki/themes/github-dark.mjs"),
    ],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });

  return highlighter;
}

const themeLoads = new Map<CodeSyntaxTheme, Promise<void>>();

const isExtraSyntaxTheme = (
  theme: CodeSyntaxTheme
): theme is ExtraCodeSyntaxTheme => theme in extraThemes;

async function ensureThemeLoaded(
  shiki: HighlighterCore,
  theme: CodeSyntaxTheme
): Promise<void> {
  if (shiki.getLoadedThemes().includes(theme) || !isExtraSyntaxTheme(theme)) {
    return;
  }
  const loader = extraThemes[theme];
  let pending = themeLoads.get(theme);
  if (pending === undefined) {
    pending = loader()
      .then((loaded) => shiki.loadTheme(loaded))
      .catch((error: unknown) => {
        themeLoads.delete(theme);
        throw error;
      });
    themeLoads.set(theme, pending);
  }
  await pending;
}

function getLanguage(language: string) {
  const name = language.toLowerCase();

  if (name in languages) {
    return name as keyof typeof languages;
  }

  return aliases[name] ?? null;
}

const DEFAULT_CODE_THEMES: { light: CodeSyntaxTheme; dark: CodeSyntaxTheme } = {
  light: DEFAULT_SYNTAX_THEMES.light.code,
  dark: DEFAULT_SYNTAX_THEMES.dark.code,
};

// Load one language and the requested light/dark syntax themes; returns null for unknown languages.
export async function loadHighlighter(
  language: string,
  themes: {
    light: CodeSyntaxTheme;
    dark: CodeSyntaxTheme;
  } = DEFAULT_CODE_THEMES
) {
  const lang = getLanguage(language);

  if (!lang) {
    return null;
  }

  const shiki = await getHighlighter();

  const tasks: Promise<void>[] = [
    ensureThemeLoaded(shiki, themes.light),
    ensureThemeLoaded(shiki, themes.dark),
  ];
  if (!shiki.getLoadedLanguages().includes(lang)) {
    tasks.push(shiki.loadLanguage(languages[lang]));
  }
  await Promise.all(tasks);

  return {
    // Return React nodes per line plus the final grammar state for incremental streaming.
    highlight(code: string, state?: GrammarState) {
      const { tokens } = shiki.codeToTokens(code, {
        lang,
        themes,
        defaultColor: false,
        grammarState: state,
      });

      return {
        lines: tokens.map((line) =>
          line.map((token, index) => (
            <span
              className="text-(--shiki-light) dark:text-(--shiki-dark)"
              key={index}
              style={token.htmlStyle as React.CSSProperties}
            >
              {token.content}
            </span>
          ))
        ),
        state: shiki.getLastGrammarState(tokens),
      };
    },
  };
}
