# 界面图标使用 Kubai line 图标

> 中文副本。以 `0074-interface-icons-use-kubai-line-icons.md` 为准。

界面中原来由 Lucide 提供的图标，全部改用 Kubai line 图标。默认的**图标风格**是线条。**ThemeProvider**
持有当前**图标风格**，并提供 `iconStyle` 与 `setIconStyle`；调用方可以选择线条、线条双色、实心或
实心浅色。本次不增加设置界面，也不保留 Lucide 回退。

界面从 `@workspace/ui/icons` 导入图标，保留界面原来使用的名字。包装层从 **ThemeProvider** 读取
**图标风格**，应用界面的描边宽度，并让图标的动效跟随最近的按钮、链接或菜单项。

## 备选方案

- **保留 Lucide 图标。** Lucide 没有动效，也没有图标风格家族。界面会同时保留第二套图标库。
- **使用 Kubai layered 或 two-tone solid 图标。** 这两个包没有界面使用的通用控制图标（加号、勾、叉、
  箭头）。要覆盖整个界面，需要为这些控制图标另画新图标。
- **保留 Lucide 作为回退。** 回退会保留 Lucide 依赖和第二套图标路径。本次迁移把两者都去掉。
- **增加设置界面。** 本次不提供面向用户的图标风格控件。调用方通过 ThemeProvider 修改。

## 影响

- `lucide-react` 从 UI 包、桌面包、工作区 catalog 与 lockfile 中移除。
- 界面图标位于 `packages/ui/src/icons`。新增图标时在这里加一个包装，并按名字导入。
- 图标风格保存在 `icon-style` 键下，并随 ThemeProvider 跨标签页同步。
- `packages/ui/src/blocks/folder-icon.tsx` 里的自定义 `FolderIcon` 不是 Lucide 图标，保持独立。
- shadcn CLI 没有 Kubai 图标库。新的 shadcn 组件必须从 `@workspace/ui/icons` 导入图标。
