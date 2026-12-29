# 将边框边缘与抬升阴影正交分离

> 中文副本。以 [`0095-separate-border-edges-from-elevation-shadows.md`](./0095-separate-border-edges-from-elevation-shadows.md) 为准。

此前，全部七档抬升阴影令牌（`--aify-shadow-2xs` 至 `--aify-shadow-2xl`）的第一层都包含一条
`0 0 0 1px` 假边框。随后 `globals.css` 将 `border` 工具类切换为 `--aify-border-width`
（`--hairline`，2 倍屏为 `0.5px`），一旦表面同时使用 `border` 和 `shadow-*`，就会出现双层边
（内侧 `0.5px` 边框紧贴外侧 `1px` 阴影描边）。为了回避双边框，`DESIGN.md` 与 `surfaces.css`
曾限制表面只能二选一，导致可交互卡片无法实现「常态细边框 → 悬停边框加深 + 柔和阴影」的自然反馈。

## 保持边框与阴影正交

- **边缘归 `border` 负责。** 任何需要轮廓的表面都显式声明 `border` 与语义边框角色（`border-border`、
  `border-border-strong`、`border-input` 或 `border-sidebar-border`）。所有常规边缘因此统一遵循
  `--aify-border-width`（`--hairline`），不再依赖 `ring-1` 或阴影假边。
- **交互边框强调使用 `--aify-border-strong`。** 每个**主题**声明 `--aify-border-strong`，桥接为
  `--border-strong` 与 `--color-border-strong`（`border-border-strong`）。浅色主题提高暗色边框透明度，
  深色主题提高亮色边框透明度，组件无需手写临时透明度覆盖。
- **抬升归 `--aify-shadow-*` 负责。** 七档阴影令牌（`--aify-shadow-2xs` 至 `--aify-shadow-2xl`）
  只定义纯粹的多层投影，不含任何 `0 0 0 <width>` 假边框。可交互卡片可以组合两者：`border
border-border bg-card transition-[border-color,box-shadow] hover:border-border-strong
hover:shadow-sm`。

## 考虑过的方案

- **继续在 `--aify-shadow-*` 中保留 `0 0 0 1px` 假边并禁止 `border` + `shadow-*` 共用。**
  无需迁移仅靠阴影画边的旧组件，但阻断了带边框卡片在悬停时叠加阴影，使高分屏阴影边缘比 `--hairline`
  粗一倍，且持续与默认带 `border` 的 shadcn / `ui-sdk` 原语冲突。
- **全仓放弃 CSS `border`，统一用 `box-shadow: 0 0 0 1px` 画边。** 虽然把描边收进同一属性，但会
  丢失 `--hairline`（`0.5px`）锐利度，易被父容器 `overflow: hidden` 裁切，并与八十余个已使用
  Tailwind / shadcn `border` 工具类的文件冲突。

## 后果

- `packages/ui/tests/theme-contract.test.ts` 强制校验全部内置主题声明 `--aify-border-strong`，并
  拒绝 `--aify-shadow-*` 中出现任何 `0 0 0 <width>` 假边框层。
- 原先仅依赖阴影假边呈现轮廓的表面（弹层、菜单、模态框、Toast、设置组、审批卡、问卷、面板岛与状态条）
  统一补齐显式 `border border-border`，移除 `ring-1` 假边框与 `border-none shadow-xs` 表单绕路写法。
- 外部**主题**与**插件视图**通过 `REQUIRED_THEME_TOKENS` 与 `readHostThemeVariables()` 自动获得
  `--aify-border-strong`。
