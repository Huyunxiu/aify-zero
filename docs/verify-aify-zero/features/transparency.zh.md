# 透明效果

> 中文副本。以 [transparency.md](./transparency.md) 为准。

透明效果是 Web 和 Electron 所有主题共用的外观设置。它默认关闭，并保留当前的模式偏好。
已确定的行为见[方案](../../plans/transparency.zh.md)。

## 子特性

- `Transparency` 开关控制整个窗口的毛玻璃效果。关闭时隐藏通透度滑块和背景图片控件，
  界面使用当前主题的原有样式。
- 通透度范围为 0 到 100，初始值为 60。侧栏比阅读区透出更多背景。系统主题在亮色模式使用
  3% 悬停叠色，暗色模式使用 6% 悬停叠色，选中叠色为 11%。
- 背景图片支持选择、更换和移除一张本地图片。没有内置图片。浏览器把图片存在 IndexedDB
  数据库 `aify-appearance`、存储区 `backgrounds`、键 `workspace` 中。图片不会上传，也不会
  跨设备同步。
- 背景模糊度只在设置了本地图片时显示。范围为 0 到 32 px，步长为 1，初始值为 0。它只改变
  图片滤镜，不改变布局或通透度。
- 即使背景模糊度为 0，菜单、对话框和其他浮层仍会模糊背后的内容。
- macOS 上的 Electron 在没有本地图片时使用原生窗口材质。本地图片优先于原生材质。Web 使用
  当前主题衍生的柔和底色。
- 系统开启减少透明度时，关闭毛玻璃效果并恢复当前主题的原有样式。

## 用户怎么走到这里

打开应用，按左下角的 `Settings`，再按 `Appearance`。`Transparency` 开关位于模式下面。
打开后显示 `Transparency level` 和 `Background image`。

透明效果开启时，`Choose image` 打开文件选择器。设置图片后，按钮变为 `Replace image`，
出现 `Remove image` 和 `Background blur`。支持 JPEG、PNG、WebP 和 AVIF。损坏的图片会显示
提示 `Cannot load or save this image. Try another image or check local storage.`，并保留
之前的图片。

在 macOS Electron 上，不开图片打开透明效果即可看到原生窗口材质。选择图片后图片替代原生
材质。移除图片后恢复原生材质。

## 用现场驱动

任意现场都行。设置这一趟用默认现场：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

打开登录链接，按 `Settings`，再按 `Appearance`。

- 开关：`getByRole("switch", { name: "Transparency" })`。
- 通透度：`getByRole("slider", { name: "Transparency level" })`。初始值为 60。`Home` 设为
  0，`End` 设为 100，方向键每次调整 1。
- 图片：`getByRole("button", { name: "Choose image" })` 或 `Replace image`，再用文件选择器。
  `Remove image` 清除已存图片。
- 背景模糊度：`getByRole("slider", { name: "Background blur" })`。初始值为 0，`End` 设为 32。
- 减少透明度：用 CDP 模拟 `prefers-reduced-transparency: reduce`，或修改系统设置。
- 持久化值：localStorage 键 `transparency`、`transparency-level`、`background-blur` 与
  `background-image-revision`；IndexedDB 数据库 `aify-appearance`、存储区 `backgrounds`、
  键 `workspace`。
- 对比度：`vp exec tsx docs/verify-aify-zero/scripts/contrast.ts` 输出每个主题、明暗模式和
  通透度下的最低对比度。

一趟算对的样子：刷新，或用同一 profile 重启 Electron 后，开关、通透度、背景模糊度和图片都
保留。关闭透明效果后恢复主题外观，同时保留通透度、背景模糊度和图片，供下次开启时使用。
图片不会发起上传请求。

随仓库的无头用例：

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/transparency.e2e.ts
```

## 注意

- 没有本地图片时背景模糊度滑块隐藏。移除图片后滑块隐藏，并保留已存的通透度与背景模糊度，
  供下一张图片使用。
- 关闭透明效果只隐藏控件，不清除已存值。不要期待它会重置。
- `data-native-glass` 只出现在 macOS 的 Electron 中。浏览器没有 `window.aifyDesktop`。
- 图片存在当前来源的浏览器 profile 中。新的 Playwright profile 或现场没有图片。
- 浮层使用自己的模糊效果，即使图片模糊度为 0 也一样。不要用 `--background-blur` 读取对话框
  或菜单的模糊值。
- 一趟在设置浮层上结束的验收，应先按 `Back to app` 再走下一个路由。
