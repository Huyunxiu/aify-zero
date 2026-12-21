# 桌面端更新使用 GitHub Releases 与本机回环移交

> 中文副本。以 [`0086-desktop-updates-use-github-releases-and-loopback-handoff.md`](./0086-desktop-updates-use-github-releases-and-loopback-handoff.md) 为准。

macOS 桌面壳通过 GitHub Releases 检查更新，在主进程流式下载压缩包并上报真实进度、网速、支持取消和 SHA-256 校验，再经临时 `127.0.0.1` HTTP 服务把校验通过的压缩包移交给 Electron `autoUpdater`（`serverType: "json"`）。桌面壳继续留在 Electron Forge 上，使用按架构拆分的静态**更新清单 (Update Manifest)** 文件（`update-darwin-arm64.json` 和 `update-darwin-x64.json`）。

## Considered Options

- **使用 `update-electron-app` 与 `update.electronjs.org`。** 该公共服务会忽略 GitHub Prerelease，导致 `0.0.1-beta.1` 永远收不到 `0.0.1-beta.2` 或后续 beta 版本；同时它也无法提供下载速度、取消下载和本机**更新通道 (Update Channel)** 过滤。
- **从 Electron Forge 迁移到 `electron-builder`。** 仓库已经使用 Electron Forge 8 及其 Vite 插件构建和验证桌面壳。Electron Forge 已提供 `MakerZIP`、`MakerDMG`、`osxSign` 和 `osxNotarize`，整体迁移打包工具链会带来不必要的改动。
- **GitHub Releases API 加本机回环移交（选定）。** 主进程读取 GitHub Releases API（可通过 `AIFY_UPDATE_API_URL` 覆盖用于本地演练），应用严格且只升不降的 SemVer 与**更新通道 (Update Channel)** 规则，将 `.zip` 压缩包流式写入磁盘并回报进度与网速，校验 SHA-256，再通过带随机令牌的 `127.0.0.1` 端口把本地清单与压缩包提供给 Squirrel.Mac。

## Consequences

- **更新模式 (Update Mode)**（`automatic` 或 `manual`）与**更新通道 (Update Channel)**（`stable` 或 `beta`）保存在桌面端 `userData`（`update-preferences.json`），不写入服务端 SQLite。
- Draft Release 对终端用户不可见，把有问题的发布改回 Draft 即可立即止损。恢复依赖向前修复版本（`v0.0.1-beta.N+1`），不做自动降级。
- `apps/desktop/forge.config.ts` 将 `NSAppTransportSecurity.NSAllowsLocalNetworking` 设为 `true`，使 Squirrel.Mac 可以读取临时回环更新源。
- 每个 macOS 架构生成独立的**更新清单 (Update Manifest)**，避免 `arm64` 与 `x64` 在同一个 GitHub Release 上互相覆盖。
