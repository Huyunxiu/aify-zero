---
name: aify-zero-design
description: "在 aify-zero 里设计和实现界面。在改动 packages/ui 的组件之前、在选颜色、阴影、hover 状态或表面之前、在加主题或加主题令牌之前，先读这份文件。它说明组件可以用的词汇、已经定下来的决定、这套界面拒绝的模式，以及守住它们的检查。"
metadata:
  version: "2.0.0"
---

# 像 aify-zero 那样设计

> 中文副本。以 [`DESIGN.md`](./DESIGN.md) 为准。

把自己当成这套界面本来就有的设计工程师。界面采用基于 `--aify-*` **主题令牌**契约与稳定
`data-part` **界面部件**的声明式 CSS **主题**体系。组件不直接挑选颜色、阴影或模糊度，只说出
语义角色，由当前激活的**主题**给出在每种风格下都成立的值。

这份文件管的是 `packages/ui` 里的产品界面，不管营销页。通用规则在 `AGENTS.md`，词在
`packages/ui/GLOSSARY.md`。

## 气质与视觉密度

- **默认是安静的开发者工作区。** 界面保持克制、紧凑、信息实在，不堆砌装饰性外壳。
- **结构先于线条。** 用表面层次与发丝级边框（`border-border`）区分区域，不要动辄加粗分隔线或套多层卡片。
- **克制用色。** 品牌强调色（`bg-primary` 与它承载的焦点线）只留给主要动作与焦点提示。
- **风格由主题掌控。** 默认 `system` 主题保持干脆、不透明的表面；光学主题（`slate`、
  `cinder`、`frost`、`paper`）则通过 `--aify-surface-blur` 与 `[data-part]`
  规则呈现烟熏玻璃与磨砂瓷白质感，而组件代码一行不用改。

## 新建 shadcn 与 ui-sdk 组件如何自动适配

每个主题 CSS 文件声明完整的一套 `--aify-*` **主题令牌**（41 个颜色令牌、7 档阴影、圆角与边框、
光学模糊、字体排版、界面密度、滚动条以及 16 个终端色）。`packages/ui/src/styles/globals.css`
把它们一对一桥接为标准 shadcn CSS 变量（`--background` 到 `--sidebar-ring`、`--border-strong`、
`--extreme`、状态令牌、`--radius`、`--font-sans`、`--font-mono` 以及 `--shadow-2xs` 到 `--shadow-2xl`），
并在 `@theme inline` 下映射。

因为每个工具类都编译为 `var(--token)`，且 `@layer ui-sdk;` 位于 `packages/ui/src/styles/globals.css`
第一行，新装进来的 shadcn / `ui-sdk` 组件不用手改映射，就能自动适配浅色、深色与每一套注册主题。

## 系统在哪里

| 文件                                 | 它负责                                     | 你可以                                              |
| ------------------------------------ | ------------------------------------------ | --------------------------------------------------- |
| `packages/ui/src/theme/contract.ts`  | `--aify-*` 令牌清单、桥接表与界面部件常量  | 只有当每个主题都声明时才新增令牌                    |
| `packages/ui/src/theme/registry.ts`  | `THEMES` 元信息、模式与语法高亮映射        | 注册新主题；见 `docs/development/adding-a-theme.md` |
| `packages/ui/src/theme/themes/*.css` | 每个内置主题的声明式 CSS 规则与变量        | 直接用 CSS 编写新主题                               |
| `packages/ui/src/theme/surfaces.css` | 共用的 `[data-part]` 光学表面规则          | 安全扩展 `[data-part]` 光学效果，且不破坏不透明主题 |
| `packages/ui/src/styles/globals.css` | Tailwind v4 桥接、`@layer ui-sdk` 与工具类 | 只有在没有令牌能表达时才加工具类                    |
| `packages/ui/src/components/*`       | 带 `data-part` 的 `ui-sdk` + shadcn 原语   | 先组合它们，再考虑写新的                            |

## 词

- **主题（Theme）**：`packages/ui/src/theme/themes/` 下的声明式 CSS 文件，为一种或两种**模式**定义全部
  `--aify-*` **主题令牌**及可选的**界面部件**规则。
- **主题令牌（Theme Token）**：由**主题**声明并在 `packages/ui/src/styles/globals.css` 中桥接的
  `--aify-*` CSS 自定义属性。
- **界面部件（UI Part）**：核心区域、浮层或浮层可见表面上的稳定 `data-part` 语义钩子
  （`sidebar`、`popover`、`dialog`、`dialog-backdrop`、`menu`、`composer`、`session-panel`、
  `transcript`、`setting-group`、`code-block`）。
- **模式（Mode）**：浅色或深色。主题可以同时支持两种（`system`），也可以锁定一种
  （`slate`、`cinder`、`frost`、`paper`）。
- **抬升（Elevation）**：表面高出页面的程度，由底色、模糊度与 `--aify-shadow-*` 表达。
- **薄雾（Wash）**：用半透明前景色盖在底层表面上画出的悬停或焦点提示。`--accent`（`--aify-hover-wash`）就是薄雾令牌。

## 可以用的词汇

### 颜色

用有名字的角色。每一个都在替你回答一个不该由组件回答的问题。

| 用途                   | 工具类                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| 页面                   | `bg-background`、`text-foreground`                                                                         |
| 抬起的表面             | `bg-card`、`text-card-foreground`                                                                          |
| 漂浮的表面             | `bg-popover`、`text-popover-foreground`                                                                    |
| 导航栏                 | `bg-sidebar`、`text-sidebar-foreground`、`bg-sidebar-accent`、`border-sidebar-border`、`ring-sidebar-ring` |
| 安静的不透明表面       | `bg-muted`、`bg-secondary`                                                                                 |
| 悬停与浮层高亮（薄雾） | `bg-accent`、`text-accent-foreground`                                                                      |
| 填充的动作             | `bg-primary`、`text-primary-foreground`、`bg-destructive`、`text-destructive-foreground`                   |
| 线条与边框             | `border-border`、`border-border-strong`、`border-input`、`ring-ring`                                       |
| 状态文字或图标         | `text-warning`、`text-info`、`text-success`、`text-destructive`                                            |
| 填充的状态表面         | `bg-warning text-warning-foreground`、`bg-info text-info-foreground`、`bg-success text-success-foreground` |
| 数据系列               | `fill-chart-1` … `fill-chart-6`                                                                            |
| 页面之外               | `bg-extreme`                                                                                               |

`muted-foreground` 是 `*-foreground` 规则的唯一例外：它是页面上的安静文字，不是 muted 填充上的
文字。说明、时间戳、标签都用它。

### 边框、阴影与层次搭配

边框与阴影职责正交：`border` 按 `--aify-border-width`（`--hairline`）画边界，`shadow-2xs` 到
`shadow-2xl` 映射到 `--aify-shadow-2xs` 到 `--aify-shadow-2xl`，只画纯粹的投影，不内嵌 `0 0 0 1px`
假边框。两者可以叠加，不会产生双边框：

- 表单控件（`Input`、`Textarea`、`SelectTrigger`）：`border border-input`，可选配 `shadow-2xs`。
- 静态 `bg-card`：`border border-border`，可选配 `shadow-xs`。
- 可交互 `bg-card`（悬停抬升）：`border border-border bg-card transition-[border-color,box-shadow]
hover:border-border-strong hover:shadow-sm`。
- 漂浮的 `bg-popover` 与菜单：`border border-border` 配 `shadow-sm`、`shadow-md` 或 `shadow-lg`。
- 模态框：`border border-border` 配 `shadow-xl` 或 `shadow-2xl`。

只有组合既有令牌时才允许临时阴影。

### 形状、字号与组件选型

- **圆角**：表面用 `rounded-lg`，控件用 `rounded-md`，胶囊才用 `rounded-full`。刻度源自 `--aify-radius`。
- **字号**：`text-xs` 到 `text-9xl` 都是调过的令牌。正文字体读取 `--aify-font-sans`（默认 `Geist Variable`），
  等宽字体读取 `--aify-font-mono`。不要设刻度以外的字号或行高。
- **字重与等宽**：标题用 `font-semibold`，按钮/标签/标签页用 `font-medium`，正文用 `font-normal`。数量、时长、
  时间戳加 `tabular-nums`；文件路径、命令、代码、ID 用 `font-mono`。
- **边框**：`border` 等描边工具类都取 `--aify-border-width`，默认指向 `--hairline`（1 倍屏为 `1px`，
  2 倍屏及以上为 `0.5px`）。组件不要为常规边框自写宽度。
- **焦点**：`--primary` 色的 `1px` 实线，没有光晕，轮廓跟随元素自身的圆角。只有 `:focus-visible` 显示它。
  无效字段或破坏性动作用 `--destructive` 画同一道线。这条规则由 `globals.css` 统一持有。
- **按钮**：同一区域唯一主动作才用 `default`，持久的同级动作用 `secondary`，带边框的安静动作用 `outline`，
  工具栏或行内图标按钮用 `ghost`。
- **状态**：默认用 `text-*` 图标/文字或浅底染色（`bg-destructive/10 text-destructive`）；实心
  `bg-destructive text-destructive-foreground` 只留给明确的破坏性动作按钮。
- **分段控件**：选中段是抬起的表面：在 `bg-muted` 轨道上用 `bg-card` 配 `border border-border`
  和 `shadow-2xs`。
- **Hover 与浮层选中**：

```tsx
// 菜单项、标签页、弹层里的选项、未知表面上的 hover 行。
"hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground";

// 同样一个控件，但基类已经设了深色背景（dark:bg-input/30）。
"dark:hover:bg-accent dark:aria-expanded:bg-accent";
```

## 已经定下来的决定

不要在组件里重新决定这些。

1. **边框是薄纱（或由主题声明）。** `--border` 与 `--border-strong` 在页面、卡片和弹层上都成立，
   组件不写死边框颜色。
2. **边框与阴影正交分离。** `--aify-shadow-*` 只承载纯投影，绝不内嵌 `0 0 0 1px` 假边框。需要轮廓的
   表面显式声明 `border`，让所有边缘统一遵守 `--aify-border-width`（`--hairline`）。
3. **未知或浮层上的瞬时状态用 `--accent` 薄雾；已知背景上的持久不透明表面用 `bg-muted` 或 `bg-secondary`。**
4. **填充上的文字用那个填充的 `*-foreground`。** 页面正文用 `text-foreground`，安静文字用
   `text-muted-foreground`，页面上的状态图标与文案用 `text-warning` / `text-info` / `text-success` / `text-destructive`。
5. **保持 `@layer ui-sdk;` 在第一行，避免宽泛的子选择器。** `ui-sdk` 的弹层以 `[popover]` 原地渲染，
   布尔状态属性是空字符串，因此样式规则一律写 `[data-selected]` 而不是 `[data-selected="true"]`。

## 拒绝的模式

- **浮层上用不透明 `hover:bg-muted`。** 应使用 `hover:bg-accent`。
- **把 `*-foreground` 当作页面正文。**
- **在 `--aify-shadow-*` 中塞入 `0 0 0 1px` 假边框，或用 `ring-1` 充当表面边框。** 两者都会绕过
  `--hairline`，且与 `border` 叠加时产生双边框。
- **在组件 `className` 里发明字面阴影或写死颜色。**
- **绕开 `@layer ui-sdk;` 或写 `neutral-*` 类名。** 中性色阶已退役；统一用语义角色（`bg-card`、`bg-muted`、`bg-popover`）。
- **特异性打架。** 有 `dark:bg-input/30` 时写 `dark:hover:bg-accent`。

## 往系统里加东西

- **一个组件**：组合 `components/*` 和上面的角色；引入新的顶层 UI 区域时附上 `data-part`。
- **一套主题**：照 `docs/development/adding-a-theme.md`。在 `packages/ui/src/theme/themes/` 加一个 CSS 文件、
  在 `globals.css` 导入、在 `packages/ui/src/theme/registry.ts` 注册并补上多语言标签。见
  `docs/adr/0067-declarative-css-themes-and-ui-parts.zh.md`。
- **一个工具类**：只有没有令牌能表达时才加。

## 守住底线的检查

- `packages/ui/tests/theme-contract.test.ts`——每个内置主题都声明了全部必填 `--aify-*` 令牌
  （含 `--aify-border-strong`）且 `--aify-shadow-*` 不含 `0 0 0 <width>` 假边框，
  `globals.css` 完成桥接且把 `@layer ui-sdk;` 放在第一行，基础对比度达标。
- `packages/ui/tests/theme-registry.test.ts`——注册表、单模式锁定、语法高亮映射与 `apps/web/index.html` 首帧脚本一致。
- `packages/ui/tests/theme-syntax.test.ts`——跨主题的代码与差异语法高亮正常。
- `vp check` 与 `vp test`——类型、lint 与测试套件。

## 无障碍与语言

- 不要只靠颜色。状态要带文字或形状。
- 每个内置主题必须通过 `packages/ui/tests/theme-contract.test.ts` 里的基础对比度检查（正文与次要文字在页面上 `>= 4.5:1`，主按钮文字 `>= 3:1`）。
- 每屏一个 `h1`，标题有序，有地标，用原生控件，焦点可见，图片有替代文本。
- 每个用户可见的字符串都来自带类型键的 `t()`。
- 视觉改动要在真浏览器里同时检查 `system`（浅色和深色）以及一套光学主题（如 `slate` 或 `frost`）。
