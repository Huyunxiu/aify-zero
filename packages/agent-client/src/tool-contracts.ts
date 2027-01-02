import type { ModelEffort } from "@workspace/shared/constants";
import type { ModelRef } from "@workspace/shared/model";
import type { Tool } from "ai";

import type { ApprovalPolicy } from "./approval-policy";
import type { AttachmentRef, AttachmentRegion } from "./attachment";
import type {
  BotCompactionOverride,
  BotDelegationConfig,
  BotGlobalMcpMode,
  BotSandboxConfig,
  BotSkillsConfig,
  BotToolGroups,
  BotToolPatch,
} from "./bot";
import type { TurnDeliverableSummary } from "./deliverable";
import type { QuestionnaireAnswers } from "./questionnaire";
import type {
  ActionCategory,
  TraceOverview,
  TraceQueryPage,
  TraceRecentSessionEntry,
  TraceSpanDetail,
  TraceSpanSortBy,
  TraceSpanStatus,
} from "./trace";

export type { BotToolPatch } from "./bot";

/** 一个工具怎么让模型看见。 */
export type ToolExposure = "direct" | "deferred";

/**
 * 工具结果的公共信封。
 *
 * 它属于协议：服务端写 part，界面读 part，两边用同一份形状。
 */
export type ToolOutputCode = "ok" | "error";

export type ToolOutput<
  TOutput = string,
  TMetadata = Record<string, unknown>,
> = {
  metadata?: TMetadata;
  output: TOutput;
  code: ToolOutputCode;
  message?: string | null;
};

/**
 * An inline file attachment: `load-skill` still carries bytes this way, and old
 * records exist only in this shape.
 *
 * A new read answers with {@link AttachmentRef}, which leaves the bytes in storage.
 */
export type FileAttachment = {
  type: "file-data";
  data: string;
  mediaType: string;
  filename?: string;
};

/** What one read brought back: an immutable reference, or the inline bytes of an old record. */
export type ReadFileAttachment = FileAttachment | AttachmentRef;

/** 公共的任务投影；jobs 工具的 metadata 用它。 */
export type PublicJob = {
  id: string;
  kind: string;
  label: string;
  status: "running" | "stopping" | "completed" | "killed" | "failed";
  detail?: string;
  startedAt: number;
  finishedAt?: number;
};

/** read-file 的 metadata 变体；load-skill 只用到其中的文件与 miss 两种。 */
export type FileReadMetadata =
  | { type: "miss"; filepath: string }
  | {
      type: "directory";
      filepath: string;
      truncated: boolean;
      entries: string[];
      limit: number;
      offset: number;
      totalEntries: number;
    }
  | {
      type: "file";
      mime: string;
      text: string;
      filepath: string;
      truncated: boolean;
      limit: number;
      offset: number;
      totalLines?: number;
    }
  | {
      type: "attachments";
      filepath: string;
      mime: string;
      bytes?: number;
      width?: number;
      height?: number;
      region?: AttachmentRegion;
    }
  | { type: "binary-file"; filepath: string; mime: string };

export type DeleteFileInput = { path: string; recursive: boolean };
export type DeleteFileMetadata = {
  filepath: string;
  kind: "file" | "directory";
};
export type DeleteFileOutput = ToolOutput<string, DeleteFileMetadata>;

export type EditFileInput = {
  path: string;
  edits: { oldText: string; newText: string }[];
};
export type EditFileMetadata = {
  filepath: string;
  replacements: number;
  linesAdded: number;
  linesRemoved: number;
  diff: string;
  firstChangedLine?: number;
};
export type EditFileOutput = ToolOutput<string, EditFileMetadata>;

export type GlobInput = {
  pattern: string;
  path?: string;
  limit: number;
};
export type GlobMetadata = {
  count: number;
  path: string;
  truncatedByBytes: boolean;
  truncatedByLines: boolean;
  exitCode: number | null;
};
export type GlobOutput = ToolOutput<string, GlobMetadata>;

export type GrepInput = {
  pattern: string;
  path?: string;
  glob?: string;
  context: number;
  ignoreCase: boolean;
  limit: number;
  literal: boolean;
};
export type GrepMetadata = {
  matchCount: number;
  path: string;
  truncatedByBytes: boolean;
  truncatedByLines: boolean;
  exitCode: number | null;
};
export type GrepOutput = ToolOutput<string, GrepMetadata>;

export type ReadFileInput = {
  path: string;
  limit?: number;
  offset?: number;
  /** An image region to read instead of the whole image; image files only. */
  region?: AttachmentRegion;
};
export type ReadFileOutput = ToolOutput<string, FileReadMetadata> & {
  attachments?: ReadFileAttachment[];
};

export type WriteFileInput = { content: string; path: string };
export type WriteFileMetadata = {
  filepath: string;
  created: boolean;
  bytes: number;
  lines: number;
};
export type WriteFileOutput = ToolOutput<string, WriteFileMetadata>;

export type WebFetchInput = {
  url: string;
  format: "html" | "markdown" | "text";
  timeout?: number;
};
export type WebFetchMetadata = {
  title: string;
  url: string;
  contentType: string;
  truncated: boolean;
};
export type WebFetchOutput = ToolOutput<string, WebFetchMetadata>;

export type LoadSkillInput = {
  skill: string;
};
/** 加载到的是正文，或者一个找不到的名字。没有目录、附件、二进制三种结果。 */
export type LoadSkillMetadata =
  | { type: "miss"; filepath: string }
  | Extract<FileReadMetadata, { type: "file" }>;
export type LoadSkillOutput = ToolOutput<string, LoadSkillMetadata>;

export type JobOutputInput = {
  jobId: string;
  wait?: boolean;
  timeoutMs?: number;
};
export type JobOutputMetadata = { job: PublicJob };
export type JobOutputOutput = ToolOutput<string, JobOutputMetadata>;

export type JobListInput = Record<string, never>;
export type JobListOutput = ToolOutput<string, { count: number }>;

export type JobKillInput = { jobId: string; reason?: string };
export type JobKillMetadata = {
  outcome: "cancellation-requested" | "already-finished";
  job: PublicJob;
};
export type JobKillOutput = ToolOutput<string, JobKillMetadata>;

export type QuestionnaireChoice = {
  description?: string;
  label: string;
  value: string;
};

export type QuestionnaireQuestion = {
  allowOther?: boolean;
  choices?: QuestionnaireChoice[];
  description?: string;
  id: string;
  multiple?: boolean;
  prompt: string;
  required?: boolean;
};

export type QuestionnaireToolInput = {
  description?: string;
  questions: QuestionnaireQuestion[];
  title?: string;
};

export type QuestionnaireToolMetadata = {
  status: "submitted" | "unanswered";
  title?: string;
  total: number;
  answered: number;
  answers: QuestionnaireAnswers;
};
export type QuestionnaireToolOutput = ToolOutput<
  string,
  QuestionnaireToolMetadata
>;

export type ShellToolInput = {
  command: string;
  timeout?: number;
  workdir?: string;
  description: string;
  run_in_background?: boolean;
};

export type ShellForegroundMetadata = {
  kind: "foreground";
  exitCode: number | null;
  signal: string | null;
  timeout: boolean;
  aborted: boolean;
  timeoutMs: number;
  durationMs: number;
  truncated: boolean;
  spillPath?: string;
};

export type ShellBackgroundMetadata = {
  kind: "background";
  jobId: string;
  cwd: string;
};

export type ShellToolMetadata =
  | ShellForegroundMetadata
  | ShellBackgroundMetadata;

export type ShellToolOutput = ToolOutput<string, ShellToolMetadata>;

export type TaskToolInput = {
  subagent_type: string;
  description: string;
  prompt: string;
};
export type TaskToolMetadata = {
  status: string;
  sessionId?: string;
};
export type TaskToolOutput = ToolOutput<string, TaskToolMetadata>;

export type CreateSubagentToolInput = {
  /** A built-in Subagent type. Mutually exclusive with `bot_id`. */
  subagent_type?: string;
  /** A custom Bot to run as a Delegated Bot. Mutually exclusive with `subagent_type`. */
  bot_id?: string;
  description: string;
  prompt: string;
};
export type CreateSubagentToolMetadata = {
  status: string;
  /** The name the parent session reaches this subagent by. */
  name?: string;
  sessionId?: string;
  /** The custom Bot that ran it, when the call named one. */
  delegateBot?: { id: string; name: string; avatarPath: string | null };
};
export type CreateSubagentToolOutput = ToolOutput<
  string,
  CreateSubagentToolMetadata
>;

export type ListedAgent = {
  name: string;
  sessionId: string;
  kind: string;
  subagentType: string;
  status: string;
  runningMs?: number;
  /** The custom Bot that ran it, when it ran as a Delegated Bot. */
  delegateBot?: { id: string; name: string };
};
export type ListAgentsToolMetadata = {
  running: number;
  limit: number;
  agents: readonly ListedAgent[];
};
export type ListAgentsToolOutput = ToolOutput<string, ListAgentsToolMetadata>;

export type SendMessageToolInput = { name: string; text: string };
export type SendMessageToolMetadata = {
  name: string;
  handoff?: "started" | "queued";
};
export type SendMessageToolOutput = ToolOutput<string, SendMessageToolMetadata>;

export type StopAgentToolInput = { name: string };
export type StopAgentToolMetadata = {
  name: string;
  stopped?: boolean;
  /** Messages the stopped run never read; they are gone. */
  dropped?: number;
};
export type StopAgentToolOutput = ToolOutput<string, StopAgentToolMetadata>;

export type SearchToolsInput = { query: string; limit?: number };
export type SearchToolsResult = {
  tool: string;
  description: string;
  signature: string;
};
export type CatalogUnavailable = { server: string; reason: string };
export type SearchToolsOutput = {
  results: SearchToolsResult[];
  catalogSize: number;
  remaining: number;
  unavailable?: CatalogUnavailable[];
};

export type MemoryListInput = {
  scope?: "operator" | "bot" | "project";
  scopeId?: string;
};
export type MemoryListOutput = ToolOutput<
  {
    files: {
      scope: "operator" | "bot" | "project";
      scopeId: string;
      path: string;
      kind: "pinned" | "index" | "note";
      bytes: number;
    }[];
  },
  { count: number }
>;

export type MemoryReadInput = {
  scope?: "operator" | "bot" | "project";
  scopeId?: string;
  path: string;
  offset?: number;
  limit?: number;
};
export type MemoryReadMetadata = {
  scope: "operator" | "bot" | "project";
  scopeId?: string;
  path: string;
  offset: number;
  limit: number;
  totalLines: number;
  truncated: boolean;
  bytes: number;
};
export type MemoryReadOutput = ToolOutput<string, MemoryReadMetadata>;

export type MemoryWriteInput = {
  scope?: "operator" | "bot" | "project";
  scopeId?: string;
  path: string;
  content: string;
};
export type MemoryWriteMetadata = {
  scope: "operator" | "bot" | "project";
  scopeId?: string;
  path: string;
  created: boolean;
  bytes: number;
  lines: number;
};
export type MemoryWriteOutput = ToolOutput<string, MemoryWriteMetadata>;

export type MemoryEditInput = {
  scope?: "operator" | "bot" | "project";
  scopeId?: string;
  path: string;
  oldText: string;
  newText: string;
};
export type MemoryEditMetadata = {
  scope: "operator" | "bot" | "project";
  scopeId?: string;
  path: string;
  replacements: number;
  bytes: number;
};
export type MemoryEditOutput = ToolOutput<string, MemoryEditMetadata>;

export type MemoryDeleteInput = {
  scope?: "operator" | "bot" | "project";
  scopeId?: string;
  path: string;
  reason?: string;
};
export type MemoryDeleteMetadata = {
  scope: "operator" | "bot" | "project";
  scopeId?: string;
  path: string;
  removed: boolean;
};
export type MemoryDeleteOutput = ToolOutput<string, MemoryDeleteMetadata>;

export type SearchTranscriptsInput = {
  query: string;
  scope?: "bot" | "project";
  from?: string;
  to?: string;
  projectId?: string;
  limit?: number;
};
export type TranscriptSearchHit = {
  sessionId: string;
  title: string;
  at: number;
  role: string;
  /** The matched text with a short window around it. */
  snippet: string;
};
export type SearchTranscriptsOutput = ToolOutput<
  { hits: TranscriptSearchHit[]; total: number },
  { count: number; total: number }
>;

export type ReadTranscriptInput = {
  sessionId: string;
  offset?: number;
  limit?: number;
};
export type TranscriptTurnExcerpt = {
  turnId: string;
  role: string;
  at: number;
  text: string;
};
export type ReadTranscriptOutput = ToolOutput<
  {
    title: string;
    turns: TranscriptTurnExcerpt[];
    total: number;
    /** The offset of the next page; null when this page is the last one. */
    nextOffset: number | null;
  },
  { sessionId: string; offset: number; limit: number; total: number }
>;

export type CallToolInput = {
  name: string;
  input: Record<string, unknown>;
};

/** A Bot in a list: enough to choose one, without its whole configuration. */
export type BotToolSummary = {
  id: string;
  isDefault: boolean;
  name: string;
  description: string | null;
  defaultModel: ModelRef | null;
  defaultEffort: ModelEffort | null;
  defaultComputerId: string | null;
  defaultApprovalPolicy: ApprovalPolicy;
  toolGroups: BotToolGroups;
};

/**
 * One private MCP server of a Bot, with the names of its secrets and no values.
 *
 * A stdio server keeps its credentials in `env`; a remote one keeps them in
 * `headers`. The values never enter the model context.
 */
export type BotToolMcpServer =
  | {
      id: string;
      name: string;
      enabled: boolean;
      transport: {
        type: "stdio";
        command: string;
        args: readonly string[];
        envKeys: readonly string[];
      };
    }
  | {
      id: string;
      name: string;
      enabled: boolean;
      transport: {
        type: "http" | "sse";
        url: string;
        headerKeys: readonly string[];
      };
    };

/** A Bot with its whole configuration and its directories. */
export type BotToolDetail = BotToolSummary & {
  instructions: string | null;
  includeGlobalContext: boolean;
  skills: BotSkillsConfig;
  mcp: {
    globalMode: BotGlobalMcpMode;
    globalServerIds: readonly string[];
    servers: readonly BotToolMcpServer[];
  };
  delegation: BotDelegationConfig;
  compaction: BotCompactionOverride | null;
  /** The sandbox adapter and its image: readable, and only the Operator writes it. */
  sandbox: BotSandboxConfig;
  /** The names of the Bot environment variables; never the values. */
  envKeys: readonly string[];
  homeDir: string;
  workspaceDir: string;
  skillsDir: string;
};

/** The choices a Bot field can refer to, read in one call. */
export type BotToolOptions = {
  projects: readonly { id: string; name: string }[];
  models: readonly {
    providerId: string;
    providerName: string;
    modelId: string;
    modelName: string;
  }[];
  skills: readonly { name: string; description: string }[];
  mcpServers: readonly { id: string; name: string }[];
};

export type ListBotsInput = { includeOptions?: boolean };
export type ListBotsToolMetadata = {
  bots: readonly BotToolSummary[];
  options?: BotToolOptions;
};
export type ListBotsToolOutput = ToolOutput<string, ListBotsToolMetadata>;

export type GetBotInput = { botId: string };
export type GetBotToolMetadata = { bot: BotToolDetail };
export type GetBotToolOutput = ToolOutput<string, GetBotToolMetadata>;

/** The writable part of a Bot. Runtime, secrets, and paths stay in settings. */
export type CreateBotToolInput = BotToolPatch & { name: string };
export type CreateBotToolMetadata = { bot: BotToolDetail };
export type CreateBotToolOutput = ToolOutput<string, CreateBotToolMetadata>;

export type UpdateBotToolInput = BotToolPatch & {
  botId: string;
  name?: string;
};
export type UpdateBotToolMetadata = { bot: BotToolDetail };
export type UpdateBotToolOutput = ToolOutput<string, UpdateBotToolMetadata>;

export type PresentDeliverableInput = {
  key: string;
  title: string;
  paths?: string[];
  entryPath?: string;
  description?: string;
  baseRevision?: number;
  carryFromPrevious?: boolean;
  removePaths?: string[];
  adoptFrom?: {
    subagentName: string;
    key: string;
    revision?: number;
  };
};

export type PresentDeliverableMetadata = {
  deliverable?: TurnDeliverableSummary;
};

export type PresentDeliverableOutput = ToolOutput<
  string,
  PresentDeliverableMetadata
>;

export type TraceOverviewToolInput = {
  sessionId?: string;
  includeSubagents?: boolean;
};
export type TraceOverviewToolOutput = ToolOutput<
  TraceOverview | { recentSessions: TraceRecentSessionEntry[] }
>;

export type TraceQueryToolInput = {
  sessionId?: string;
  turnId?: string;
  includeSubagents?: boolean;
  kinds?: string[];
  actionCategories?: ActionCategory[];
  toolNames?: string[];
  entityKind?: string;
  statuses?: TraceSpanStatus[];
  minDurationMs?: number;
  minTokens?: number;
  search?: string;
  sortBy?: TraceSpanSortBy;
  cursor?: number;
  limit?: number;
};
export type TraceQueryToolOutput = ToolOutput<TraceQueryPage>;

export type TraceInspectToolInput = {
  sessionId?: string;
  spanId: string;
  includeRequestBodies?: boolean;
  maxChars?: number;
};
export type TraceInspectToolOutput = ToolOutput<TraceSpanDetail>;

/**
 * 会话里所有工具的名字与它们的入参/出参形状。
 *
 * 这是协议类型：界面渲染工具 part 时读它，运行时不依赖它。新增工具时，这里
 * 和工具实现要一起改。
 */
export type AgentToolSet = {
  "create-bot": Tool<CreateBotToolInput, CreateBotToolOutput>;
  "delete-file": Tool<DeleteFileInput, DeleteFileOutput>;
  "edit-file": Tool<EditFileInput, EditFileOutput>;
  "get-bot": Tool<GetBotInput, GetBotToolOutput>;
  glob: Tool<GlobInput, GlobOutput>;
  grep: Tool<GrepInput, GrepOutput>;
  "read-file": Tool<ReadFileInput, ReadFileOutput>;
  "write-file": Tool<WriteFileInput, WriteFileOutput>;
  "web-fetch": Tool<WebFetchInput, WebFetchOutput>;
  "load-skill": Tool<LoadSkillInput, LoadSkillOutput>;
  "job-output": Tool<JobOutputInput, JobOutputOutput>;
  "job-list": Tool<JobListInput, JobListOutput>;
  "job-kill": Tool<JobKillInput, JobKillOutput>;
  "list-bots": Tool<ListBotsInput, ListBotsToolOutput>;
  questionnaire: Tool<QuestionnaireToolInput, QuestionnaireToolOutput>;
  bash: Tool<ShellToolInput, ShellToolOutput>;
  powershell: Tool<ShellToolInput, ShellToolOutput>;
  /**
   * The tool that started a subagent before it was split into four.
   *
   * No run offers it any more. It stays in the protocol because a transcript
   * written before the split still holds calls under this name, and a stored
   * part has to keep a shape.
   */
  task: Tool<TaskToolInput, TaskToolOutput>;
  "create-subagent": Tool<CreateSubagentToolInput, CreateSubagentToolOutput>;
  "list-agents": Tool<Record<string, never>, ListAgentsToolOutput>;
  "send-message": Tool<SendMessageToolInput, SendMessageToolOutput>;
  "stop-agent": Tool<StopAgentToolInput, StopAgentToolOutput>;
  "update-bot": Tool<UpdateBotToolInput, UpdateBotToolOutput>;
  "search-tools": Tool<SearchToolsInput, ToolOutput<SearchToolsOutput>>;
  "call-tool": Tool<CallToolInput, ToolOutput>;
  "memory-list": Tool<MemoryListInput, MemoryListOutput>;
  "memory-read": Tool<MemoryReadInput, MemoryReadOutput>;
  "memory-write": Tool<MemoryWriteInput, MemoryWriteOutput>;
  "memory-edit": Tool<MemoryEditInput, MemoryEditOutput>;
  "memory-delete": Tool<MemoryDeleteInput, MemoryDeleteOutput>;
  "search-transcripts": Tool<SearchTranscriptsInput, SearchTranscriptsOutput>;
  "read-transcript": Tool<ReadTranscriptInput, ReadTranscriptOutput>;
  "present-deliverable": Tool<
    PresentDeliverableInput,
    PresentDeliverableOutput
  >;
  "trace-overview": Tool<TraceOverviewToolInput, TraceOverviewToolOutput>;
  "trace-query": Tool<TraceQueryToolInput, TraceQueryToolOutput>;
  "trace-inspect": Tool<TraceInspectToolInput, TraceInspectToolOutput>;
};

/** Built-in tools represented as statically typed `tool-<name>` protocol parts. */
export const BUILTIN_STATIC_TOOL_NAMES: ReadonlySet<string> = new Set<
  keyof AgentToolSet
>([
  "create-bot",
  "delete-file",
  "edit-file",
  "get-bot",
  "glob",
  "grep",
  "read-file",
  "write-file",
  "web-fetch",
  "load-skill",
  "job-output",
  "job-list",
  "job-kill",
  "list-bots",
  "questionnaire",
  "bash",
  "powershell",
  "task",
  "create-subagent",
  "list-agents",
  "send-message",
  "stop-agent",
  "update-bot",
  "search-tools",
  "call-tool",
  "memory-list",
  "memory-read",
  "memory-write",
  "memory-edit",
  "memory-delete",
  "search-transcripts",
  "read-transcript",
  "present-deliverable",
  "trace-overview",
  "trace-query",
  "trace-inspect",
]);
