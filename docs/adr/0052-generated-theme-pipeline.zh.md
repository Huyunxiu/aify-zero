# 由配色与配方编译生成主题类

> 已被 [ADR-0067](./0067-declarative-css-themes-and-ui-parts.zh.md) 取代。

此前 `globals.css` 在 `@theme inline` 中声明手写的 `color-mix()` token 以及一套浅色阴影，既无法支持深色阴影，也无法支持第二套配色。现在界面主题统一由构建期管线生成：`packages/ui/src/theme` 与 `scripts/generate-theme.ts` 共同输出 `packages/ui/src/styles/theme.generated.css`。

## 只改值，保留公开命名

生成器保留全部公开的 shadcn token 名称（如 `--background`、`--border`、`--ring`、`--accent`）、三十个 `--neutral-*` 色阶以及七个 `--shadow-*` 名称，新安装的 shadcn 组件无需手改即可自动适配。

`--accent` 生成为 6% 的前景色薄雾（浅色模式 `oklch(0 0 0 / 0.06)`，深色模式 `oklch(1 0 0 / 0.06)`），搭配完整对比度的 `--accent-foreground` 字墨；标准类名 `hover:bg-accent` 与 `focus:bg-accent` 无需自定义工具类即可在各层表面（`background`、`card`、`popover`）上抬亮或压暗。

`globals.css` 将 `--shadow-2xs` 到 `--shadow-2xl` 映射到 `var(--elevation-*)`，`theme.generated.css` 再按模式填入不同的阴影几何：浅色表面使用远且柔和的阴影，深色表面使用短偏移、高不透明度的阴影。

契约规则很严格：值可以变化，名称可以新增，但不能删除或重命名任何公开名称（由 `packages/ui/tests/theme-contract.test.ts` 守卫）。

## 配色与配方分离

**配色（Palette）**提供色阶——既可以由中性基准色和强调基准色生成，也可以通过 `overrides` 配合 `rampThrough()` 直接传入。共用的**配方（Recipe）**把色阶步值映射到 token、边框、薄雾与层次阴影（第 10 步为页面，第 14 步为控件表面，第 18 步为边框，浅色浮层为第 0 步、深色浮层为第 16 步，深色侧边栏下沉到第 6 步）。

所有配色共享同一套层次语言。新增配色只需在 `packages/ui/src/theme/themes/` 下加一个 spec 文件，无需修改配方。

## 把每套配色编译为类名，并在首帧绘制前挂上

`theme.generated.css` 为出厂配色生成 `:root` 与 `.dark`，为其他内置配色生成 `.palette-<name>` 与 `.palette-<name>.dark`。切换内置配色或模式只需一次 `classList` 调用，无需运行时重算。

当用户选择运行时的 `custom` 配色时，浏览器调用同一套纯函数管线（经由 `renderModeSheet`），将结果写入作用在 `:root.palette-custom` 的 `<style id="aify-custom-palette">` 中，并由背景亮度（`L* > 50`）决定浅色或深色模式。自定义参数与渲染后的 CSS 会同时缓存进 `localStorage`。

`apps/web/index.html` 中的一段小内联脚本会在首帧绘制前读取存储值、写上模式和配色类名，并恢复缓存的自定义 `<style>`，避免页面闪烁。`packages/ui/tests/theme-registry.test.ts` 会把脚本里写死的存储键、出厂配色名、样式节点 id 和类前缀与常量比对，防止漂移。

## 考虑过的方案

- **继续使用手写 `color-mix()` token，或把 token 重命名为生成器自己的词汇**：无法支持第二套配色，或者会破坏依赖公开命名的新装 shadcn 组件。
- **只用一种阴影颜色按模式改透明度，或拆出深色专用阴影工具类**：光调透明度修不好浅色几何在深色底上的观感，而按模式拆工具类会把模式判断泄漏到每个组件调用处。
- **所有配色都只从三个颜色生成，或允许每个配色自带映射**：会破坏自带色阶的配色（如 Solarized），或者导致不同配色的层次感彼此漂移。
- **运行时注入 `CSSStyleSheet`（`adoptedStyleSheets`）或写内联自定义属性（`style.setProperty`）**：每次切换模式都要重算并重写约七十条声明，还要处理与编译块之间的优先级规则。在所有配色都随构建发布时并不需要这套机制。

## 后果

- 不要在 `globals.css` 或 `theme.generated.css` 中手改颜色；修改主题代码后用 `vp run theme` 重新生成，并用 `vp run theme:check` 校验。
- 新增配色只需一个 spec 文件、一行注册表配置和一组多语言标签，会使 `theme.generated.css` 增加约 4 KB（gzip 前）。
- 修改配方会同时影响所有配色，评审 diff 时应直接对照 `theme.generated.css`；`theme-contract.test.ts`、`theme-audit.test.ts` 与 `theme-registry.test.ts` 共同守住不变量。
- 运行时 `custom` 路径会把与内置配色同一套配方算出的结果写入 `:root.palette-custom` 作用域下的单个 `<style id="aify-custom-palette">` 节点；只要内置配色仍由构建产物提供，就无需为内置配色保留运行时样式注入。
