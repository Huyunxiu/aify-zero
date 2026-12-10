# edit 策略对工作区外操作触发审批，放行规则按会话、项目或 Bot 生效

> 中文副本。以 [`0065-edit-policy-asks-outside-workspace-and-allow-rules-scope-to-session-project-or-bot.md`](./0065-edit-policy-asks-outside-workspace-and-allow-rules-scope-to-session-project-or-bot.md) 为准。
>
> 经 ADR 0067 修订：命令放行规则现在匹配一条精确命令及其绝对工作目录；下文的词元前缀段落已被取代。

为兑现 ADR 0024 中“改变 `edit` 体感需单开 ADR”的约定，现将 `edit` 收紧为：仅自动放行工作区内部（经 `realpath` 解析后的 `projectDirs` 含 `Bot Workspace` 内，排除 `.git/` 目录与 `.git` 指针文件，外部兄弟 worktree 视作工作区外）的 `write-file`/`edit-file`，以及 `read`、记忆工具、会话协调工具和 `readOnlyHint` MCP 工具。`bash`/`powershell`、`delete-file`、工作区外或 `.git` 写入、`web-fetch`、Bot/自动化写操作及非只读 MCP 工具在 `edit` 下均暂停等待审批。

由此形成严格单调的严格度排序：`readonly (0) < edit (1) < auto (2) < unrestricted (3)`，默认仍保持 `edit`。Bot 管理工具（`create-bot`/`update-bot`）与自动化工具（`automation-create`/`automation-update`）均通过 `strictestApprovalPolicy` 强制执行此权限上限。

主会话/侧边会话卡片、`SubagentApprovalBar` 与 `SubagentView` 中的交互审批统一提供四项操作：仅本次允许；允许并在本会话添加**放行规则**；允许并添加持久**放行规则**（挂在已绑定项目上，未绑定项目时挂在所属 Bot 上，选项文案明确写出当前作用域）；以及可附带指导说明 `reason` 的拒绝（直接发送给助理继续处理）。优先级固定为：`readonly` 硬拒绝 > 放行规则 > `edit` 提问 / `auto` 审批裁判；`interact`（问卷）永不提供放行规则。会话放行规则随会话落盘持久化，子代理共享父会话规则并将新增规则记在父会话上，分叉与侧边会话在创建时拷贝一份后各自独立。

规则按工具粒度匹配：MCP 按 `server · tool`、工作区外写入按工具加目录前缀、`web-fetch` 按域名、其余内置工具按工具名；`bash`/`powershell` 通过独立隔离、零外部依赖的 fail-closed TypeScript 解析器按词元前缀匹配。解析器仅接受严格安全的子集（普通词、无展开的单双引号、安全 `KEY=val` 前缀、安全 `2>&1`/`>/dev/null` 重定向，以及要求每段子命令各自命中的 `&&`、`||`、`;`、`|`、`\n` 复合分隔符），一旦遇到动态变量展开、命令/进程替换、文件重定向、控制流、危险环境变量、包装器二进制（`bash`/`sh`/`eval`/`sudo`/`env`/`xargs`/`busybox`）或高危参数（`git -c`、`find -exec` 等）一律拒匹配。单 token 规则只对安全命令集提供；带版本的解释器与其他包装器不提供规则（ADR 0066）。

## 备选方案

- **直接删除 `edit` 而非收紧它**：未采用。操作者仍需要一个不消耗裁判模型 token 的稳妥中间档位（工作区写代码直通 + 跑命令弹审批）。
- **自动放行主项目之外的兄弟 git worktree**：未采用。当会话只挂载某个特性分支 worktree 时，自动放行同仓库其他 worktree 会破坏分支隔离；真需跨外部 worktree 修改时，点一次“本会话总是允许该目录”即可。
- **只做全局持久放行规则**：未采用。诸如部署脚本等命令强依赖项目上下文，不能跨项目泄漏。
- **在第一版引入 `shell-quote`、`bash-parser` 或 `tree-sitter-bash` WASM**：未采用。`shell-quote` 偏向宽松拆词而非安全拦截，`bash-parser` 已停止维护，WASM 会增加桌面端打包复杂度；将 `parseShellCommand` 隔离为纯函数后，未来如有需要可无痛替换。

## 影响

- 既有的 `edit` 会话无需数据库值迁移即可获得命令执行与越界写入审批保护。
- 操作者可在 `ProjectDialog`（项目规则）、`BotRuntimeSection`（Bot 规则）以及会话底部 `ApprovalPolicySelect` 旁（会话规则）查看并删除已保存的放行规则。
