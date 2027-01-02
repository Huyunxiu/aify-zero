# 保持 Bot 与项目彻底正交，并将执行拆分为电脑与隔离等级两轴

> 中文副本。以 [`0098-orthogonal-bots-projects-and-two-axis-execution.md`](./0098-orthogonal-bots-projects-and-two-axis-execution.md) 为准。

此前 **Bot** 保存了 `defaultProjectId`、`workspaceDirOverride` 以及拍平在单层的操作系统专属沙箱
适配器枚举（`host`、`isolated`、`apple-container`）。在多**电脑**体系下，把 **Bot** 与某个本机
目录或特定系统驱动绑在一起会制造相互矛盾的状态（例如 Bot 绑着 Windows 项目、却配了 Mac 电脑或
`apple-container`），也破坏了跨系统复用。

我们在 Beta 阶段将领域模型重构为严格正交的结构：

- **Bot 与项目彻底解耦**：移除 `Bot.defaultProjectId` 与 `Bot.workspaceDirOverride`。每个**项目**
  强绑定一台**电脑**并由该**电脑**按自身操作系统规则校验路径（支持 Mac 大脑管理 Windows `C:\...`
  项目）。**Bot** 只保留角色与能力定义，外加一个仅在无项目时生效的可选默认**电脑**。
- **唯一确定性的目标电脑解析公式**：任意**会话**或**自动化任务**按固定顺序确定执行**电脑**：
  挂载了项目 → 必用项目的**电脑**；否则优先用户显式选择的**电脑** → **Bot** 的默认**电脑** →
  **本机电脑**。**会话**创建时即锁定 `computerId`。
- **执行配置拆为两轴（`电脑 × 隔离等级`）**：**Bot** 改存跨操作系统的抽象**隔离等级**
  （`inherit`、`direct`、`os`、`container`）。各台**电脑**握手时上报支持的能力集合并映射到具体本地
  适配器。跨系统**委派 Bot** 夹紧按单调层级（`direct < os < container`）比较，目标机缺少对应等级
  时向上对齐到更严格的可用等级，否则明确拒绝。
- **按电脑收口安全与状态**：把沙箱**物理 id** 落库以支持重启重连和孤儿清理；环境变量按
  `Computer.env` 为底、`Bot.env` 覆盖叠加；**Bot** 级的 `command` 与 `path` **放行规则**强制绑定
  `computerId`。

## 考虑过的方案

- **以互斥三选一保留 `Bot.defaultProjectId`**：仍会让可复用的 **Bot**（及 **Bot 模板**）耦合到
  单机项目，并在**委派 Bot** 启动时引入父项目与目标 Bot 默认项目的覆盖歧义。
- **继续在 Bot 上存平台具体适配器名（`seatbelt` / `bwrap` / `apple-container` / `docker`）**：
  同一个 Bot 切到不同操作系统的电脑就会立刻失效。

## 后果

- 修订 ADR-0032，移除 `Bot.defaultProjectId` 与 `Bot.workspaceDirOverride`；快捷建会话体验由界面
  承接（在项目下新建会话自动锁定该项目及其所属电脑）。
- 后续接入 **Docker** 只需落入各平台的 `container` **隔离等级**，无需改动 **Bot** 数据结构。
- **委派 Bot** 在不继承父会话项目时可直接运行在自身配置的**电脑**上，实现跨 Mac / Windows / Linux
  并行协作。
