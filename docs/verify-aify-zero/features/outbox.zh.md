# 发件箱

> 中文副本。以 `outbox.md` 为准。

一次非子代理运行把控制权交回操作者时，发件箱投递一条记录：有可见文本的 `done`、`wait_review`、
`interrupted` 或 `error`。桌面壳是唯一的订阅者。可见页面控制已读标记。

## 子功能

- `done` 投递最后一段可见的助手文本。无发言的 `done`、被取消的运行与子代理都不写发件项。
- `wait_review` 投递审批或问卷请求。批准或回答同一个回合后，下一次结算可以再投递一条记录。
- `interrupted` 投递运行护栏通知，原因是 `loop`、`budget` 或 `step_fuse`。
- `error` 投递失败消息。启动前失败会投递一条没有回合 id 的发件项。
- 桌面壳按当前语言格式化每种类型，并且只在操作系统确认通知后发送 `outbox.ack`。点击通知会
  打开该会话。
- 页面只在可见且会话未被遮挡时把会话标记为已读。已读标记会让四种状态的待投发件项过期，
  并且只把 `done` 改成 `idle`。

## 怎么走到它（用户视角）

在桌面壳中先允许操作系统通知里的 **Electron**；见 `docs/development/desktop-and-api.md`。
运行一个回合，并在落定前隐藏窗口（macOS 上为 `Cmd+W`）。查看本地化标题和正文。点击通知
打开会话。在英文与中文之间切换，检查两套词典。

在浏览器里，页面会收到 `run.end`，但不订阅发件箱。隐藏页面会让会话保持 `done`，待投项
仍然保留。页面重新可见后，已读标记会让待投项过期；对于 `done`，它会把会话改成 `idle`。

## 用指南辅助脚本驱动

发件箱没有 `drive.ts` 特性入口。以下用例自己启动真实 API、假供应商，以及浏览器或 WebSocket
订阅者。在仓库根目录运行：

```bash
vp run e2e e2e/outbox.e2e.ts
vp run e2e e2e/outbox-hidden.e2e.ts
vp run e2e e2e/run-guard.e2e.ts
```

`e2e/outbox.e2e.ts` 扮演桌面订阅者。它覆盖 `done` 投递与回执、`wait_review` → 批准 →
同一回合的第二次 `done` 投递，以及后台 `error` 投递。`e2e/outbox-hidden.e2e.ts` 让页面在
结算期间保持隐藏，先检查投递，再在页面可见后检查已读标记。`e2e/run-guard.e2e.ts` 检查
相邻的运行护栏界面。

## 注意事项

- `e2e/outbox.e2e.ts` 不启动 Electron。它使用与桌面主进程相同的协议。真实操作系统的通知
  权限、显示与点击路径仍需要一次桌面手工验收。
- 已提交的发件箱 E2E 用例覆盖 `done`、`wait_review` 与 `error`，不驱动 `interrupted` 运行；
  该表面使用 `e2e/run-guard.e2e.ts` 与运行护栏用例。
- `e2e/outbox-hidden.e2e.ts` 使用 `slow-answer` 剧本。页面必须在回合落定前保持隐藏。
  `document.visibilityState` 是浏览器替身，不是 Electron `hide()` 的证明。
- `wait_review` 用例使用 `outbox-deliveries` 剧本。该剧本在批准后于相同 `turn_id` 上再次
  发送 `done` 投递。不要改用会在批准前就结束回合的剧本。
- `listOutboxCandidates` 要求会话状态与发件项类型一致。已读标记会让四种状态的待投项过期，
  但只把 `done` 改成 `idle`。加载、发送与重连错误不算可见的运行结算。
- 投递在竞态余量两秒后开始。使用 E2E 超时，不要换成短 sleep。
