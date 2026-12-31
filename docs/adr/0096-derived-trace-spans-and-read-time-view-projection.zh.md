# 派生追踪跨度表与读时视图投影

> 中文副本。以 [`0096-derived-trace-spans-and-read-time-view-projection.md`](./0096-derived-trace-spans-and-read-time-view-projection.md) 为准。

**会话事件日志**（`events.jsonl` / `events.jsonl.zst`，ADR-0048、ADR-0063）与按摘要去重的
`requests/<sha256>` 让会话在磁盘上保持紧凑可靠。但三项新能力打破了原有读模型的假设：交互式
**追踪视图**、助理对耗时与 Token 消耗的只读自分析，以及可扩展的会话展示模式（`concise`、
`standard`、`detailed` 与自定义筛选）。此前，失败重试的模型调用被直接丢弃，人工审批等待时间
混在回合总耗时里，幕后调用与后台**任务**缺少统一记录，而 `turn.summary` 为单一聊天布局写死了
三组固定步骤指针。

我们继续保持**会话事件日志**为唯一真相源，追加符合 W3C Trace Context、OpenTelemetry GenAI
（`gen_ai.*`）语义与 ATIF v2.0 扁平血缘（`root_session_id`）的已结算 `trace.span` 事件
（`v: 1`），并在 SQLite 中维护三张纯派生索引表（`trace_span`、`step_index`、`step_tag`），
全程不引入任何 `@opentelemetry/*` 运行时 SDK：

- **开放可扩展的 `trace_span` + 内存 `LiveSpanRegistry`**：固定列只存不变的物理量（树 ID、
  `root_session_id`、起止时间、耗时、TTFT、TPOT、人工等待、Token 与缓存计数、字节体积及
  `event_seq`）。业务分类改用开放点分 `kind`、通用实体指针 `(entity_kind, entity_id)` 与开放
  `attrs` JSON 属性袋，未来新增活动、插件或工具无需数据库迁移。运行中的 Span 暂存于轻量内存
  注册表并在读时合并，既避免双倍磁盘写入，又能实时看见卡住的活任务。
- **写时存事实，读时做视图投影**：`step_index` 用整数位掩码（`facet_mask`、`action_mask`）
  在覆盖 B-tree 索引中编码客观步骤事实，`step_tag` 为命名空间标签（`tool:*`、`entity:*`、
  `plugin:*`）提供精确 B-tree 倒排索引。**视图投影**预设与自定义规则编译为纯索引 SQL 并受
  `stepLimitPerTurn` 上限保护，取代 `turn.summary` 里写死的步骤指针，无 `LIKE` 扫描，改规则
  零数据迁移。

## 考虑过的方案

- **把正文直接存入 SQLite 或引入 DuckDB**：把大体积工具输出塞进 SQLite 会让 `local.db` 膨胀并
  破坏 ADR-0063 冷压缩；引入 DuckDB 会给桌面端增加 30–50 MB 原生二进制、弱化实时单行写入并带来
  双库同步成本。
- **直接采用 `@opentelemetry/sdk-node` 与 AI SDK `experimental_telemetry` 作为采集引擎**：OTel SDK
  是导出管道而非本地查询存储，且 AI SDK 遥测观测不到 Aify Zero 内核自管的工具执行、钩子、审批裁判、
  人工等待、重试与子代理树。对齐 W3C ID 与 OTel GenAI 语义即可零包袱保留未来 OTLP 导出能力。
- **写时固化展示层级（`prominent` / `routine`）或继续沿用 `turn.summary` 指针**：把 UI 观点写死
  在落盘数据里会导致每次调整展示规则或新增显眼工具都要回填旧数据。

## 后果

- 追踪总览、筛选查询与会话视图投影均直读 SQLite WAL 索引，对活会话 `JsonlEventLog` 零锁竞争；
  仅单条 Span 详情钻取按需读取 `events.jsonl` 与 `requests/<sha256>`。
- 失败或重试的模型调用只写 `trace.span`（`kind: "llm.retry"`），不进入 `step.settle`、
  `projectHistory` 或 `completedAssistantSteps`。
- 三张派生表（`trace_span`、`step_index`、`step_tag`）均可在恢复时从 `events.jsonl` 确定性重建，
  并完整遵守**分叉**零拷贝血缘，不过滤已软删除的祖先会话。
