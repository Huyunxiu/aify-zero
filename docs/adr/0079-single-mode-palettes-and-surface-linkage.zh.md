# 支持单模式调色板、柔色控件字墨以及跨表面联动

> 已被 [ADR-0067](./0067-declarative-css-themes-and-ui-parts.zh.md) 取代。

[ADR-0078](./0078-generated-theme-pipeline.zh.md) 将**调色板（palette）**与**配方（recipe）**分离，让所有调色板共享同一套抬升语言，并以预编译类名落到页面上。Dracula 和 Catppuccin 这类经典调色板带来了初版管线尚未覆盖的三个诉求：只发布单个**模式（mode）**的调色板、用主题自身深浅墨色替代纯黑纯白的填充控件文字，以及跟随当前调色板一起切换的代码块、Diff 与终端颜色。

## 允许单模式调色板锁定当前模式

`ThemeSpec.modes` 支持只声明单一模式（`light` 或 `dark`），也支持双模式。单模式调色板只为其声明的模式生成 CSS 块（例如 `.palette-dracula.dark`），在启用期间锁定界面的当前模式，同时保留读者此前保存的明暗偏好，并在主题选择器下方给出禁用原因提示。

替代方案是保留 `derivedModes` 并机械反推另一套模式。我们退役了 `derivedModes`，因为机械反推出来的配色往往背离原作者意图，而且锁定模式复用的是运行时 `custom` 配色已经建立的交互习惯。由于 `apps/web/index.html` 在任何打包脚本之前执行，其中维护了一张极小的 `lockedModes` 映射表，并由 `packages/ui/tests/theme-registry.test.ts` 与 `THEMES` 校对一致，确保首帧绘制前就能直接挂上 `.dark` 而不闪烁。

## 填充控件优先采用主题自身的深浅字墨

共用配方继续保留半透明的 `borderVeil` 和 `accentVeil` 薄雾规则，确保边框和悬停态在页面、卡片与浮层三种抬升表面上保持一致的视觉权重。在填充控件（`primary`、`destructive`、`warning`、`info`、`success` 与 `sidebar-primary`）上，`onColor()` 统一优先尝试主题自身的深色或浅色字墨（深色模式为 `neutral[10]` / `neutral[100]`；浅色模式为 `neutral[0]` / `neutral[100]`），只要满足 APCA >= 38 即采用，仅在对比度不足时退回纯黑或纯白。

把柔色字墨作为全站统一的配方规则，可以让所有调色板继续遵守同一本说明书，无需引入按调色板名区分的特判开关或单 token 覆盖。

## 通过共有 CSS 变量与按需主题加载联动语法和终端

内置调色板可以声明可选的 `syntax`（每个模式下的代码与 Diff 所用 Shiki 主题名）以及 `terminal`（每个模式下的 16 个 ANSI 颜色）：

- **终端色板（Terminal Palette）**：配方会为每套调色板和模式生成 `--terminal-0` 到 `--terminal-15` 共 16 个 CSS 变量——若调色板提供官方终端色板则直接使用，否则默认从其中性色阶与语义色阶自动推算并通过对比度检验（包括 `system` 与运行时 `custom`）。`terminal-view.css` 在 `.terminal-view .wterm` 中将 `--term-color-N` 映射到 `var(--terminal-N)`，避免 `@wterm/dom` 默认样式遮蔽 `:root` 变量。
- **语法主题（Syntax Theme）**：聊天与工具面板中的代码高亮（`highlighter.tsx`）和文件/差异预览（`code-preview.ts`）统一通过 `paletteSyntaxThemes(palette)` 解析 `{ code, diff }` 主题名。额外的语法主题（`catppuccin-latte`、`catppuccin-mocha`、`dracula`）仅在首次需要高亮时按需懒加载，不增加首屏体积；`--diffs-bg: transparent` 继续让预览底色自然融入当前面板。`system` 与 `custom` 保持使用 `github-light/dark` 与 `pierre-light/dark`。

## 考虑过的方案

- **保留 `derivedModes` 并为 Dracula 反推一套浅色模式**：能避免锁定主题开关，但会稀释 Dracula 的纯粹暗色气质，也在 `custom` 之外维护了两套不同逻辑。
- **在 `ThemeSpec` 中开放 `--border` 与 `--accent` 的逐 token 静态覆盖**：能保住官方硬色相边框，但会破坏嵌套卡片和浮层上的统一薄雾质感。
- **只为显式提供终端色板的调色板输出终端 ANSI 变量**：会让浅色 `system` 与 `custom` 终端继续套用 `@wterm/dom` 写死的暗色默认色板。
- **构建时把所有语法主题打进初始包**：实现更省事，但会让默认配色用户平白承担额外体积。

## 后果

- `ThemeSpec.modes` 变为可选子集；读取模式列表必须走辅助函数（`supportedModesOf`、`paletteModes`、`lockedPaletteMode`），不要直接假定 `.light` 和 `.dark` 同时存在。
- 每次新增单模式内置调色板，都需把它写入 `apps/web/index.html` 的 `lockedModes`，并由 `packages/ui/tests/theme-registry.test.ts` 锁住一致性。
- 修改 `recipe.ts` 中的 `--terminal-*` 生成逻辑会影响 `theme.generated.css`；改后需运行 `vp run theme` 重新生成，并在 `packages/ui/tests/theme-audit.test.ts` 中守卫 sRGB 色域与 APCA 对比度。
