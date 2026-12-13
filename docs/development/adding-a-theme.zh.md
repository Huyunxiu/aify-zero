# 添加主题

> 中文副本。以 [`adding-a-theme.md`](./adding-a-theme.md) 为准。

**主题（Theme）** 是 `packages/ui/src/theme/themes/` 下的一个声明式 CSS 文件，为一种或两种**模式（Mode）**提供全部 `--aify-*` **主题令牌（Theme Token）**及可选的**界面部件（UI Part）**样式。契约与表面模型见 [ADR-0067](../adr/0067-declarative-css-themes-and-ui-parts.zh.md)。

## 1. 创建 CSS 文件

新建 `packages/ui/src/theme/themes/<id>.css`。

- 单模式主题：在 `:root[data-theme="<id>"], [data-theme="<id>"]` 下声明全部必填 `--aify-*` 令牌。
- 双模式主题：浅色写在 `:root[data-theme="<id>"], [data-theme="<id>"]`，深色写在 `:root[data-theme="<id>"].dark, [data-theme="<id>"].dark`。
- 必须包含 `packages/ui/src/theme/contract.ts` 中列出的全部颜色、阴影、表面光学（`--aify-surface-blur`）、形状（`--aify-radius`、`--aify-border-width`）、排版、滚动条以及 16 个终端色彩令牌。
- 可以按需在 `[data-theme="<id>"]` 作用域下针对稳定的 `[data-part="<part>"]` 选择器（如 `sidebar`、`popover`、`dialog`、`dialog-backdrop`、`menu`、`composer`、`session-panel`、`transcript`、`setting-group`、`code-block`）编写质感规则。不要使用宽泛的 `> *` 子选择器，因为 `ui-sdk` 的弹层会以 `[popover]` 原地渲染。

## 2. 在 `globals.css` 导入

在 `packages/ui/src/styles/globals.css` 中，将 `../theme/themes/<id>.css` 导入在 `system.css` 之后、`surfaces.css` 之前。

## 3. 注册元信息

在 `packages/ui/src/theme/registry.ts` 的 `THEMES` 中新增条目，填写 `modes`、`cssFile` 以及可选的 `syntax` 语法高亮映射；对象 key 就是主题 id。

在 `apps/web/index.html` 的 `themes` 映射中补充 `<id>`：单浅色填 `"light"`，单深色填 `"dark"`，双模式填 `null`，确保首帧绘制前校验主题并正确挂上 `.dark` 或 `.light`。

## 4. 添加多语言标签

在 `packages/ui/src/i18n/locales/en-US/common.json` 与 `packages/ui/src/i18n/locales/zh-CN/common.json` 中添加 `settings.appearance.theme.<id>`。外观设置与 `packages/ui/.storybook/preview.tsx` 会自动读取这些文案。

## 5. 验证

```sh
vp test packages/ui/tests/theme-contract.test.ts packages/ui/tests/theme-registry.test.ts packages/ui/tests/theme-syntax.test.ts
vp check
```

契约测试与注册表测试会自动校验 `THEMES` 中注册的每一套主题，包括全部必填 `--aify-*` 令牌、`globals.css` 桥接、基础对比度下限以及与 `apps/web/index.html` 首帧脚本的一致性。
