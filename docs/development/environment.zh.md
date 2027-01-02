# 环境

> 中文副本。以 [`environment.md`](./environment.md) 为准。

仓库除了 `node_modules` 还需要什么，以及检查在改动没碰过的文件里失败时怎么办。

## 安装

```bash
CI=true vp install --frozen-lockfile
```

直接 `vp install` 在要重建 `node_modules` 时会停下：

```text
ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY
```

它要一个终端来确认这次删除，而 agent 的 shell 没有终端。`CI=true` 替这一条命令回答一次。
`--frozen-lockfile` 让锁文件保持原样，所以这次安装也改不了任何一个依赖。

## Vite+ CLI

用 `vp --version` 与 `vp run doctor` 做环境诊断。生成清单里写的是 `vp env doctor`，但当前固定
的 Vite+ CLI 没有 `env` 命令。

如果 `vp run -r build` 报 `Cannot find module 'typescript'`，而 `node_modules/typescript` 存在，
说明全局 `vp` 载不到项目的可选 TypeScript peer。改用项目本地的二进制跑同一个任务：
`pnpm exec vp run -r build`（或 `pnpm exec vp run ready`）。这条命令在 macOS、Linux、Windows
上通用。

## 原生包

三个依赖按平台各发一个包：

| 依赖               | 做什么           | 目录                   |
| ------------------ | ---------------- | ---------------------- |
| `sharp`            | 附件里的图片解码 | `node_modules/@img`    |
| `@libsql`          | 数据库的原生绑定 | `node_modules/@libsql` |
| `@lydell/node-pty` | 终端的原生绑定   | `node_modules/@lydell` |

它们是可选依赖。一次跳过可选包的安装会把它们落下，而且不报错。缺口随后看起来像四件
互不相关的事：

| 症状                                  | 落在哪                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------ |
| 约 120 条类型错误                     | `packages/agent/src/attachments/`                                                          |
| 15 条测试失败                         | `attachments/normalize.test.ts`、`tools/read-file.test.ts`                                 |
| 一个构建任务失败                      | `scripts/stage-server-dist.ts`，报「sharp platform packages missing」                      |
| `vp run -r build` 找不到 `typescript` | 本机安装缺 TypeScript，或全局 `vp` 没有可选的 TypeScript peer（见 [Vite+ CLI](#vite-cli)） |
| 数据库或终端载不进来                  | 运行时                                                                                     |

这些文件没有一处是这次改动。`vp run doctor` 会点名缺的那个包，以及装它的命令。

## 终端的 PTY

受限沙箱可能在 `@lydell/node-pty` 已安装时仍然阻止创建 PTY。终端测试这时会因为
`posix_openpt`、`out of pty devices` 或 `forkpty(3) failed` 而无法启动 shell。它们遇到这些
错误会跳过，因为被测代码没有失败。要在沙箱外运行终端测试，或者让 CI 运行它们，才能
证明终端路径。

包里存在时，`vp run doctor` 会启动并关掉一个短 PTY。PTY 被阻止时它报告运行时警告，
不把它当成缺包。

## 浏览器

`vp run e2e` 要 Chromium。它不在 `node_modules` 里；Playwright 把它放在自己的缓存里，设了
`PLAYWRIGHT_BROWSERS_PATH` 就放在那里。`vp run doctor` 读的也是这两处。

e2e 配置和验证脚本会调用 `configurePlaywrightEnv()`。当前 checkout 有 `.e2e/browsers` 时用它，
否则在 worktree 的主 checkout 里找；Linux 上还会用那里存在的 `.e2e/sysroot/usr/lib/x86_64-linux-gnu`。
显式设置的 `PLAYWRIGHT_BROWSERS_PATH` 与 `LD_LIBRARY_PATH` 优先。每个操作系统都要装自己的浏览器。

```bash
vp exec playwright install chromium
```

装不了浏览器的 Linux 机器要按 [`docs/testing/e2e.zh.md`](../testing/e2e.zh.md) 里的手工步骤来。

## Container 隔离等级

只有当 macOS 的 Apple container 探针成功时，本机电脑才会在 `supportedIsolationTiers` 里报告
`container`。CLI 可能已经安装但服务尚未启动，此时容器运行会失败并报：

```text
Ensure container system service has been started with `container system start`.
```

在做容器隔离等级验收前，先检查并启动服务：

```bash
container system status
container system start --disable-kernel-install
```

验收结束后停止服务：

```bash
container system stop
```

`vp run doctor` 不检查容器服务。

## doctor 不查什么

它读包目录，启动一个短探针检查 PTY，并检查全局 `vp` 启动器能否通过 `NODE_PATH` 解析
TypeScript。它不跑模型、不起服务、不检查容器服务，也不看配置。干净的 CI 安装什么都不缺，所以 CI 不跑它；
本地和 CI 说法不一致时，它才有用。
