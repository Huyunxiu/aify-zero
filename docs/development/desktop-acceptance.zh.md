# 桌面端验收

> 中文副本。以 [`desktop-acceptance.md`](./desktop-acceptance.md) 为准。

需要在真实 Electron 桌面外壳里证明改动时看这一页。[verify-aify-zero.md](../verify-aify-zero.zh.md)
驱动网页应用。桌面外壳共用同一份渲染端，但额外加载 `aify-app://app/`、preload 桥接
`window.aifyDesktop` 和主进程 IPC。使用共享辅助脚本走这条启动路径，不要每次再写新驱动。

## 启动共享辅助脚本

`docs/verify-aify-zero/scripts/desktop-scene.ts` 通过 `e2e/harness.ts` 启动一套隔离现场
（临时 HOME 和数据库、假供应商、真实 API、Vite 网页），写入桌面外壳令牌文件，用
`vp exec electron-forge start` 启动真实应用，并通过 Chrome DevTools Protocol 和主进程
Node inspector 连接。

检查外壳和桥接后停止：

```bash
vp exec tsx docs/verify-aify-zero/scripts/desktop-scene.ts --scenario edit-then-answer --smoke
```

它打印 `[verify-desktop] ready` 以及 `api`、`runDir`、`profileDir`、`cdp`、`inspect`、
`evidence`，并把 `smoke.json` 与 `electron.log` 写到
`.e2e/verify/evidence/desktop-<时间戳>/`。不带 `--smoke` 时，它保持现场直到 SIGINT 或
SIGTERM，然后停止 Electron 进程组和现场。

特性驱动可以导入辅助脚本：

```ts
import { startDesktopScene } from "./desktop-scene";

const scene = await startDesktopScene({
  scenario: "edit-then-answer",
  evidenceDir,
});
try {
  // scene.page 是连接到真实 Electron 窗口的 Playwright 页面。
  await scene.page.getByRole("button", { name: "Files" }).click();
  // scene.evalMain 在主进程执行代码，`electron` 在作用域内。
  const result = await scene.evalMain<{ visible: boolean }>(
    `const win = electron.BrowserWindow.getAllWindows()[0];
     return { visible: win !== undefined && win.isVisible() };`
  );
  console.log(result);
} finally {
  await scene.stop();
}
```

`scene.evalMain` 在主进程执行同步函数体并注入 `electron`，返回可 JSON 序列化的值。用它
读取窗口状态，或包装 `shell.showItemInFolder`、`shell.openPath` 证明副作用。始终在
`finally` 调用 `scene.stop()`：它会退出应用、停止自己启动的进程组、关闭浏览器并停止现场。

## 注意事项

- `AIFY_SERVER_MODE=attach` 让外壳连接到现场 API。辅助脚本设置 `AIFY_API_ORIGIN`，清掉
  其他 `AIFY_*` 变量，给外壳新的 `HOME` 和 `--user-data-dir`，并在启动前把现场令牌写入
  `access-token` 文件。
- 窗口文档是 `aify-app://app/`。等待受信任页面，不是等待 Vite 地址。开发期 Vite 可能在
  首次依赖优化后刷新一次；断言前先等已登录外壳（`Settings`）。
- `window.aifyDesktop` 已冻结（`Object.isFrozen === true`）。不要在渲染端重定义它的方法；
  用主进程 inspector（`scene.evalMain`）观察或包装主进程调用。
- `tsx` 编译的 `page.evaluate` 回调可能生成 `__name`；辅助脚本在特性断言前安装空操作
  `globalThis.__name`。
- 辅助脚本把 Electron 放在自己的进程组里，只停这一组。不要按进程名杀 Electron；另一个
  checkout 可能也开着实例。
- 辅助脚本需要已安装的工作区和原生包（`vp run doctor`）。macOS 上使用真实
  LaunchServices 和 App 图标；Windows 与 Linux 走回退适配器。
- 活体验收证据放在 `.e2e/verify/evidence/<时间戳>/`。把 `evidenceDir` 传给辅助脚本，里面
  保存 `electron.log` 以及你的截图或 JSON。
- 辅助脚本不运行 `vp run ready` 或 e2e。它们单独运行。
