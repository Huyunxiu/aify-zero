# 事件装配（agent-client）

> 中文副本。以 [`README.md`](./README.md) 为准。

把 agent 流事件装配成 `turn → step → part` 树。服务端用它决定落库的 step，浏览器用它决定渲染的 transcript；两边跑的是同一份代码。

## 结构

| 名称                 | 职责                                                                 |
| -------------------- | -------------------------------------------------------------------- |
| `AgentTurnAssembler` | 持有固定的 handler 表、turn 与 step 的索引、打开的 part 和变更记账。 |
| 核心 handler 组      | 处理协议事件。分组只为让源码好读，装配器始终使用同一组固定 handler。 |

分发表是固定的：`push` 按事件类型取 handler。`custom` 事件落成不透明的 `custom` part。

## 不变量

1. **`push` 串行 `await`。** 事件顺序就是到达顺序；`tool.input-delta` 会在 handler 里等待部分 JSON 解析，并行派发会让解析互相覆盖。
2. **流式 part 只能通过 `openPart` 建立。** 它同时把 part 追加进 step 并登记收尾动作；`settle` 只需要这个动作：text 置 `done`，compaction 撤回 part 和空 step。
3. **handler 表固定。** 没有注册接口。客户端和服务端始终使用同一组 handler，重放得到同样的 transcript。扩展发送协议事件，并用 `api.stream` 声明 `AgentExtensionPart` 内容。
4. **打开 part 的表不持有 tool part。** tool part 有自己的状态机，`settle` 不动它。
5. **handler 表在编译期完整。** 协议事件类型缺少 handler 时，`MissingHandlers` 让构建失败。

## 新增一个协议事件

协议事件属于装配包本身，三处改动，其中一处由编译器盯着你：

1. `src/types.ts`：定义事件类型，并加进 `AgentStreamEvent` 联合。
2. `src/agent-turn-assembler.ts`：在对应的 handler 组里补 handler。漏了会让 `MissingHandlers` 编译失败，报错直接点名事件类型。
3. 如果事件产出新的 part：把它加进 `AgentPart` 联合，并在服务端的投影（`packages/agent/src/compaction/project.ts`）和 UI 渲染器里各补一处。

## 扩展事件

扩展不添加装配器 handler。它用 `api.stream` 发送协议事件并声明 `AgentExtensionPart` 内容；核心表里的 extension part handler 负责装配这些内容。

## 校验

| 时机   | 机制                                         | 拦什么                                   |
| ------ | -------------------------------------------- | ---------------------------------------- |
| 编译期 | `MissingHandlers<Missing>`（`coreHandlers`） | 协议事件类型缺少 handler                 |
| 运行期 | `warnUnhandled`                              | 服务端与客户端版本偏移，来了不认识的事件 |
