# Provider-first model configuration

A provider holds the access config for one request format. A model describes only the model and
belongs to a provider. This plan adds the Anthropic Messages and Google Gemini Interactions
protocols. A provider still has one protocol only.

## Decisions

| Decision               | Outcome                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Data shape             | `providers[]`, with each model inside the `models[]` of its provider                                                     |
| Model ref              | Settings, requests, events, subagents, and localStorage carry `{ providerId, modelId }`                                  |
| Provider identity      | A built-in preset or a custom provider. A preset supplies the default protocol, known API URLs, console URL, and key URL |
| Access config          | The provider holds `baseURL`, one `protocol`, `apiKey`, `apiKeyEnv`, and `headers`                                       |
| Protocols              | `chat-completions`, `responses`, `messages`, and `interactions`                                                          |
| Protocol ownership     | One provider has one protocol. The same service with two protocols is two providers                                      |
| Protocol display names | The UI shows `messages` as Anthropic and `interactions` as Gemini                                                        |
| SDK selection          | The protocol selects the SDK. The provider does not store a preset kind                                                  |
| Preset shape           | A preset lists the protocols with default URLs and its default protocol. Other protocols stay selectable                 |
| Create flow            | Pick a preset and one protocol. A known protocol gets its default URL; another protocol keeps the URL and shows a hint   |
| Edit flow              | A preset matches any known URL. A protocol change moves a default URL, keeps a custom URL, or keeps the URL with a hint  |
| API URL normalization  | Trim the trailing slash. Remove the path that the selected protocol appends                                              |
| Model list             | The request includes the protocol. Each protocol uses its list URL, auth header, response shape, and pager               |
| Tool result media      | Responses and Anthropic Messages carry files in a tool result. Chat Completions and Gemini lift them to a user message   |
| Add a model            | Fetch models and select entries. Manual input remains the fallback when a service has no list endpoint                   |
| Capability fields      | `limit.context`, `modalities`, and `reasoning` remain the only model metadata fields                                     |
| Capability source      | Parse what the list response gives, including reasoning. The user enters the rest. Do not import models.dev              |
| Gateway                | The gateway selects the SDK and auth from the resolved protocol                                                          |
| `active`               | Applies to the provider and the model. An inactive provider or model cannot be selected or called                        |
| `defaultModel`         | The initial value for a new session. A localStorage selection has priority                                               |
| Old provider records   | A stored provider with an old protocol name is dropped. This change does not migrate it                                  |
| Interface              | One provider page. The create and edit dialogs keep connection and model choice together                                 |

## Data structure

```ts
type ModelProtocol =
  | "chat-completions"
  | "responses"
  | "messages"
  | "interactions";

/** The reference that identifies one callable model. */
type ModelRef = { providerId: string; modelId: string };

type Provider = {
  id: string; // slug, without "/"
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
  id: string; // the upstream identifies the model with it, and it can contain "/"
  name: string;
  active: boolean;
  reasoning?: boolean;
  modalities?: { input: Modality[]; output: Modality[] };
  limit?: { context: number };
};
```

`ModelRef` uses two fields, not a `"provider/model"` string. A provider such as OpenRouter
keeps a `/` in its model id (`anthropic/claude-x`), so a join is ambiguous. Where settings
index by model, a nested record replaces the joined string.

## Settings normalization

`user.settings` is one JSON value in the `dict` table, and the code reads it through the
schema.

- The schema accepts only the four current protocol names. A provider with an old name is
  dropped on read, and model refs that point to it become `null`. The code does not migrate
  old protocol names.
- The older pre-provider `models[]` shape still follows its existing normalization path.
  Those records had no protocol, so each group becomes a `chat-completions` provider.
- `normalizeBaseURL` trims the trailing slash and removes the path of the selected protocol:
  `/chat/completions`, `/responses`, `/messages`, or `/interactions`.
- Normalization is pure and idempotent. It runs at read time only.

## Protocols

| Protocol           | Dependency                  | Request path                    |
| ------------------ | --------------------------- | ------------------------------- |
| `chat-completions` | `@ai-sdk/openai-compatible` | `baseURL` + `/chat/completions` |
| `responses`        | `@ai-sdk/openai`            | `baseURL` + `/responses`        |
| `messages`         | `@ai-sdk/anthropic`         | `baseURL` + `/messages`         |
| `interactions`     | `@ai-sdk/google`            | `baseURL` + `/interactions`     |

The gateway maps a protocol to its SDK factory. It keeps the same stream and generate options
for every protocol. The OpenCode gateway adds its request headers when the host is
`opencode.ai` or one of its subdomains. A provider header can override those defaults.

Anthropic uses the `messages` method of the Anthropic provider. Gemini uses the `interactions`
method of the Google provider. The older Gemini `generateContent` protocol is out of scope.

## Presets

A preset describes a service, not a model maker. It supplies a default protocol and, for the
protocols that it knows, a default API URL. The user can select any of the four protocols.
Changing the protocol on a new provider moves the URL to that protocol's default when the
preset has one. Changing the protocol on a saved provider moves the URL only when the current
URL is still the previous protocol's preset default. A custom URL stays custom. When the
selected protocol has no preset default, the current URL stays and the dialog shows a hint to
confirm it.

| Service         | Protocols with default URLs                 | Default protocol   | Default API URL per protocol                                                                       |
| --------------- | ------------------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------- |
| OpenRouter      | `chat-completions`, `responses`, `messages` | `chat-completions` | All: `https://openrouter.ai/api/v1`                                                                |
| OpenCode Zen    | `chat-completions`                          | `chat-completions` | `https://opencode.ai/zen/v1`                                                                       |
| OpenCode Go     | `chat-completions`                          | `chat-completions` | `https://opencode.ai/zen/go/v1`                                                                    |
| DeepSeek        | `chat-completions`, `responses`, `messages` | `chat-completions` | Chat and Responses: `https://api.deepseek.com`; Anthropic: `https://api.deepseek.com/anthropic/v1` |
| OpenAI          | `responses`, `chat-completions`             | `responses`        | Both: `https://api.openai.com/v1`                                                                  |
| Google Gemini   | `interactions`                              | `interactions`     | `https://generativelanguage.googleapis.com/v1beta`                                                 |
| Anthropic       | `messages`                                  | `messages`         | `https://api.anthropic.com/v1`                                                                     |
| 智谱 AI         | `chat-completions`                          | `chat-completions` | `https://open.bigmodel.cn/api/paas/v4`                                                             |
| Kimi            | `chat-completions`                          | `chat-completions` | `https://api.moonshot.cn/v1`                                                                       |
| 火山方舟        | `chat-completions`                          | `chat-completions` | `https://ark.cn-beijing.volces.com/api/v3`                                                         |
| 腾讯云 TokenHub | `chat-completions`                          | `chat-completions` | `https://tokenhub.tencentmaas.com/v1`                                                              |

OpenRouter accepts the same API URL for all three protocols. To use two OpenRouter protocols
at the same time, configure two providers with the same key and URL and different protocols.
Gemini models are available through OpenRouter with the OpenRouter preset, not the Google
Gemini preset.

## Model list

The model list request includes the protocol. An explicit provider header takes priority over
the default auth header with the same name.

| Protocol           | List request                         | Default auth header           |
| ------------------ | ------------------------------------ | ----------------------------- |
| `chat-completions` | `GET {baseURL}/models`               | `Authorization: Bearer {key}` |
| `responses`        | `GET {baseURL}/models`               | `Authorization: Bearer {key}` |
| `messages`         | `GET {baseURL}/models?limit=1000`    | `x-api-key: {key}`            |
| `interactions`     | `GET {baseURL}/models?pageSize=1000` | `x-goog-api-key: {key}`       |

- Anthropic uses `anthropic-version: 2023-06-01` and follows `has_more` with `after_id`.
- Gemini follows `nextPageToken` with `pageToken`. It strips the `models/` prefix from a model
  id, uses `displayName` as the name, and reads `inputTokenLimit` and modality fields.
- The list parser reads reasoning from `reasoning`, `capabilities.reasoning`,
  `capabilities.reasoning.supported`, `supported_parameters`, `reasoning_levels`, or
  `supported_reasoning_levels`. It reads context from common fields, including
  `max_input_tokens`. A model row keeps these capabilities when the user selects it.
- The list parser keeps chat models that declare the selected protocol. It reads
  declarations from `native_endpoints`, OpenRouter `endpoints`, or OpenCode `api` keys. It
  drops non-chat `type` values. A model with no protocol declaration stays. When no model
  matches, refresh reports that the list has no models for this protocol.
- DeepSeek publishes no `/models` path under its Anthropic prefix. Refresh fails there, and
  manual model entry still works.
- The request has a 15 second limit and a cap of ten pages.

## Tool result media

| Protocol           | Tool result file                              |
| ------------------ | --------------------------------------------- |
| `responses`        | Stays in the tool result                      |
| `messages`         | Stays in the tool result                      |
| `chat-completions` | Moves to a user message after the tool result |
| `interactions`     | Moves to a user message after the tool result |

The Gemini Interactions tool result accepts images only. Moving every file keeps images and
PDFs available to the model. The move is a request rule only. The stored history keeps the
file in its tool result.

## Modules

| Path                                                         | Responsibility                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------- |
| `packages/shared/src/model.ts`                               | `ModelProtocol`, protocol paths, preset endpoints, and presets      |
| `packages/server/src/routers/settings/settings.schema.ts`    | The provider and model schema, and the settings shape               |
| `packages/server/src/routers/settings/settings.normalize.ts` | Old settings normalization and API URL normalization                |
| `packages/server/src/routers/settings/settings.service.ts`   | Read and write settings, and find a model by its ref                |
| `packages/server/src/routers/settings/settings.router.ts`    | Settings RPC input, including the protocol for a model list request |
| `packages/server/src/routers/settings/model-list.ts`         | Protocol-aware model list fetch and response parsing                |
| `packages/server/src/session/host-assembly.ts`               | Resolve a provider config to a gateway target                       |
| `packages/agent/src/model/gateway.ts`                        | The SDK factory per protocol and the OpenCode headers               |
| `packages/agent/src/model/tool-result-media.ts`              | Move tool result files when a protocol cannot carry them            |
| `packages/ui/src/blocks/settings/provider-settings.tsx`      | The provider list, create dialog, edit dialog, and model editor     |
| `packages/ui/src/blocks/settings/provider-preset-select.tsx` | The preset picker and its API URL search                            |

## Out of scope

- The older Gemini `generateContent` protocol. The Google Gemini preset targets Interactions.
- Google Vertex and AWS Bedrock presets. They need other auth flows or protocol support.
- The models.dev catalogue and any imported model metadata.
- A migration from the old provider protocol names.
- A per-model protocol, automatic protocol fallback, or automatic protocol switching.
