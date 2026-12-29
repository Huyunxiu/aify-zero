# Storybook

> 中文副本。以 [`storybook.md`](./storybook.md) 为准。

工作台只拿普通的值画一个区块，不联网、不走路由。维持这一点的规则在
[ADR-0058](../adr/0058-storybook-is-a-local-workbench-in-the-ui-package.md)。这一页说怎么跑
工作台、怎么看一个故事。

## 跑工作台

```bash
vp run storybook
```

它在 `http://localhost:6006` 应答。工具栏切换 Palette、模式和语言。故事放在它演示的区块旁
边，它的 id 就是工作台 URL 里 `/story/` 之后那一段，或者在
`http://localhost:6006/index.json` 里。

工作台是开发工具：它不在 `vp run ready` 里。有一个 CI 冒烟测试会启动工作台，检查桌面端
更新故事：

```bash
vp run e2e:storybook
```

这个测试检查 18 个更新故事、真实点击的交互流程、最坏情况布局、一个用系统主题的英文浅色
模式画面，以及一个用 Slate 主题的中文深色模式画面。工作台的其余部分仍只在本地。

同一条命令也会检查筛选栏故事：键盘与焦点、多选、窄视口翻转、换行，以及浅色、深色和光学主题。

它还会运行每个带 `play` 函数的故事；Storybook 报出控制台或页面错误时，测试失败。

## 截一个故事

`scripts/shot-story.ts` 把一个故事渲染成 PNG。它需要工作台正在跑：

```bash
vp run storybook                                    # 一个终端
vp exec tsx scripts/shot-story.ts \
  --story blocks-composer--empty \
  --out /tmp/empty.png
```

`--globals` 传工具栏的值，这样截图才证明得了要证明的那个现场：

```bash
vp exec tsx scripts/shot-story.ts \
  --story blocks-sessioncomposer--worst-case \
  --globals "language:zh-CN;mode:light" \
  --out /tmp/worst-case-zh-light.png
```

脚本自己在 `.e2e/` 下找浏览器和它的库，先找当前 checkout，再找同一个仓库的主 checkout。
所以没有 root 的机器在调用处不需要设任何变量。其余选项写在脚本开头的注释里。

机器上有中文字体，中文标签才画得出来。装法见
[docs/testing/e2e.md](../testing/e2e.md#中文要字体)。
