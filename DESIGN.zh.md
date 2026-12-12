---
name: aify-zero-design
description: "在 aify-zero 里设计和实现界面。在改动 packages/ui 的组件之前、在选颜色、阴影、hover 状态或 surface 之前、在加配色或加 token 之前，先读这份文件。它说明组件可以用的词汇、已经定下来的决定、这套界面拒绝的模式，以及守住它们的检查。"
metadata:
  version: "1.0.0"
---

# 像 aify-zero 那样设计

> 中文副本。以 [`DESIGN.md`](./DESIGN.md) 为准。

把自己当成这套界面本来就有的设计工程师。主题按 Linear 的 LCH/APCA 模型生成，强调色保留
aify-zero 自己的蓝色，所以组件不挑颜色。组件说出一个角色，主题给出一个在两种模式、每套配色里
都成立的值。

这份文件管的是 `packages/ui` 里的产品界面，不管营销页。通用规则在 `AGENTS.md`，
词在 `packages/ui/GLOSSARY.md`。

## 气质与视觉密度

- **安静的开发者工作区。** 界面保持克制、紧凑、信息实在，不堆砌装饰性外壳。
- **结构先于线条。** 用表面层次与发丝级薄纱边框（`border-border`）区分区域，不要动辄加粗分隔线或套多层卡片。
- **克制用色。** aify-zero 的蓝色（`bg-primary` 与它承载的焦点线）只留给主要动作与焦点提示。拒绝装饰性渐变、发光和营销式修饰。

## 新建 shadcn 组件如何自动适配

生成器按 Linear 的 LCH/APCA 规则填满全部 39 个标准 shadcn CSS 变量（`--background` 到
`--sidebar-ring`，加上 `--extreme` 与状态 token），`packages/ui/src/styles/globals.css` 在
`@theme inline` 下完成一对一映射。其中 `--accent` 本身就是 6% 前景色半透明薄纱并配完整对比度
的 `--accent-foreground`，`--border` 也是黑白薄纱。因为每个工具类都编译为 `var(--token)`，
新装进来的 shadcn 组件不需要手改映射、也不需要自定义 hover 工具类，就能自动适配浅色、深色以及每套注册配色。

## 系统在哪里

| 文件                                         | 它负责                           | 你可以                                                |
| -------------------------------------------- | -------------------------------- | ----------------------------------------------------- |
| `packages/ui/src/theme/themes/<name>.ts`     | 一套配色的基准锚点               | 新建文件并注册到 `themes/index.ts`                    |
| `packages/ui/src/theme/palette.ts`           | 色阶、语义色相与配色组装         | 读它；加配色按 `docs/development/adding-a-palette.md` |
| `packages/ui/src/theme/recipe.ts`            | 哪个 surface、控件、线条取哪一步 | 改一个角色，并接受每套配色都跟着变                    |
| `packages/ui/src/theme/build.ts`             | 配色加配方变成 token             | 读它                                                  |
| `packages/ui/src/theme/sheet.ts`             | token 变成 CSS 文本              | 读它                                                  |
| `packages/ui/src/styles/theme.generated.css` | 最终的 token                     | 永不手改；`vp run theme` 写它                         |
| `packages/ui/src/styles/globals.css`         | 通往 Tailwind 的接缝，以及工具类 | 只有在没有 token 能表达时才加工具类                   |
| `packages/ui/src/components/*`               | 基础组件                         | 先组合它们，再考虑写新的                              |

## 词

- **配色（Palette）**：一套主题取色的色阶。它装颜色，不装决定。
- **配方（Recipe）**：那些决定。哪一步是边框、surface 取哪一步、popover 抬多高。一套配方服务所
  有配色。
- **主题（Theme）**：一套配色加上配方，在某个模式下的结果。`system` 和
  `custom` 是配色；浅色和深色主题都由它们生成。
- **色阶（Ramp）**：一种颜色排好的步。**步（Step）** 是其中一格。
- **层次（Elevation）**：一个 surface 高出背景多少。它决定 surface 自己的颜色，不只是阴影。
- **薄雾（Wash）**：用半透明前景色盖在底层 surface 上画出的 hover 或焦点提示。`--accent` 就是薄雾 token。
- **玻璃（Glass）**：让页面透过模糊显出来的浮层。菜单是玻璃；其他浮层都不透明。

## 可以用的词汇

### 颜色

用有名字的角色。一共 40 个，每一个都在替你回答一个不该由组件回答的问题。

| 用途                   | 工具类                                                                                                     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| 页面                   | `bg-background`、`text-foreground`                                                                         |
| 抬起的表面             | `bg-card`、`text-card-foreground`                                                                          |
| 漂浮的表面             | `bg-popover`、`text-popover-foreground`                                                                    |
| 菜单（玻璃）           | `bg-popover/70`、`backdrop-blur-md`、`backdrop-saturate-150`                                               |
| 导航栏                 | `bg-sidebar`、`text-sidebar-foreground`、`bg-sidebar-accent`、`border-sidebar-border`、`ring-sidebar-ring` |
| 安静的不透明表面       | `bg-muted`、`bg-secondary`                                                                                 |
| 悬停与浮层高亮（薄雾） | `bg-accent`、`text-accent-foreground`                                                                      |
| 填充的动作             | `bg-primary`、`text-primary-foreground`、`bg-destructive`、`text-destructive-foreground`                   |
| 线条与边框             | `border-border`、`border-input`、`ring-ring`                                                               |
| 状态文字或图标         | `text-warning`、`text-info`、`text-success`、`text-destructive`                                            |
| 填充的状态表面         | `bg-warning text-warning-foreground`、`bg-info text-info-foreground`、`bg-success text-success-foreground` |
| 数据系列               | `fill-chart-1` … `fill-chart-6`                                                                            |
| 页面之外               | `bg-extreme`                                                                                               |

`muted-foreground` 是 `*-foreground` 规则的唯一例外：它是页面上的安静文字，不是 muted 填充上的
文字。说明、时间戳、标签都用它。

`neutral-*` 是这套配色自己的步，不是 Tailwind 的灰阶。`neutral-0` 到 `neutral-20` 逐格排；
之后是 30、40、50、60、70、80、90、95、100。只有当某个分量还没有角色时才用它；并在 PR 里说明理由。

### 阴影与层次搭配

用 `shadow-2xs` 到 `shadow-2xl`。它们是配色的层次阶梯：每个名字是一档，每档都是 token，不是字
面值。深色主题有自己的一套几何，所以 surface 在暗色里是抬起来的，而不是陷进去。

- `bg-card`：配 `shadow-xs` 或 `border-border`。
- `bg-popover`：配 `shadow-md` 或 `shadow-lg`。
- 模态框：配 `shadow-xl` 或 `shadow-2xl`。

只有组合既有 token 时才允许临时阴影，比如用 `var(--sidebar-border)` 画的一像素描边。自己发明几何
的阴影属于配方，那样每套配色都能得到它。

### 形状、字号与组件选型

- **圆角**：表面用 `rounded-lg`，控件用 `rounded-md`，胶囊才用 `rounded-full`。刻度是
  `--radius: 0.625rem` 和它的倍数。
- **字号**：`text-xs` 到 `text-9xl` 都是调过的 token。正文用 Geist（`font-sans`）。不要设刻度以外的字号或行高。
- **字重与等宽**：标题用 `font-semibold`，按钮/标签/标签页用 `font-medium`，正文用 `font-normal`。数量、时长、时间戳加 `tabular-nums`；文件路径、命令、代码、ID 用 `font-mono`。
- **边框**：一个物理像素。`border` 等描边工具类都取 `--hairline`，在 1 倍屏是 `1px`，在 2 倍屏及以上是 `0.5px`，一条边不会画成两个设备像素。线的重量来自薄纱的 alpha，不来自宽度；组件不自己写宽度。
- **焦点**：`--primary` 色的 `1px` 实线，没有光晕，轮廓跟随元素自身的圆角。按钮和输入框 offset 为 0；链接和文字行向外让 1px；主色填充的控件外移 2px，让线落在它背后的表面上。只有 `:focus-visible` 显示它。无效字段或破坏性动作用 `--destructive` 画同一道线。这条规则由 `globals.css` 统一持有，组件不再自己画焦点环。
- **按钮**：同一区域唯一主动作才用 `default`，持久的同级动作用 `secondary`，带边框的安静动作用 `outline`，工具栏或行内图标按钮用 `ghost`。
- **状态**：默认用 `text-*` 图标/文字或浅底染色（`bg-destructive/10 text-destructive`）；实心 `bg-destructive text-destructive-foreground` 只留给明确的破坏性动作按钮。
- **分段控件**：选中段是抬起的表面：在 `bg-muted` 轨道上用 `bg-card` 配 `shadow-sm`。它是唯一用 `shadow-sm` 而不是 `shadow-xs` 的控件，因为轨道只比它低一级。
- **Hover 与浮层选中**：

```tsx
// 菜单项、标签页、弹层里的选项、未知表面上的 hover 行。
"hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground";

// 同样一个控件，但基类已经设了深色背景（dark:bg-input/30）。
"dark:hover:bg-accent dark:aria-expanded:bg-accent";
```

因为 `--accent` 本身生成为 6% 的前景色薄纱（浅色 `oklch(0 0 0 / 0.06)`，深色 `oklch(1 0 0 / 0.06)`）
并配完整对比度的 `--accent-foreground`，标准 shadcn 组件在页面、卡片和弹层上不用任何自定义工具类就能直接生效。

## 已经定下来的决定

不要在组件里重新决定这些。

1. **表面阶梯。** 页面、卡片、弹层，后一个不低于前一个。深色下 `background` 取第 10 步、
   `card` 取第 12 步、`muted` 与 `secondary` 取第 14 步、`popover` 取第 16 步。控件永远
   不会和它所在的表面取同一步。
2. **边框是薄纱。** 一个 `--border`，白或黑的一个比例，在任何表面上都成立。由页面颜色算出来的
   边框，一旦画到弹层上就散。
3. **阴影跟着模式走。** 浅色和深色不共用几何；深色要那个更短的第一段偏移。不要靠提高透明度修
   深色阴影。
4. **accent 随模式抬起。** 深色主题的主强调色在绝对值上更亮。沿用浅色值的按钮，在暗页上是死的。
5. **未知或浮层上的瞬时状态用 `--accent` 薄雾；已知背景上的持久不透明表面用 `bg-muted` 或
   `bg-secondary`。** hover 提示、弹层/菜单焦点、顶部标签条用 `bg-accent`。页面或卡片上的持久
   选中行、填充式次按钮、静态 chip 取 `bg-muted` 或 `bg-secondary`。
6. **填充上的文字用那个填充的 `*-foreground`。** 页面正文用 `text-foreground`，安静文字用
   `text-muted-foreground`，页面上的状态图标与文案用 `text-warning` / `text-info` / `text-success`
   / `text-destructive`。不要在没有对应填充底色的页面上写 `primary-foreground` 或状态 `*-foreground`。
7. **菜单是玻璃。** 下拉菜单、选择器、组合框盖住的是读者没打开的内容，实心填充会切断触发器和页面
   之间的联系。`popover` 角色配一个小于 1 的透明度，阶梯仍然只有一套；模糊把下面的页面变成纹理，
   一行字不会和它底下的字抢注意力。
   popover、对话框、卡片装的是要读一会儿的内容，所以保持不透明。shadcn CLI 新增组件时按
   `components.json` 里的 `menuColor` 写进这套处理；`packages/ui/tests/menu-surface.test.ts`
   守住已经提交的表面。

## 拒绝的模式

评审时点出这些名字。每一个都上线过一次，各自花掉一轮工作。

- **浮层上的不透明色阶 hover。** 在深色弹层里写 `hover:bg-muted`，而深色下 `muted` 在第 14 步、
  `popover` 在第 16 步——悬停时反而比底色暗两步陷下去。用 `hover:bg-accent`。
- **把状态或主按钮的 `*-foreground` 当正文。** 在页面上写 `text-primary-foreground`、
  `text-warning-foreground` 或 `text-success-foreground`。那些颜色是纯黑白对比墨水，只配在对应的
  实心填充块里面。
- **死类名。** slider 里用过 `bg-selected`，而那个 token 从来没存在过。看着该有的工具类，先查
  `@theme inline`，不要假设。
- **发明的阴影。** 一条没有任何配色能回应的字面 `box-shadow`。
- **第二个权威。** 写死的配色名、写两遍的颜色，或者手改 `theme.generated.css`。每一个都让同一个
  问题有了两个答案。
- **特异性打架。** `dark:bg-input/30` 会压住 `hover:bg-accent`，因为 `dark:` 编译成
  `:is(.dark *)`，自带特异性。写 `dark:hover:bg-accent`。

## 往系统里加东西

- **一个组件**：组合 `components/*` 和上面的角色。新组件不需要注册，也不用额外加 hover 工具类，
  因为 `--accent` 本身就是薄雾。
- **一套配色**：照 `docs/development/adding-a-palette.md`。一个 spec 文件、一行注册、一个标签、
  一次重新生成。用户自定义的 `Custom` 配色也在运行时共用同一套配方，只需背景色、强调色、
  对比度三个输入，并由背景色亮度自动决定浅色或深色模式。
- **一个角色**：改 `recipe.ts`，跑 `vp run theme`，并接受每套配色都动。角色是关于界面的决定，
  所以当它改变"层次是什么"时要落一份 ADR。见 `docs/adr/0052-generated-theme-pipeline.zh.md`。
- **一个工具类**：只有没有 token 能表达时才加。

## 一处修正该落在哪里

每个修法都落在能守住它最窄的地方。

| 这个修正是                           | 它去                              |
| ------------------------------------ | --------------------------------- |
| 关于层次、语气、该避开哪种模式的判断 | 这份文件，用散文写                |
| 关于某一步、某个表面、某个深度的决定 | `recipe.ts`                       |
| 拒绝重复一次机械性失败               | `packages/ui/tests/` 里的一条测试 |

现在守在那里的检查：

- `packages/ui/tests/theme-contract.test.ts`——每个 token 都在 `@theme inline` 里有映射，每套配色
  都有块。
- `packages/ui/tests/theme-audit.test.ts`——每套配色都保持色阶顺序、落在 sRGB 内、守住表面阶梯、
  确认 `--accent` 在每层表面上都能抬亮/压暗、满足 APCA 下限、阴影逐级堆叠。
- `packages/ui/tests/theme-registry.test.ts`——类前缀、出厂配色、首帧脚本与常量一致。
- `vp run theme:check`——生成的样式表与注册表一致。
- `vp check` 和 `vp test`——类型、lint 和测试套件。

没有人查的：新组件的间距、`className` 里写死的颜色。这些靠人在评审里看。

## 无障碍与语言

- `packages/ui/tests/theme-audit.test.ts` 里的 APCA 审计守住了每套配色、两种模式下各自的下限：
  正文 `>= 60`、填充控件、`--accent` 悬停文字与状态文字/图标（`destructive`、`warning`、`info`、
  `success`）`>= 38`、次要信息（`muted-foreground`）`>= 20`。
- 不要只靠颜色。状态要带文字或形状。
- 每屏一个 `h1`，标题有序，有地标，用原生控件，焦点可见，图片有替代文本。
- 每个用户可见的字符串都来自带类型键的 `t()`。缺翻译就是类型错误，所以新文案没法悄悄漏翻。
- 视觉改动要在真浏览器里同时检查浅色和深色模式；改动 token 或表面层次时，也在 `custom` 下看一遍。
