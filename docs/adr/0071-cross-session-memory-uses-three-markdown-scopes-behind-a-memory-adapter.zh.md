# 跨会话记忆采用记忆适配器隔离的三层 Markdown 作用域

> 中文副本。以 `0071-cross-session-memory-uses-three-markdown-scopes-behind-a-memory-adapter.md` 为准。

跨会话**记忆**以 Markdown 文件的形式存放在沙箱挂载集合之外的三层宿主侧**记忆作用域**（`operator`、
`bot`、`project`）中，同时原样保留现有的单会话压缩流水线。每层包含可选的 `PINNED.md`（**钉选记忆**）、
精简的 `MEMORY.md`（**记忆索引**）以及互相链接的主题**记忆笔记**，全部通过统一可替换的**记忆适配器**
（`MemoryAdapter`）边界接入会话。

## 备选方案

- **仅在 Bot 主目录存放单层 Markdown（已废除旧 ADR 0060）。** 同一个 Bot 跨越多个项目工作时会把不同仓库的
  知识混在一起，而挂载同一项目的不同 Bot 也无法共享项目记忆。
- **改用 SQLite 扁平事实表。** 结构化行适合存短偏好，却很难像专题 Markdown 与互链 Wiki 那样表达复杂架构
  决策、排障路径和因果关系。
- **用 Mastra Observational Memory 取代单会话压缩。** 会话中途持续做后台观察会引入很高的步边界复杂度，
  也会让短写代码会话白花后台模型费用；现有压缩机制已经能完整保留精确代码并在溢出时自动恢复。
- **三层 Markdown 作用域配合记忆适配器（最终选择）。** `operator` 放在 `<dataDir>/memory/`，`bot` 放在
  `<dataDir>/bots/<botId>/memory/`，`project` 放在 `<dataDir>/projects/<projectId>/memory/`。将运行态
  收在 SQLite 并通过 `MemoryAdapter` 挂载，既发挥 Markdown 专题知识上限，又不锁死未来替换记忆引擎。

## 影响

- `ScopedMemoryStore` 负责路径边界校验、原子临时文件重命名与按作用域串行写队列，并在代码层拒绝 `Dreaming`
  对 `PINNED.md` 的任何写入、修改或删除。
- 冲突生效优先级为：`AGENTS.md / Bot 指令 > PINNED.md > project > bot > operator`。
- 核心会话、运行器与存储层仅通过 `MemoryAdapter` 与记忆系统通信，保留会话事件日志作为未来更换适配器的中性
  真相源。
