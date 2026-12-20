# 会话持有面板控制器

> 中文副本。以 `0075-the-session-owns-the-panel-controller.md` 为准。

会话面板在对话正文旁边画出标签页。它的标签状态原来放在 `SessionPanel` 里。会话把每条
命令当成一个带计数器的请求 prop 传下去，面板里的 effect 再把 prop 抄进 reducer。对话还
用 effect 把后台活动和被点名子代理的身份向上报告。这样一次操作要跨两个组件，其中一条
报告以前还引发过渲染死循环（提交 `025784fb`）。

## 决策

- **`Session` 持有一个面板控制器。** `usePanelController` 保存标签状态和展开状态，提供
  打开文件、后台活动视图、产物、侧边会话和子代理的命令。会话、对话和面板直接调用这些
  命令。
- **地址同步仍留在 `useSelectionAddress`。** 会话挂载时，控制器会打开地址点名的标签。
  之后地址点到某条记录时（包括后退和前进），控制器也会打开对应标签。关闭标签时，只有
  地址正点着这个标签，才会清掉地址。
- **一份会话客户端服务整个页面。** `Session` 持有 `useConversationClient` 创建的客户端。
  `Conversation` 用 `useConversationSession` 绑定自己画出的记录切片。`Session` 用同一个
  客户端的 `useSessionActivityValue` 构造后台活动值。`SessionPanel` 从该客户端的 turns
  解析子代理标签的标题和委派 Bot。
- **标签是按视图区分的联合类型。** `PanelTab` 以 `view` 为判别字段，每个分支只带自己的
  状态。产物视图标签带着聊天链接发来的请求。列表报告产物已不存在，并通过命令清掉请求。
  `ArtifactsView` 不再有 nonce，也没有同步请求的 effect。
- **只有当前激活的产物视图标签保留请求。** 标签不再激活或面板收起时，reducer 会清掉还
  没被点开的请求。聊天链接会选中产物视图并高亮那一行；点击那一行会用固定版本打开产物
  详情标签。

## 备选方案

- **继续在 SessionPanel 里用请求 prop 和 effect。** 每条命令仍要一个 prop、一个在重复点击
  时有用的计数器，以及一个 effect。会话和面板仍会各存一份面板状态。
- **把可调整大小的布局搬进 Conversation。** 正文要和没有面板的侧边会话共用。这样会把布局
  的主人藏进共用正文，还要给它加一条布局分支。
- **把面板 reducer 放进模块级 store。** store 会比挂载的会话活得更久，还要自己定重置规则。
  ADR 0027 让每个地址对应一个保持挂载的会话，控制器跟着会话走就够了。
- **把会话客户端继续留在 Conversation 里。** 面板要么再开一条流，要么靠正文上报。再开流会
  重复连接；上报就是本决策要去掉的 effect。

## 影响

- SessionPanel 的 5 个请求 prop 和把它们抄进状态的 7 个 effect 都不在了。ADR 0027、
  ADR 0035、ADR 0055 和 ADR 0059 仍然有效。
- Conversation 不再向上报告活动或子代理状态。它的快照不绑定活动切片，所以活动变化不会让
  它重渲染。`SessionComposer` 从 context 读取活动值。
- 控制器在渲染阶段用状态更新接住地址变化。reducer 让重复打开保持幂等，所以 StrictMode
  不会开出第二个标签。`session-panel-controller.test.tsx` 覆盖了这条路径。
- 在侧边会话里打开的子代理标签仍从宿主记录读取身份。宿主记录没点名这个子代理时，标签回退
  为「子代理」，并显示宿主的 Bot。修好它需要侧边会话记录提供身份来源。
- 测试放在新的接缝上。`session-panel-tabs.test.ts` 覆盖 reducer 和产物请求的生命周期；
  面板 E2E 用例证明真实流程。
