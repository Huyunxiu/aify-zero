# 加一套配色

配色是一套主题取色的色阶。配方是共用的，所以一套配色最多可以给出两个主题，每个支持的模式一个。
这套生成管线——包括配色与配方的分工、单模式锁定以及配色如何到达页面——见
[ADR-0052](../adr/0052-generated-theme-pipeline.zh.md) 与
[ADR-0053](../adr/0053-single-mode-palettes-and-surface-linkage.zh.md)。

## 1. 写 spec

靠基准色生成的配色，大约十五行。`system` 是样板：

```ts
// packages/ui/src/theme/themes/ayu.ts
import { parseOklch } from "../lch";
import type { ThemeSpec } from "../palette";

export const ayuTheme: ThemeSpec = {
  name: "ayu",
  accent: parseOklch("oklch(0.72 0.14 78)"),
  contrast: 30,
  modes: {
    light: { background: …, foreground: …, extreme: parseOklch("oklch(1 0 0)") },
    dark: { background: …, foreground: …, extreme: parseOklch("oklch(0 0 0)") },
  },
};

export default ayuTheme;
```

三个基准就是全部：

| 字段         | 是什么                                              |
| ------------ | --------------------------------------------------- |
| `background` | 页面底色，第 10 步                                  |
| `foreground` | 正文颜色，第 100 步                                 |
| `extreme`    | 页面之外的极色，第 0 步——浅色模式是白，深色模式是黑 |

`accent` 在两个模式里保持同一个色相。`contrast` 是色阶的疏密，30 是设计时的间距。中性色阶、
语义色、边框和层次，全都来自配方。

自带色阶的配色不生成色阶。它把值写进 `overrides`，每个模式一组，只向配方要层次。
可选的 `shadowIntensity` 在配色自己的阴影几乎看不见时压低阴影阶梯。

调色板可以在 `modes` 中同时声明 `light` 与 `dark`，也可以在原作者只发布单一模式时只声明一个模式（例如纯暗色配色）。选中单模式配色时，设置页会锁定当前模式并保留读者原先保存的明暗偏好；同时需要把单模式内置配色登记到 `apps/web/index.html` 的 `lockedModes` 中，让首屏绘制直接加上正确的 `.dark` 或 `.light` 类而不闪烁。

调色板还可以声明可选的 `syntax`（各模式下代码与 Diff 使用的语法主题名）和 `terminal`（各模式下的 16 个 ANSI 颜色）。缺省时，共用配方会保持默认语法主题，并自动从该调色板的中性与语义色阶算出通过对比度校验的 16 个终端颜色。

## 2. 注册

把键加进 `packages/ui/src/theme/themes/index.ts` 的 `SPECS`。这一行定义了 `PaletteName`，
所以生成器就认 `--theme <name>`，设置页也会列出它。

## 3. 加标签

把 `settings.appearance.palette.<name>` 加进
`packages/ui/src/i18n/locales/en-US/common.json`，以及它旁边的中文副本。这个键对着
`PaletteName` 检查，所以缺标签的配色过不了构建。

## 4. 重新生成样式表

```sh
vp run theme
vp run theme:check
```

第一条写 `packages/ui/src/styles/theme.generated.css`；第二条证明这个文件与注册表一致。一套配色
在那个文件里大约占四 KB（gzip 前）。

## 5. 测值

registry 和 contract 那两组测试会自动带上新名字，不用改。它们覆盖类前缀、首帧脚本和 token
映射。它们不检查这套配色是否符合作者本意，因为发布的数字只有你手里有。新增值测试文件 `packages/ui/tests/theme-<name>.test.ts`，每个区块断言一个 token。

## 不用改的地方

`apps/web/index.html` 的首帧脚本和设置页都读注册表。例外是出厂配色：一套配色要占 `:root` 时，
得改 `SHIPPING_PALETTE`——脚本里 `system` 是手写的，而
`packages/ui/tests/theme-registry.test.ts` 会对比这两处。

## 审计到哪里为止

`packages/ui/tests/theme-audit.test.ts` 让每套配色都过一遍任何配色都必须成立的属性：色阶顺序、
sRGB 范围、surface 阶梯、阅读对比度、阴影。自带色阶的配色在两个步值之间可以停住不动，所以只有
生成的色阶必须一直朝一个方向走。

那文件最后一节放的是只有出厂配色才成立的断言：品牌色、更细的 hover 间距、更大的 popover
落差、更安静的 ring。新配色由前半部分审计，最后一节可以由它自己收紧或放宽。
