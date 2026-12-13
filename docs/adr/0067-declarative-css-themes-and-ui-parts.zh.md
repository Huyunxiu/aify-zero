# 用声明式 CSS 主题、`--aify-*` 令牌与 `data-part` 界面部件取代构建期色阶生成

> 中文副本。以 [`0067-declarative-css-themes-and-ui-parts.md`](./0067-declarative-css-themes-and-ui-parts.md) 为准。

此前 [ADR-0052](./0052-generated-theme-pipeline.zh.md) 与 [ADR-0053](./0053-single-mode-palettes-and-surface-linkage.zh.md) 采用构建期 LCH 色阶与单一共用配方生成主题（`theme.generated.css`）。这套方案虽然保证了一致的对比度，却把所有皮肤都绑死在同一套表面阶梯、同一条边框公式和同一种阴影几何上，很难做出烟熏玻璃、磨砂瓷白、自定义边框粗细或零阴影纯扁平风格，也不利于为未来插件和样式片段开放清晰契约。

## 直接通过 `--aify-*` 主题令牌声明主题

每套内置主题现在都是 `packages/ui/src/theme/themes/` 下的纯 CSS 样式表，直接声明 `packages/ui/src/theme/contract.ts` 定义的全部公开 `--aify-*` **主题令牌**：

- 页面、卡片、浮层、侧边栏、品牌色、薄雾悬停态、边框、状态色与图表语义颜色。
- 层次阴影（`--aify-shadow-2xs` 至 `--aify-shadow-2xl`）。
- 表面几何、光学效果、字体排版、密度与滚动条（`--aify-radius`、`--aify-border-width`、`--aify-surface-blur`、`--aify-font-sans`、`--aify-font-mono`、`--aify-density`、`--aify-scrollbar-thumb*`）。
- 十六个 ANSI 终端色彩（`--aify-terminal-0` 至 `--aify-terminal-15`）。

`packages/ui/src/styles/globals.css` 将 `--aify-*` 令牌桥接为标准 shadcn 与 Tailwind v4 变量（`--background`、`--foreground`、`--primary`、`--radius`、`--shadow-*` 等），并保持 `@layer ui-sdk;` 位于第一行。业务组件继续只使用语义化 Tailwind 角色。

## 暴露稳定的 `data-part` 界面部件钩子

核心区域、浮层与浮层可见表面（`sidebar`、`popover`、`dialog`、`dialog-backdrop`、`menu`、`composer`、`session-panel`、`transcript`、`setting-group`、`code-block`）统一标注稳定的 `data-part` 属性。`packages/ui/src/theme/surfaces.css` 与未来的外部主题或 CSS 片段可以直接面向 `[data-part="..."]` 编写样式，而不必依赖脆弱的内部类名或 `ui-sdk` DOM 结构。

## 内置五套兼顾不透明与光学质感的主题

`packages/ui/src/theme/registry.ts` 注册了五套内置主题：

- `system`（支持浅色与深色双模式，默认挂在 `:root`，保持干脆克制的不透明工作台风格）。
- `slate`（单深色模式，冷黑岩灰搭配烟熏玻璃浮层）。
- `cinder`（单深色模式，暖炭灰搭配暖烟熏玻璃浮层）。
- `frost`（单浅色模式，冷瓷白搭配磨砂晶透浮层）。
- `paper`（单浅色模式，暖宣纸白搭配柔和瓷感浮层）。

`ThemeProvider`（`packages/ui/src/blocks/theme-provider.tsx`）与 `apps/web/index.html` 中的首帧脚本继续保留 `localStorage` 的 `"theme"` 键用于模式偏好（`light`、`dark`、`system`），并新增 `"ui-theme"` 键与 HTML `data-theme` 属性保存当前激活的主题标识。

## 备选方案

- **保留 LCH 色阶与配方生成器并叠加覆盖开关**：可保留三色运行时生成，但会不断堆砌边框宽度、模糊度和表面色覆盖开关，作者仍需把直觉色值反推成色阶编号。
- **继续以 shadcn 变量名（`--accent`、`--background`）作为对外主题契约**：`--accent` 在本项目中实际指悬停薄雾而非强调色，容易误导主题作者，且缺少表面光学、密度、边框宽度和终端色彩令牌。
- **在本次改动中一并实现本地目录扫描与 CSS 片段热加载**：提前引入服务端目录与运行时加载复杂度；当前先落定纯 CSS 主题文件、`--aify-*` 与 `data-part` 契约，未来插件系统挂载运行时主题无需返工。

## 后果

- 退役构建期主题生成管线（`generate-theme.ts`、`recipe.ts`、`palette.ts`、`ramp.ts`、`lch.ts`、`theme.generated.css`）、运行时三色 `custom` 生成器以及 30 个 `--neutral-*` 色阶工具类。
- 在 `packages/ui/GLOSSARY.zh.md` 中退役 `色阶 (Ramp)`、`调色板 (Palette)` 与 `配方 (Recipe)`，统一使用 `主题 (Theme)`、`主题令牌 (Theme Token)` 与 `界面部件 (UI Part)`。
- `packages/ui/tests/theme-contract.test.ts` 守卫每套内置主题的必填令牌完整性、`globals.css` 桥接、`@layer ui-sdk;` 层叠顺序以及基础阅读对比度下限，而不再强制固定表面阶梯或单一阴影公式。
