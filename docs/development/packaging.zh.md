# 打包

> 中文副本。以 [`packaging.md`](./packaging.md) 为准。

两个应用都会携带自己的 ripgrep 可执行文件：agent 的 `glob`/`grep` 工具要直接执行它，而可执行文件既不能内联进 JS bundle，也不能从 `asar` 归档里运行。`scripts/stage-ripgrep.ts` 会把 `@vscode/ripgrep` 为当前平台提供的二进制复制过去，并补回可执行权限。

- **桌面端**：`vp run package:desktop` 在打包前把二进制放到 `apps/desktop/resources/bin/rg`，并通过 `scripts/stage-builtin-plugins.ts` 把内置插件（含从 `plugins/artifacts` 构建的离线运行时资源与 `@aify/deepseek-tools`）暂存到 `apps/desktop/resources/builtin-plugins/`；`packagerConfig.extraResource` 会一并带进 `Resources/resources/`，主进程在 fork 内置 server 之前设置 `AIFY_RIPGREP_PATH` 和 `AIFY_BUILTIN_PLUGINS_DIR`（并把 `bin` 加到 `PATH` 前面）。
- **Server**：`vp run package:server` 先用 Vite 构建 `apps/server/dist`，再执行 `scripts/stage-server-dist.ts` 补上 `node_modules/@libsql/`、`@lydell/node-pty` 的平台包、`@img`（`sharp`）、`bin/rg`、SQL `migrations`、`builtin-plugins`（含 `artifacts` 与 `deepseek-tools`）和标记 ESM 的 `package.json`。可用 `node apps/server/dist/index.js` 启动独立产物。

agent 的解析顺序是 `AIFY_RIPGREP_PATH` -> 随包的 `bin/rg` -> `PATH` 上的 `rg`，因此本地开发不需要提前打包二进制。

## 桌面端打包与校验

桌面端打包继续使用 Electron Forge 8（`apps/desktop/forge.config.ts`），在原生宿主机上构建 macOS `arm64` 与 `x64`。

- 4 个原生依赖（`@libsql`、`@lydell/node-pty`、`@img/sharp`、`@vscode/ripgrep`）只安装宿主机架构的 `optionalDependencies`。`prePackage` 与 `packageAfterCopy` 会在目标架构与 `process.arch` 不一致时直接失败。
- `apps/desktop/vite.main.config.mts` 将 `partysocket` 和 `ws` 打进主进程 bundle，避免打包产物启动时报缺失 `ws`。
- `packagerConfig.asar.unpack` 同时解包 `@lydell`（补回 macOS `spawn-helper` 的 `0o755` 可执行权限）和 `@img`（含 `libvips` `.dylib` 动态库，`AutoUnpackNativesPlugin` 不会自动解包它）。
- `packagerConfig.extendInfo` 开启 `NSAppTransportSecurity.NSAllowsLocalNetworking`，使 Squirrel.Mac 能读取临时的 `127.0.0.1` 回环更新源。

执行 `vp run package:desktop` 后运行 `vp run verify:desktop`，可校验 bundle 入口、原生模块、动态库、可执行权限、`rg`、SQL 迁移文件、`Info.plist`、Mach-O 架构、内置插件清单与 Skills，以及 bundle 中不含独立 stdio CLI 符号。

## macOS CD 发布流程

发布工作流位于 `.github/workflows/release-desktop.yml`。

1. 按 SemVer 递增 `apps/desktop/package.json` 版本号（`0.0.1-beta.1` -> `0.0.1-beta.2` -> `0.0.1`）：
   ```sh
   vp run release:version
   ```
   该脚本使用 `bumpp`，提交信息模板为 `chore(desktop): v%s`，默认带 `--no-push`，方便维护者核对后再推送。
2. 确认无误后推送提交与 `v*` 标签以触发 Draft Release 构建。
3. GitHub Actions 在原生 `macos-15`（`arm64`）与 `macos-15-intel`（`x64`）runner 上并行产出 `.dmg`（`ULFO`）与 `.zip`，运行 `scripts/verify-desktop-package.ts`，在已签名时执行 codesign/stapler/Gatekeeper 校验，并调用 `scripts/generate-mac-update-manifest.ts` 生成按架构拆分的**更新清单 (Update Manifest)**。
4. `publish-release` 任务统一创建带自动生成 Release Notes 的 **Draft** GitHub Release；标签包含 `-` 时会自动标为 prerelease。

### GitHub Secrets 清单

在仓库 **Settings -> Secrets and variables -> Actions** 中配置以下变量。切勿提交凭据或在聊天中粘贴秘密值。

| 用途                 | Secret 名称                    | 说明                                               |
| -------------------- | ------------------------------ | -------------------------------------------------- |
| 代码签名             | `APPLE_CERTIFICATE_P12_BASE64` | Base64 编码的 Developer ID Application `.p12` 证书 |
| 代码签名             | `APPLE_CERTIFICATE_PASSWORD`   | `.p12` 证书密码                                    |
| 公证（方式 A，推荐） | `APPLE_API_KEY_P8_BASE64`      | Base64 编码的 App Store Connect `.p8` 私钥         |
| 公证（方式 A）       | `APPLE_API_KEY_ID`             | App Store Connect API Key ID                       |
| 公证（方式 A）       | `APPLE_API_ISSUER`             | Issuer UUID（Team key 必填）                       |
| 公证（方式 B，备选） | `APPLE_ID`                     | Apple ID 邮箱                                      |
| 公证（方式 B）       | `APPLE_PASSWORD`               | App 专用密码                                       |
| 公证（方式 B）       | `APPLE_TEAM_ID`                | 10 位 Developer Team ID                            |

本地开发和 PR CI 没有这些 Secrets 时，仍可正常执行无签名打包与结构校验。

## 安全演练与测试

- **Workflow 干跑演练**：手动触发 `.github/workflows/release-desktop.yml` 并保持 `dry_run: true`。双架构会完整执行构建、签名、公证、验包并上传 Actions Artifacts，但不会创建 GitHub Release。
- **本地更新源覆盖**：将环境变量 `AIFY_UPDATE_API_URL` 指向本地模拟的 GitHub Releases JSON 接口，可在不发真版的情况下演练进度百分比、网速、取消下载、通道过滤和撤回止损。
- **PR 防回归检查**：`.github/workflows/ci.yml` 在每次推送与 PR 上执行免签名 `vp run package:desktop` 与 `vp run verify:desktop`。

## 本地更新 UI 工作台

用 Storybook 查看桌面端更新的各个状态，不需要启动 Electron 窗口：

```sh
vp run storybook
```

打开 `Blocks/Settings/UpdateSettings` 或 `Blocks/SidebarUpdateItem`。工具栏可切换主题、亮/暗模式与语言。`UpdateSettings/InteractiveFlow` 可通过卡片上的按钮，依次演练检查、发现新版本、下载、取消或重试、校验和已就绪状态。

## 本地更新源

`vp run mock:desktop-update` 在 `127.0.0.1:4321` 启动一个模拟 GitHub Releases JSON 接口。启动后会打印当前模拟场景，以及让桌面端接入该更新源的命令：

```sh
vp run mock:desktop-update
AIFY_UPDATE_API_URL=http://127.0.0.1:4321/releases vp run dev:desktop
```

模拟服务提供 arm64 与 x64 两种架构的更新清单，并以默认 1500 KB/s 的速度流式发送安装包。执行 `vp run mock:desktop-update --help` 可查看全部参数。常见演练场景：

```sh
# 减缓检查响应，并以 1024 KB/s 下载。
vp run mock:desktop-update --version 0.0.2-beta.2 --check-delay-ms 1000 --throttle-kbps 1024

# 同时提供一个体验版和一个正式版。
vp run mock:desktop-update --version 0.0.2-beta.1 --stable-version 0.0.1

# 用草稿模拟撤回，或返回错误的 SHA-256 以演练重试。
vp run mock:desktop-update --draft true
vp run mock:desktop-update --corrupt-sha256 true
```

模拟服务不会发起任何外部请求。按 Ctrl+C 即可停止。

## 回滚 SOP

1. **发布前检查**：正式发布前先检查 Draft GitHub Release 里的产物，确认 `.dmg` 能正常打开。
2. **立即止损**：线上版本出现问题时，立刻把 GitHub Release 改回 **Draft**。客户端下次检查时将不再看到该版本。
3. **向前修复**：在 `main` 修复缺陷并发布更高版本号（例如 `v0.0.1-beta.N+1`）。更新器严格只升不降，确保单向数据库迁移安全。
4. **极端启动崩溃兜底**：引导受影响的操作者从 GitHub Releases 手动下载并拖装上一个可用的 `.dmg`。
