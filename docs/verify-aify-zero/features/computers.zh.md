# 电脑

> 中文副本。以 [`computers.md`](./computers.md) 为准。

电脑是会话或自动化任务运行所在的执行环境。本文件覆盖 T1 底座：内置本机电脑、Bot/项目/
会话/自动化 的目标解析、隔离等级，以及按电脑隔离的 Bot Allow Rules。远端电脑配对和电脑
设置界面将在 M2 提供。

## 子功能

- 内置本机电脑（`id = "local"`）在启动时自动创建，报告宿主系统、架构、shell 与支持的隔离
  等级，并且不能删除。
- Bot 设置没有 `defaultProjectId` 或 `workspaceDirOverride`。`Tools & Runtime` 包含
  `Default Computer` 与 `Isolation Tier`（`Inherit Computer default`、`Direct`、
  `OS Isolation`、`Container`）；选择 `Container` 会显示 `Container image`。
- 每个项目绑定到一台电脑，且 `(computerId, primaryDir)` 唯一。存在多台电脑时，项目弹窗显示
  `Computer`。
- 会话在创建时锁定 `computerId`：已关联项目的电脑 → 无项目草稿的显式选择 → Bot 默认电脑 →
  本机电脑。存在多台电脑时，无项目草稿的输入框显示电脑选择器。
- 自动化任务使用同一套解析公式。只有当项目为 `No project` 且存在多台电脑时，概览页才会在
  项目选择器旁显示电脑选择器。
- Bot 作用域的命令和路径 Allow Rules 携带 `computerId`；在一台电脑上授予的规则不会匹配另一台
  电脑。
- 离线电脑与不支持的隔离等级会以 `COMPUTER_UNAVAILABLE` 或 `ISOLATION_TIER_UNSUPPORTED`
  失败关闭，绝不回退到本机电脑或 `direct`。
- 容器沙箱 Physical Id 持久化在 `session_sandbox_handle`，并在删除会话时释放。

## 如何进入（用户视角）

打开登录链接。新建或配置 Bot，进入 `Tools & Runtime`：能看到 `Default Computer` 与
`Isolation Tier`；选择 `Container` 会出现 `Container image`；刷新后两个值都保留。`General`
没有 `Default project` 字段。

新建项目：存在多台电脑时，`Computer` 位于 `Directory` 上方。在项目里新建会话：输入框显示
项目及其锁定的电脑。不带项目打开 `New Session`：输入框允许选择电脑。

打开 `Automations` → `New automation`：项目为 `No project` 时，项目选择器旁有电脑选择器；
选择项目后电脑选择器隐藏。

## 用现场驱动

任何模型现场都可以；`edit-then-answer` 还能验证项目会话能运行并修改文件：

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
# 第二个终端，在出现 [verify] ready 之后：
vp exec tsx docs/verify-aify-zero/scripts/doctor.ts
```

T1 没有远端电脑的配对界面或 API。需要两台电脑的验收，在启动现场后向场景 SQLite 数据库
`.e2e/runs/<stamp>/db/app.db` 的 `computer` 表插入一行远端电脑。把这条前提写进验收报告；M2
会用配对取代它。

API 回读使用 `.e2e/verify/current.json` 中的机器令牌和 `Bearer` 鉴权：

- `POST /api/rpc/computer/list` 返回 `computers`，本机电脑排在最前。
- `POST /api/rpc/computer/get` 与 `POST /api/rpc/computer/delete` 接收 `computerId`。
- `POST /api/rpc/computer/delete` 传 `computerId: "local"` 时必须返回
  `CANNOT_DELETE_LOCAL_COMPUTER`。
- `POST /api/rpc/project/list` 显示每个项目的 `computerId`；
  `POST /api/rpc/session/getSession` 显示已锁定会话的 `computerId`；
  `POST /api/rpc/automation/get` 显示自动化任务的 `computerId`（项目持有时为 `null`）。
- `POST /api/rpc/bot/update` 写入 Bot Allow Rules 时，`computerId` 会存进规则对象和 SQLite
  `allow_rule.rule_key` 前缀（`command:<computerId>:` 或 `path:<computerId>:`）。

容器隔离等级检查前，按
[`docs/development/environment.zh.md`](../../development/environment.zh.md#container-隔离等级)
启动 Apple container 服务。

完整通过的标准：本机电脑报告宿主系统和隔离等级；删除被拒绝；设置在刷新后保留；重复的
`(computerId, primaryDir)` 返回 `PROJECT_DIR_EXISTS`；离线电脑的运行以错误结束且不修改文件；
不支持的隔离等级失败关闭且不回退到 `direct`。

自动化检查：`packages/server/tests/computer-domain.test.ts`、
`packages/server/tests/session-sandbox.test.ts`、`packages/agent/tests/approval/computer-allow-rule.test.ts`。
改动涉及的界面由 `e2e/bots-settings.e2e.ts`、`e2e/journey.e2e.ts`、`e2e/automation.e2e.ts`
覆盖；目前还没有专门的电脑 E2E 用例。

## 注意事项

- T1 没有远端电脑配对界面。插入远端电脑行只用于验证多电脑选择器，验收报告中要写明这是直接
  写库。
- `status = "offline"` 的远端电脑行在运行时以 `COMPUTER_UNAVAILABLE` 失败关闭。即使
  `status = "online"`，没有 Worker 传输且缺少所请求的隔离等级时也会失败关闭。
- 本机电脑支持的隔离等级来自宿主探针。`container` 需要 Apple container 服务正在运行。
- 宿主适配器和系统原生适配器不会写入 `session_sandbox_handle` 行；只有返回 physical id 的
  适配器才会持久化。
- 输入框的电脑选择器触发器是 `combobox`；菜单宽度跟随触发器，因此长电脑名会被截断且没有
  省略号。
