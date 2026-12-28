# 约定

> 中文副本。以 [`AGENTS.md`](./AGENTS.md) 为准。

1. 不要多余的二级标签与说明。让排版自己说话。
2. 修 bug 要修在成因上，从第一性原理与既有实践推理。不要盖住症状。
3. 回复跟随用户消息的语言。
4. 英文文字——文档、注释、提交——按 ASD-STE100 Simplified Technical English 写。先读 GLOSSARY.md，用它规定的说法。
5. 默认按 ELI5 讲。我要更深时才展开。

<!--VITE PLUS START-->

# 使用 Vite+：面向 Web 的统一工具链

本项目使用 Vite+，一条建在 Vite、Rolldown、Vitest、tsdown、Oxlint、Oxfmt 与 Vite Task
之上的统一工具链。Vite+ 把运行时管理、包管理与前端工具收进一个全局 CLI，名为 `vp`。Vite+
与 Vite 不是一回事：它通过 `vp dev` 与 `vp build` 调 Vite。`vp help` 列出命令，`vp <command>
--help` 说明其中一条。

文档在本地 `node_modules/vite-plus/docs`，在线在 https://viteplus.dev/guide/。

## 评审清单

- [ ] 拉取远端改动之后、开始干活之前跑 `vp install`。
- [ ] 修复循环里，每次修完跑 `vp run verify:changed`。它跑迁移、文档、注释、路径、story、术语
      检查、`vp check`、类型检查，以及改动涉及的测试。它不跑构建、全量测试和 e2e。它不是最终门禁。
      见 [docs/agents/verification.md](docs/agents/verification.md)。
- [ ] 不要在每次修复后跑 `vp run ready`。代码冻结后、标 PR Ready 前跑一次，或者用同一 HEAD
      上的绿灯 CI。UI 改动要跑对应的 e2e 用例。完整检查、相关 e2e 用例和 live acceptance 仍不可
      省。不要降低最终门禁。
- [ ] 看 `vite.config.ts` 里有没有任务、`package.json` 里有没有验证要用的脚本，用 `vp run
<script>` 跑它们。
- [ ] 若安装、运行时或包管理的行为不对，跑 `vp env doctor`，求助时带上它的输出。

<!--VITE PLUS END-->

## 环境

`CI=true vp install --frozen-lockfile` 不需要终端就能装；直接 `vp install` 在要重建
`node_modules` 时会停下等确认。检查在改动没碰过的文件里失败时，跑 `vp run doctor`：它点名
缺的原生包或浏览器，以及修好它的命令。诊断用 `vp --version` 与 `vp run doctor`；生成清单里
的 `vp env doctor` 在当前固定的 CLI 里不存在。如果构建任务通过全局 `vp` 载不到 TypeScript，
改用 `pnpm exec vp` 跑它。见 `docs/development/environment.md`。

需要人在浏览器里证明的事，以及每件事要的现场：`docs/testing/subagent-acceptance.md` 和
`docs/testing/session-client-acceptance.md`。

要跑一条端到端用例：`vp run e2e e2e/<file>.e2e.ts`（任务名和路径之间不要加 `--`）。浏览器和它的库都在 `.e2e/` 下；e2e 配置会自动找到 worktree 里主检出的那份。详见 `docs/testing/e2e.md`。工作台和截图看 `docs/development/storybook.md`。

## Agent skills

### Issue 跟踪

Issue 在 Linear，workspace `Aify0`，team `AIFY0`。见 `docs/agents/issue-tracker.md`。

### 分诊标签

五个标准角色。其中四个映射到同名的 Linear 标签；`wontfix` 指状态 `Canceled`。见
`docs/agents/triage-labels.md`。

### 领域文档

多上下文：根部的 `GLOSSARY-MAP.md` 指向每个应用与包各一份 `GLOSSARY.md`。见
`docs/agents/domain.md`。

### 提交信息

用 Conventional Commits。`commit-msg` 钩子会拦住不合规则的信息。Linear key 放在 `Refs:`
footer，不放在 subject。不要用 `git commit --no-verify`。见 `docs/agents/commit-message.md`。

### PR 证据

Evidence 一节必须包含 `- **Uncovered:**`，内容抄自最近一次验收报告的 `Uncovered Scope`，并标明这是
验收当时的记录。之后跑的最终门禁放在单独的、带日期的 `Post-acceptance final gate` 小节里，
写清它与 Uncovered 行的关系。

### 语言

每份文档都是英文，并且有一份中文副本。新写或改动到的代码注释是英文；改动没碰到的注释沿用
所在文件的语言。见 `docs/agents/language.md`。

### 评审

只留判断题：名字按 glossary、一个目录一个概念、一个判断只有一个权威、测试对着接缝写。见
`CODING_STANDARDS.md`。

### 验证

验证策略见 [docs/agents/verification.md](docs/agents/verification.md)。

### 设计

界面使用基于 `--aify-*` 主题令牌的声明式 CSS 主题，所以组件说的是角色，永远不是颜色。写或改组件、选阴影、加主题之前，读
`DESIGN.md`。

### UI SDK

使用 `ui-sdk` 之前，如已安装则遵循 `ui-sdk` skill，并先读 `node_modules/@ui-sdk/react/docs/llms.txt`。要构建新组件时，同时按标题搜索 `node_modules/@ui-sdk/react/docs/core.md`，并读同目录下的 `node_modules/@ui-sdk/react/docs/rendering.md`。
