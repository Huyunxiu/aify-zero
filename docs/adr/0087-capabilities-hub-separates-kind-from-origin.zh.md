# 能力页面将能力类型与来源分离

> 中文副本。以 `0087-capabilities-hub-separates-kind-from-origin.md` 为准。

**能力页面**（`/capabilities`）采用主内容区（`HIDES_SESSION`）与声明式分区注册表，按**能力类型**
（`Skills`、`MCP 服务器`，以及未来的 Agent 插件与应用插件）组织共享能力，同时为每一项标记其
**来源**（`host` 目录、`builtin`，或未来的 `plugin`）。全局 **Skill** 禁用状态以
`disabledGlobalSkills` 存储在用户设置中，仅过滤宿主全局扫描层，保留各 Bot 的选择记录、Bot 私有
Skill、项目 Skill 与**内置技能**。

## 考虑过的方案

- **把全局 MCP 服务器留在设置里，再在设置中新增全局 Skills 小节。** 这会把共享能力藏在遮罩弹窗
  （`COVERS_SESSION`）里，未来引入 Agent 插件与应用插件时会继续割裂导航。
- **安装插件时把插件自带的 Skill 与 MCP 服务器拷贝进用户配置。** 拷贝会产生陈旧副本、破坏干净
  卸载，并掩盖同名冲突的归属插件。
- **按类型组织并显式标注来源（已选）。** 未来的 Agent 插件继续拥有其自带 Skill 与 MCP 服务器的
  生命周期，而 `Skills` 与 `MCP 服务器` 分区以只读方式将它们与宿主及内置项同屏展示，清晰呈现
  覆盖与冲突诊断。
- **全局关闭 Skill 时直接改写各 Bot 的 `selected` 列表。** 这会丢失操作者原有的分配记录；独立的
  全局总闸可以在重新开启时自动恢复所有 Bot 的配置。

## 后果

- 旧地址 `/settings/mcp` 自动重定向到 `/capabilities/mcp`，设置侧栏不再重复展示 MCP。
- `Capabilities` 通过窄投影接口（`listCapabilityAssignments`）读取 Bot 分配状态，并通过
  `updateGlobalMcp` 更新全局 MCP 继承关系，避免在全局分配操作中读取或回传私有 `mcp.servers`
  与 `env` 凭据。
- `disabledGlobalSkills` 仅在 `SkillManager.scan` 中过滤 `category === "global"`，关闭与**内置技能**
  同名的全局覆盖后会自动恢复内置副本（ADR-0071）。
- `McpHost` 仍是保存前唯一性校验与对账的唯一权威（ADR-0047）。
