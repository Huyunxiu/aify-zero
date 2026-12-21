# Storybook 是 UI 包里的本地工作台

中文副本。以 `0058-storybook-is-a-local-workbench-in-the-ui-package.md` 为准。

会话底部区域把 `Composer` 和缺模型警告条、排队的收件箱条目、`Background Dock`、
`Questionnaire` 接管、运行中的 steering 与 follow-up 控件、停止菜单，以及
`Context Occupancy` 圆环拼在一起。每一部分都有很多视觉和交互状态。一个实时的会话只会
走到其中少数几个，而专门造一条后端流程又很慢。开发者要看到错误状态、快满的窗口、窄
布局、第二种 `Palette` 或溢出的翻译，不必为此造流程。

## 决定

- **Storybook 放在 UI 包里。** 配置在 `packages/ui/.storybook`，一个 story 就在它演示的
  块或组件旁边。改一个块，离它的 story 只有一个目录。
- **story 是纯的、离线的。** story 只拿到普通的 prop 和 fixture 数据。它不用网络 mock，
  也不用路由 mock。一个 seam 需要路由或查询，就是信号：这个块必须先把值当作 prop 收下。
- **fixture 留在配置区。** 共享的构造器住在 `packages/ui/.storybook`，不在生产源码里。
  它们不进任何生产导出或打包产物。
- **工作台只在本地，有一个 CI 例外。** `storybook` 从仓库根目录运行，转交给 UI 包。
  `build-storybook`、Storybook 的测试运行器和视觉快照都不进 `vp run ready`，也不进
  CI。因为桌面端更新故事覆盖很多可见状态，e2e CI job 会启动工作台，为它们运行一个
  Playwright 冒烟测试。
- **`vp check` 覆盖配置和 story。** UI 包的 TypeScript 配置把两者都包含进来，所以改一个
  prop 名字或签名会让检查失败。
- **只用核心工具和无障碍插件。** Controls、Actions 和 Viewport 来自 Storybook 核心。
  `@storybook/addon-a11y` 加上对比度与标签检查。文档插件不要，因为 MDX 打包花构建时间，
  而 story 本身就是文档。

## 考虑过的选项

- **单独开一个 app 包。** 它让 UI 包不必有 Storybook 的开发依赖。代价是每个 story 都
  离自己的块很远，还需要第二套工作区别名，而它会和 UI 包的那套漂开。
- **在 story 里用网络和路由 mock。** mock 能让连着的视图渲染出来。它同时藏住了让视图难以
  测试的耦合，而且每个 mock 都是协议的第二份定义。
- **把全部 Storybook 检查放进 CI。** 每个 story 的构建和测试运行器都会给每次改动加几
  分钟，还会因为开发者跑一次本地就能发现的打包问题而失败。
- **文档插件。** MDX 页面要更重的构建，还给同一个块留下第二个描述它的地方。

## 后果

- 一个块从普通 prop 就能展示全部状态。有两个 seam 因此离开了会话：`ContextOccupancy`
  直接收一个 `Context Breakdown` 值，`Background Dock` 向它的 context 要子代理选择，
  不再读路由。
- 会话底部区域是纯的 `SessionComposer` 块，所以它的组合状态能离线渲染。
- 新的 story 用上线的全局样式表，以及主题、语言、tooltip 和 toast 的 provider。工具栏
  切换 `Palette`、模式和语言。
- Storybook 是开发者工具。它不是部署目标，也不是通用测试套件。
