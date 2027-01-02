# 验证策略

> 中文副本。以 [`verification.md`](./verification.md) 为准。

本文件是本仓库验证策略的唯一来源。`AGENTS.md` 指向这里。其他文档或技能概括这套策略，或给出
不同默认时，以本文件为准。

## 快检与完整门禁

修复循环里用快检。代码冻结后用完整门禁。

| 项目                          | `vp run verify:changed`       | `vp run ready`                                         |
| :---------------------------- | :---------------------------- | :----------------------------------------------------- |
| 何时用                        | 修复循环里，每次修完          | 代码冻结后、标 Ready 前跑一次；或用同一 HEAD 的绿灯 CI |
| 迁移                          | 有                            | 有                                                     |
| 文档、注释、路径、story、术语 | 有                            | 有                                                     |
| `vp check`                    | 有                            | 有                                                     |
| 类型检查                      | 有                            | 有                                                     |
| 测试                          | 只跑 `vp test --changed main` | 跑全量 `vp test`                                       |
| 构建                          | 只构建 Worker 包              | 先构建 Worker 包，再跑 `vp run -r build`               |
| E2E                           | 无                            | 无                                                     |
| 最终门禁                      | 不是                          | 是（本地检查）                                         |

### `vp run verify:changed`

修复循环里，每次修完都跑这条命令：

```bash
vp run verify:changed
```

它按顺序运行：

- `vp run db#db:check`
- `vp run check:docs --base main`
- `vp run check:comments --base main`
- `vp run check:docs:paths --base main`
- `vp run check:verify-guide --base main`
- `vp run check:stories --base main`
- `vp run check:glossary --base main`
- `vp check`
- `vp run -r typecheck`
- `vp run @workspace/worker#build`
- `vp test --changed main`

命令清单定义在 `scripts/run-gates.ts`。它覆盖迁移漂移、文档副本、注释语言、文档路径、
验证指南中的过时说法、story、术语表、格式与 lint、类型检查、Worker 包构建，以及
相对 `main` 改动涉及的测试。它不跑 `vp run -r build`、全量 `vp test` 或 e2e。它不是最终门禁。

### `vp run ready`

`vp run ready` 跑同一组检查，在运行全量 `vp test` 前构建 Worker 包，并加上 `vp run -r build`。它不跑
e2e。CI 使用 `--base <sha>` 运行该任务，让改动文件检查读取拉取请求的基提交。

只在代码冻结后、标 PR Ready 前跑一次 `vp run ready`；或者用同一 HEAD 上的绿灯 CI。不要在
每次修复后跑。

### UI 改动：在 Audit 前跑 e2e 用例

改动涉及界面时，先跑通对应界面的 e2e 用例，再进入 Audit 门禁。`docs/testing/e2e.md` 的
「按界面找用例」表给出每个界面的起点用例。单条命令是
`vp run e2e e2e/<file>.e2e.ts`。

改动新增或修改 e2e 用例时，同时把用例登记到 `docs/testing/e2e.md` 的「按界面找用例」表和
`docs/verify-aify-zero/features/README.md` 的特性地图。缺少任意一处时，
`check:verify-guide` 会失败。

某个界面视图调用的服务器路由、工具或 Sandbox 动作，也是该界面表面的一部分。改动涉及这条
路径时，在 Audit 前跑通该视图的 e2e 用例。

`check:verify-guide` 还要求 `packages/ui/src/blocks/session-panel/views.tsx` 中每个可选的会话
面板视图都指向一个在两个验收入口都已登记的浏览器 e2e 用例，或在
`scripts/e2e-guide-coverage.ts` 中写明显式原因。新可选视图既没有用例也没有原因时，检查会失败。

验收标准点名某种验证产物时（例如「Files/Changes/Terminal 的 UI E2E」），Spec 审查与 Audit
必须引用仓库中的具体文件及其 `N passed` 行。文件不存在时，记为 Must-Fix，或在门禁通过前把
缺失的产物作为 Follow-Up 写进 issue。

最终输出里的 `N passed` 行是 Audit 证据的一部分。`verify:changed` 或 `vp run ready`
通过不能代替它：这两条命令不会启动浏览器或 API 进程。用例还没跑时，Audit 的界面覆盖表把
该行标为 `UNEXECUTED`，不是 `PROVEN`。

### 门禁日志不要整段进入对话

把门禁输出写进文件，只引用失败的断言和最后的摘要行。不要把完整的测试、E2E 或
error-context 输出贴进对话。E2E 用例失败时，先读断言和 `error-context.md` 的相关部分；只有
这些不够时，才打开 `trace.zip`、截图或完整日志。

不要降低最终门禁。完整检查、相关 e2e 用例和 live acceptance 都不能省。

### 证据必须让评审者能够打开

不要把被忽略的 `.e2e/` 目录里的路径作为 PR 或 issue 中唯一的验收证据。评审者打不开该文件，
清理 worktree 也会删除它。把报告、截图或日志附到 PR 或 issue，或把关键输出行贴进 PR / issue
正文。提交到仓库的验证脚本可以在重新生成证据时按路径引用。Linear 使用文件上传工具上传报告
与截图，并把返回的 Markdown 贴进评论；GitHub 贴关键输出行，需要图片时链接到 Linear 评论。

### `.e2e` 下的临时探针

Vitest 默认忽略 `.e2e/**`，所以审计探针与证据不会进入日常测试。要跑单个临时探针时，只为
这一条命令打开开关：

```bash
AIFY_TEST_SCRATCH=1 vp test run .e2e/reports/<probe>.test.ts
```

仅在显式探针路径上使用这个开关。不要把它加到 `vp run verify:changed`、`vp run ready`
或 CI 里。

### 基线失败

改动没碰过某个文件，不等于那里已有的失败就是基线。报告把失败称为基线之前，先在干净的
base 提交上证明同样的失败：

1. 记录当前分支与 `git rev-parse HEAD`。
2. 在 merge-base 或 `main` 上建一个干净 worktree：
   `git worktree add --detach .e2e/baseline <base>`。
3. worktree 里没有依赖时，先运行 `CI=true vp install --frozen-lockfile`，再用同样的命令
   跑同一个失败测试文件。
4. 保存两份日志。引用 base 提交、相同的测试名和相同的失败断言。
5. 用 `git worktree remove .e2e/baseline` 移除临时 worktree。

干净 base 上不能复现的失败不是基线失败。留在门禁里并修掉。能复现的失败要单独报告，不算作
本次改动引入的缺陷。

## 发现项与门禁轮次

每条发现项归为 **blocking** 或 **follow-up**。只有 blocking 阻断门禁。

以下情况属于 blocking：

- 真实的产品缺陷；
- 未满足的验收标准；
- 数据丢失或安全问题；
- 让改动后的行为得不到验证的缺口。

follow-up 包括额外测试覆盖、命名、风格、可选重构和额外文档建议。记下每条 follow-up 后继续，
不为它开评审轮。

这个划分不降低 `CODING_STANDARDS.md` 或验收标准。

每个门禁默认 1 轮评审，硬上限是 2 轮。

修复后只复核原评审指出的 blocking findings，以及修复本身引入的回归。这个范围之外的新发现是
follow-up，不增加轮次。

`2/2` 止步规则保留。同一前提两次修复都失败时，跑 `/remediate` 的前提攻击测试；`2/2` 仍受阻
就停下并向人升级。

使用 `/remediate` 技能里的证据失效矩阵（Evidence Invalidation Matrix）。常见情况是：

| 改动     | 要重跑的门禁                                                        |
| :------- | :------------------------------------------------------------------ |
| 只改测试 | 只跑 `Audit`                                                        |
| 只改文档 | 不跑 `Audit` 或 `Accept`；改了可运行命令或验收指南时还要跑 `Accept` |
| 产品代码 | 增量 `Review` -> `Audit` -> `Accept`                                |

增量 `Review` 读 `<pre-remediate-sha>` 之后的改动。大范围产品改动先从限定范围的 `Clean` 起，
再接增量 `Review`。其他情况以 `/remediate` 的完整矩阵为准。

代码冻结后，`Audit` 和 `Accept` 可以在同一份 surface checklist 上并行。只有 `Audit` 发现必须
修复项时，才重跑受影响的验收项。

## 早开 Draft PR

获得推送授权后（`auto-pr` 或明确指令），在第一个可构建提交后 push 分支并开 draft PR。完整
CI 检查在那里与后续门禁并行运行。分支有变化就更新 draft PR。

只有在所有门禁通过、且同一 HEAD 上 CI 绿灯后，才把 PR 标为 Ready。永远不自动 merge。

## 子代理约束

每条子代理 kickoff 都必须先让它读本文件，包括由通用技能发起的 subagent：

> Read `docs/agents/verification.md` before anything else.

除非 kickoff 明确要求，子代理不得跑 `vp run ready` 或全量 `vp test`。它只跑 kickoff 指定的
检查。没有执行的检查标 `INCONCLUSIVE`。

详细输出写到文件，只回传简短摘要。不扩大 kickoff 范围。范围外的新问题作为 follow-up 发现项
上报。不要把长日志塞进主上下文；报告保持简短，避免反复上下文压缩。

## 安全规则

这些规则不变：

- 不降低最终门禁。
- 不自动合并。
- 不跳过必要的验收。
