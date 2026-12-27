# 供应商为主的模型配置

> 中文副本。以 [`providers.md`](./providers.md) 为准。

供应商持有一种请求格式的接入信息。模型只描述模型本身，并挂在供应商下面。本计划新增
Anthropic Messages 和 Google Gemini Interactions 两种协议。一个供应商仍然只有一种协议。

## 决策

| 决策           | 结论                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------- |
| 数据形状       | `providers[]`，模型内嵌在供应商的 `models[]` 里                                               |
| 模型引用       | 设置、请求、事件、子代理和 localStorage 都携带 `{ providerId, modelId }`                      |
| 供应商身份     | 内置预设或自定义供应商；预设提供默认协议、已知协议的 API 地址、控制台链接和密钥申请链接       |
| 接入信息       | 供应商持有 `baseURL`、一种 `protocol`、`apiKey`、`apiKeyEnv` 和 `headers`                     |
| 协议           | `chat-completions`、`responses`、`messages`、`interactions`                                   |
| 协议归属       | 一个供应商只有一种协议；同一服务要用两种协议，就配两条供应商                                  |
| 协议显示名     | 界面上 `messages` 显示为 Anthropic，`interactions` 显示为 Gemini                              |
| SDK 选择       | 协议决定 SDK；供应商不保存预设种类                                                            |
| 预设形状       | 预设列出有默认地址的协议和默认协议；其他协议仍然可以选择                                      |
| 新建流程       | 先选预设再选协议；已知协议带出默认地址，其他协议保留地址并提示确认                            |
| 编辑流程       | 预设按任一已知地址匹配；换协议时改默认地址、保留自定义地址，或保留地址并提示确认              |
| API 地址规范化 | 去掉尾部斜杠，再去掉所选协议追加的路径                                                        |
| 模型列表       | 请求携带协议；每种协议使用自己的列表地址、鉴权头、响应结构和翻页方式                          |
| 工具结果媒体   | Responses 与 Anthropic Messages 把文件留在工具结果里；Chat Completions 与 Gemini 移到用户消息 |
| 加模型         | 拉取模型后勾选；服务没有列表端点时仍可手填                                                    |
| 能力字段       | `limit.context`、`modalities`、`reasoning` 仍是仅有的模型元数据字段                           |
| 能力来源       | 从列表响应尽力解析，包括推理能力；其余手填；不导入 models.dev                                 |
| 网关           | 网关按解析出的协议选择 SDK 和鉴权                                                             |
| `active`       | 作用于供应商与模型；关掉的不出现也调不到                                                      |
| `defaultModel` | 新会话的初值；localStorage 里的选择优先                                                       |
| 旧供应商记录   | 存着旧协议名的供应商读取时丢弃；这次修改不迁移它                                              |
| 界面           | 一个供应商页；新建和编辑弹窗把连接与模型选择放在一起                                          |

## 数据结构

```ts
type ModelProtocol =
  | "chat-completions"
  | "responses"
  | "messages"
  | "interactions";

/** 唯一确定一个可调用模型的引用。 */
type ModelRef = { providerId: string; modelId: string };

type Provider = {
  id: string; // slug，不含 "/"
  name: string;
  protocol: ModelProtocol;
  baseURL: string;
  apiKey: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  active: boolean;
  models: ProviderModel[];
};

type ProviderPreset = {
  id: string;
  name: string;
  icon: string;
  protocols: { protocol: ModelProtocol; baseURL: string }[];
  defaultProtocol: ModelProtocol;
  website: string;
  keysURL: string;
  headers?: Record<string, string>;
};

type ProviderModel = {
  id: string; // 上游用来标识模型，可以自带 "/"
  name: string;
  active: boolean;
  reasoning?: boolean;
  modalities?: { input: Modality[]; output: Modality[] };
  limit?: { context: number };
};
```

`ModelRef` 用两个字段而不是 `"provider/model"` 字符串：OpenRouter 一类供应商的
模型 id 自带 `/`（`anthropic/claude-x`），拼接会产生歧义。设置里需要按模型索引
的地方用嵌套记录，不再拼字符串。

## 设置归一化

`user.settings` 是 `dict` 表里的一段 JSON，读取时过一遍 schema。

- schema 只接受四种当前协议名。带旧协议名的供应商读取时被丢掉，指向它的模型引用变成
  `null`。代码不迁移旧协议名。
- 更早的、还没有供应商概念的 `models[]` 形状仍走原来的归一化路径。那些记录没有协议，
  所以每组变成一条 `chat-completions` 供应商。
- `normalizeBaseURL` 去掉尾部斜杠，再去掉所选协议追加的路径：`/chat/completions`、
  `/responses`、`/messages` 或 `/interactions`。
- 归一化是纯函数且幂等，只在读取时跑。

## 协议

| 协议               | 依赖                        | 请求路径                        |
| ------------------ | --------------------------- | ------------------------------- |
| `chat-completions` | `@ai-sdk/openai-compatible` | `baseURL` + `/chat/completions` |
| `responses`        | `@ai-sdk/openai`            | `baseURL` + `/responses`        |
| `messages`         | `@ai-sdk/anthropic`         | `baseURL` + `/messages`         |
| `interactions`     | `@ai-sdk/google`            | `baseURL` + `/interactions`     |

网关把协议映射到对应的 SDK 工厂。所有协议使用相同的流式与生成选项。目标主机是
`opencode.ai` 或它的子域时，OpenCode 网关补上自己的请求头。供应商请求头可以覆盖这些
默认值。

Anthropic 使用 Anthropic 供应商的 `messages` 方法。Gemini 使用 Google 供应商的
`interactions` 方法。更早的 Gemini `generateContent` 协议不在范围内。

## 预设

预设描述服务，不描述模型出品方。预设提供默认协议，以及它已知协议的默认 API 地址。用户
可以选择任意一种协议。新建时换协议，如果预设知道新协议的地址，地址就跟着换。编辑已保存
的供应商时，只有当前地址仍是旧协议的预设默认地址，换协议才改变地址；自定义地址保持不动。
所选协议没有预设默认地址时，当前地址保持不动，并提示用户确认。

| 服务            | 有默认地址的协议                            | 默认协议           | 每种协议的默认 API 地址                                                                           |
| --------------- | ------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------- |
| OpenRouter      | `chat-completions`、`responses`、`messages` | `chat-completions` | 全部：`https://openrouter.ai/api/v1`                                                              |
| OpenCode Zen    | `chat-completions`                          | `chat-completions` | `https://opencode.ai/zen/v1`                                                                      |
| OpenCode Go     | `chat-completions`                          | `chat-completions` | `https://opencode.ai/zen/go/v1`                                                                   |
| DeepSeek        | `chat-completions`、`responses`、`messages` | `chat-completions` | Chat 与 Responses：`https://api.deepseek.com`；Anthropic：`https://api.deepseek.com/anthropic/v1` |
| OpenAI          | `responses`、`chat-completions`             | `responses`        | 两者：`https://api.openai.com/v1`                                                                 |
| Google Gemini   | `interactions`                              | `interactions`     | `https://generativelanguage.googleapis.com/v1beta`                                                |
| Anthropic       | `messages`                                  | `messages`         | `https://api.anthropic.com/v1`                                                                    |
| 智谱 AI         | `chat-completions`                          | `chat-completions` | `https://open.bigmodel.cn/api/paas/v4`                                                            |
| Kimi            | `chat-completions`                          | `chat-completions` | `https://api.moonshot.cn/v1`                                                                      |
| 火山方舟        | `chat-completions`                          | `chat-completions` | `https://ark.cn-beijing.volces.com/api/v3`                                                        |
| 腾讯云 TokenHub | `chat-completions`                          | `chat-completions` | `https://tokenhub.tencentmaas.com/v1`                                                             |

OpenRouter 的三种协议共用同一个 API 地址。要同时使用两种 OpenRouter 协议，就配两条供应商，
填同一把密钥、同一个地址，协议分别选择。通过 OpenRouter 调用 Gemini 模型时选 OpenRouter
预设，不是 Google Gemini 预设。

## 模型列表

模型列表请求携带协议。用户显式配置的同名请求头优先于默认鉴权头。

| 协议               | 列表请求                             | 默认鉴权头                    |
| ------------------ | ------------------------------------ | ----------------------------- |
| `chat-completions` | `GET {baseURL}/models`               | `Authorization: Bearer {key}` |
| `responses`        | `GET {baseURL}/models`               | `Authorization: Bearer {key}` |
| `messages`         | `GET {baseURL}/models?limit=1000`    | `x-api-key: {key}`            |
| `interactions`     | `GET {baseURL}/models?pageSize=1000` | `x-goog-api-key: {key}`       |

- Anthropic 使用 `anthropic-version: 2023-06-01`，并按 `has_more` 和 `after_id` 翻页。
- Gemini 按 `nextPageToken` 和 `pageToken` 翻页。模型 id 去掉 `models/` 前缀，名字取
  `displayName`，上下文取 `inputTokenLimit`，模态取对应的模态字段。
- 列表解析器从 `reasoning`、`capabilities.reasoning`、
  `capabilities.reasoning.supported`、`supported_parameters`、`reasoning_levels` 或
  `supported_reasoning_levels` 读取推理能力，并从包括 `max_input_tokens` 在内的常见字段
  读取上下文窗口。用户选中模型后，模型行保留这些能力。
- 列表解析器只保留声明支持当前协议的聊天模型。协议声明来自 `native_endpoints`、
  OpenRouter 的 `endpoints` 或 OpenCode 的 `api` 键。非聊天 `type` 会被过滤。没有协议
  声明的模型会保留。没有任何模型匹配时，刷新会提示该协议没有可用模型。
- DeepSeek 的 Anthropic 前缀下没有 `/models`。那里刷新模型列表会失败，手动填写模型 id
  仍然可用。
- 请求最多等 15 秒，最多翻十页。

## 工具结果媒体

| 协议               | 工具结果里的文件           |
| ------------------ | -------------------------- |
| `responses`        | 留在工具结果里             |
| `messages`         | 留在工具结果里             |
| `chat-completions` | 移到工具结果后面的用户消息 |
| `interactions`     | 移到工具结果后面的用户消息 |

Gemini Interactions 的工具结果只接受图片。移动全部文件可以同时保留图片和 PDF。这个移动
只是请求规则；保存的历史仍把文件留在工具结果里。

## 模块

| 路径                                                         | 职责                                       |
| ------------------------------------------------------------ | ------------------------------------------ |
| `packages/shared/src/model.ts`                               | `ModelProtocol`、协议路径、预设端点与预设  |
| `packages/server/src/routers/settings/settings.schema.ts`    | 供应商与模型的 schema，设置形状            |
| `packages/server/src/routers/settings/settings.normalize.ts` | 旧设置归一化与 API 地址规范化              |
| `packages/server/src/routers/settings/settings.service.ts`   | 读写设置、按引用找模型                     |
| `packages/server/src/routers/settings/settings.router.ts`    | 设置 RPC 入参，包含模型列表请求的协议      |
| `packages/server/src/routers/settings/model-list.ts`         | 按协议拉取并解析模型列表                   |
| `packages/server/src/session/host-assembly.ts`               | 把供应商配置解析成网关目标                 |
| `packages/agent/src/model/gateway.ts`                        | 按协议选择 SDK 工厂，以及 OpenCode 请求头  |
| `packages/agent/src/model/tool-result-media.ts`              | 协议不能携带工具结果文件时移动它们         |
| `packages/ui/src/blocks/settings/provider-settings.tsx`      | 供应商列表、新建弹窗、编辑弹窗和模型编辑器 |
| `packages/ui/src/blocks/settings/provider-preset-select.tsx` | 预设选择器及按 API 地址搜索                |

## 不做

- 更早的 Gemini `generateContent` 协议。Google Gemini 预设使用 Interactions。
- Google Vertex 和 AWS Bedrock 预设。它们需要其他鉴权或协议支持。
- models.dev 目录和任何导入的模型元数据。
- 从旧供应商协议名迁移。
- 按模型选协议、自动切换协议或协议回退。
