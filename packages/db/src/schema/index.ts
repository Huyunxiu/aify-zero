import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import {
  blob,
  integer,
  index,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/** Aligns with `ModelRef` in `@workspace/shared/model`. */
export type BotModelRefColumn = {
  providerId: string;
  modelId: string;
};

/**
 * Aligns with `BotToolGroups` in `@workspace/agent-client`.
 *
 * `bots` and `automations` are optional because a row written before them has
 * fewer keys. The column default literal keeps the original six keys, so an
 * upgraded database and one that was created new need no table change.
 */
export type BotToolGroupsColumn = {
  files: boolean;
  shell: boolean;
  web: boolean;
  jobs: boolean;
  timers: boolean;
  subagent: boolean;
  bots?: boolean;
  automations?: boolean;
  artifacts?: boolean;
};

/** Aligns with `BotSandboxConfig` in `@workspace/agent-client`. */
export type BotSandboxColumn = {
  defaultComputerId: string | null;
  isolationTier: "inherit" | "direct" | "os" | "container";
  image?: string;
  isolateHome: boolean;
};

/** Aligns with `BotSkillsConfig` in `@workspace/agent-client`. */
export type BotSkillsColumn = {
  globalMode: "none" | "all" | "selected";
  globalNames: string[];
};

/** Aligns with `BotMcpConfig` in `@workspace/agent-client`. */
export type BotMcpColumn = {
  globalMode: "all" | "selected";
  globalServerIds: string[];
  servers: unknown[];
};

/** Aligns with `BotPluginsConfig` in `@workspace/agent-client`. */
export type BotPluginsColumn = {
  mode: "all" | "selected";
  installIds: string[];
  disabledInstallIds: string[];
};

/** Local-only Project bindings to host Install Records (no repository file changes). */
export type ProjectPluginsColumn = {
  installIds: string[];
  disabledInstallIds: string[];
};

/** Aligns with `BotDelegationConfig` in `@workspace/agent-client`. */
export type BotDelegationColumn = {
  mode: "none" | "all" | "selected";
  botIds: string[];
};

/** Aligns with `BotCompactionOverride` in `@workspace/agent-client`. */
export type BotCompactionColumn = {
  auto?: boolean;
  thresholdRatio?: number;
  reserveTokens?: number;
  keepRecentTokens?: number;
  pruneToolResults?: boolean;
  maxSummaryTokens?: number;
};

/** Aligns with `BotRunGuardOverride` in `@workspace/agent-client`. */
export type BotRunGuardColumn = {
  mainBudgetTokens?: number | null;
  automationBudgetTokens?: number | null;
  subagentBudgetTokens?: number | null;
};

/** Aligns with `AutomationRunGuardOverride` in `@workspace/agent-client`. */
export type AutomationRunGuardColumn = {
  budgetTokens?: number | null;
};

/**
 * Persistent Bot definitions (ADR 0032, ADR 0033).
 *
 * The built-in Default Bot uses `id = "default"` and must never be soft-deleted.
 * Literal enums and JSON shapes align with `@workspace/agent-client` (`bot.ts`,
 * `approval-policy.ts`) because `@workspace/db` does not depend on the protocol package.
 */
export const bot_table = sqliteTable(
  "bot",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    name: text("name").notNull(),
    /** File name under `<botHome>/assets`; null falls back to the name's initial. */
    avatarPath: text("avatar_path"),
    description: text("description"),
    instructions: text("instructions"),
    defaultModel: text("default_model", {
      mode: "json",
    }).$type<BotModelRefColumn | null>(),
    defaultEffort: text("default_effort"),
    /** Aligns with `ApprovalPolicy` in `@workspace/agent-client`. */
    defaultApprovalPolicy: text("default_approval_policy", {
      enum: ["edit", "readonly", "auto", "unrestricted"],
    })
      .notNull()
      .default("edit"),
    toolGroups: text("tool_groups", { mode: "json" })
      .$type<BotToolGroupsColumn>()
      .notNull()
      .default(
        sql`'{"files":true,"shell":true,"web":true,"jobs":true,"timers":true,"subagent":true}'`
      ),
    sandbox: text("sandbox", { mode: "json" })
      .$type<BotSandboxColumn>()
      .notNull()
      .default(
        sql`'{"defaultComputerId":null,"isolationTier":"inherit","isolateHome":false}'`
      ),
    env: text("env", { mode: "json" })
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'`),
    skills: text("skills", { mode: "json" })
      .$type<BotSkillsColumn>()
      .notNull()
      .default(sql`'{"globalMode":"none","globalNames":[]}'`),
    mcp: text("mcp", { mode: "json" })
      .$type<BotMcpColumn>()
      .notNull()
      .default(
        sql`'{"globalMode":"selected","globalServerIds":[],"servers":[]}'`
      ),
    /** Single source of truth for Plugin activation on this Bot (ADR 0089). */
    plugins: text("plugins_json", { mode: "json" })
      .$type<BotPluginsColumn>()
      .notNull()
      .default(
        sql`'{"mode":"selected","installIds":[],"disabledInstallIds":[]}'`
      ),
    /** The Bot Delegation policy: which custom Bots this Bot's sessions may start. */
    delegation: text("delegation", { mode: "json" })
      .$type<BotDelegationColumn>()
      .notNull()
      .default(sql`'{"mode":"none","botIds":[]}'`),
    includeGlobalContext: integer("include_global_context", { mode: "boolean" })
      .notNull()
      .default(false),
    compaction: text("compaction", {
      mode: "json",
    }).$type<BotCompactionColumn | null>(),
    runGuard: text("run_guard", {
      mode: "json",
    }).$type<BotRunGuardColumn | null>(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    index("idx_bot_deleted_created").on(table.deletedAt, table.createdAt),
  ]
);

export type BotModel = InferSelectModel<typeof bot_table>;
export type BotInsertModel = InferInsertModel<typeof bot_table>;

export const project_table = sqliteTable(
  "project",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    name: text("name").notNull(),
    description: text("description"),
    /** Owning Computer where this Project's directories live (ADR-0098). */
    computerId: text("computer_id").notNull().default("local"),
    /**
     * 主目录的绝对路径。
     *
     * 工具的相对路径、skill 和 context 文件的加载都以它为基准，对应
     * `AgentContext.projectDirs` 的第一项。
     */
    primaryDir: text("primary_dir").notNull(),
    /**
     * 主目录之外额外可访问的根，绝对路径。
     *
     * 模型访问它们时必须用绝对路径，彼此之间没有顺序语义。约定不包含
     * `primaryDir`，由写入方在创建/更新项目时校验。
     *
     * 读取端的映射：`projectDirs = [primaryDir, ...additionalDirs]`。
     */
    additionalDirs: text("additional_dirs", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    config: text("config", { mode: "json" }),
    /** Local-only Project bindings to host Install Records (exempt from Workspace Trust). */
    plugins: text("plugins_json", { mode: "json" })
      .$type<ProjectPluginsColumn>()
      .notNull()
      .default(sql`'{"installIds":[],"disabledInstallIds":[]}'`),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  // One primary directory per Computer: two different Computers may share a path.
  (table) => [
    uniqueIndex("idx_project_computer_primary_dir").on(
      table.computerId,
      table.primaryDir
    ),
    index("idx_project_computer").on(table.computerId),
  ]
);

export type ProjectModel = InferSelectModel<typeof project_table>;
export type ProjectInsertModel = InferInsertModel<typeof project_table>;

/** Aligns with `RecurrenceRule` in `@workspace/agent-client`. */
export type AutomationRecurrenceColumn =
  | { type: "hourly"; minute: number; timeZone: string }
  | { type: "daily"; at: string; timeZone: string }
  | { type: "weekly"; at: string; weekdays: number[]; timeZone: string }
  | { type: "monthly"; at: string; day: number; timeZone: string }
  | { type: "interval"; everySeconds: number };

/**
 * One recurring task of one Bot (ADR 0031).
 *
 * An Automation is not a Timer and not a session: it owns the rule, the prompt,
 * and the run settings, and each firing writes an `automation` session. So the
 * row outlives the chat session that created it (`source_session_id` is
 * provenance only), and deleting a run leaves the Automation in place.
 *
 * `due_at` is always the next scheduled firing. `Run Now` fires through the same
 * path and leaves it alone, so an ad hoc run cannot move the cadence. The scan
 * loop reads `(enabled, due_at)`: a disabled row is skipped without a second
 * state column.
 *
 * `merged_session_id` names the session a `merged` Automation writes into. It is
 * checked at each firing, because the session can be deleted or the Bot and
 * Project can change; a stale value is replaced, never followed.
 *
 * Literal enums and JSON shapes align with `@workspace/agent-client`
 * (`automation.ts`, `approval-policy.ts`) because this package does not depend
 * on the protocol package.
 */
export const automation_table = sqliteTable(
  "automation",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    /** The Operator's name; null falls back to a name derived from the prompt. */
    name: text("name"),
    /** The instruction of one run. */
    prompt: text("prompt").notNull(),
    /** The owning Bot: it decides the tools, the memory, and the defaults. */
    botId: text("bot_id").notNull().default("default"),
    projectId: text("project_id"),
    /** Optional explicit Computer for a project-less Automation (ADR-0098). */
    computerId: text("computer_id"),
    /** Aligns with `ModelRef` in `@workspace/shared/model`; null uses the Bot default. */
    model: text("model", { mode: "json" }).$type<BotModelRefColumn | null>(),
    modelEffort: text("model_effort"),
    /** Aligns with `ApprovalPolicy` in `@workspace/agent-client`. */
    approvalPolicy: text("approval_policy", {
      enum: ["edit", "readonly", "auto", "unrestricted"],
    })
      .notNull()
      .default("edit"),
    /** Aligns with `AutomationOutputMode` in `@workspace/agent-client`. */
    outputMode: text("output_mode", { enum: ["merged", "isolated"] })
      .notNull()
      .default("merged"),
    /** The recurrence rule; a calendar rule freezes its time zone here at write time. */
    recurrence: text("recurrence", { mode: "json" })
      .$type<AutomationRecurrenceColumn>()
      .notNull(),
    /** The optional start of the Firing Window, as a millisecond timestamp. */
    startsAt: integer("starts_at", { mode: "timestamp_ms" }),
    /** The optional end of the Firing Window, as a millisecond timestamp. */
    endsAt: integer("ends_at", { mode: "timestamp_ms" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    /** Optional per-Automation Run Guard budget override (ADR 0092). */
    runGuard: text("run_guard", {
      mode: "json",
    }).$type<AutomationRunGuardColumn | null>(),
    /** The next scheduled firing, as a millisecond timestamp. */
    dueAt: integer("due_at", { mode: "timestamp_ms" }).notNull(),
    /** The merged run session this Automation currently writes into. */
    mergedSessionId: text("merged_session_id"),
    /** The chat session it was created from; provenance only, no cascade. */
    sourceSessionId: text("source_session_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    // The scan hot path: enabled rows by due time. A disabled row never matches.
    index("idx_automation_due").on(table.enabled, table.dueAt),
    // The Bot-scoped tool list, and the Bot delete check.
    index("idx_automation_bot").on(table.botId),
    index("idx_automation_computer").on(table.computerId),
  ]
);

export type AutomationModel = InferSelectModel<typeof automation_table>;
export type AutomationInsertModel = InferInsertModel<typeof automation_table>;

/**
 * The shape of `last_payload`; it mirrors `InboxPayload` in
 * `@workspace/agent-client`, which this package does not depend on. Change both
 * together.
 */
export type SessionPayloadColumn = {
  model: { providerId: string; modelId: string };
  modelEffort?: string;
  projectId?: string;
};

export const session_table = sqliteTable(
  "session",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    title: text("title").notNull(),
    metadata: text("metadata", { mode: "json" }),
    /**
     * Owning Bot of this session (ADR 0032).
     *
     * Defaults to `"default"` (the built-in Default Bot) so existing rows and
     * subagents without an explicit override always belong to a valid Bot.
     */
    botId: text("bot_id").notNull().default("default"),
    /**
     * The custom Bot this child session ran as a Delegated Bot.
     *
     * `bot_id` stays the owning Bot of the parent session (ADR 0032), so a
     * Delegated Bot's transcript belongs to the Bot whose session started it.
     * This column names the specialist Bot that did the work, and it keeps
     * naming it after that Bot is deleted, so the history stays readable. It
     * cascades nothing: deleting the target Bot leaves these rows in place.
     */
    delegateBotId: text("delegate_bot_id"),
    /**
     * 会话所属的项目。
     *
     * 可空是为了兼容这张表加列之前建立的会话：它们没有项目归属，按项目过滤
     * 时不会出现在任何项目里。子会话与 fork 出来的会话继承源会话的值。
     */
    projectId: text("project_id"),
    /** Target Computer locked when this session row is created (ADR-0098). */
    computerId: text("computer_id").notNull().default("local"),
    /**
     * Which kind of session this row is.
     *
     * A `subagent` row comes from one `task` call. It is the host of that child
     * agent's transcript: it holds turns, a branch, and a status, but it never
     * enters the session list that a person sees. So a list query must name this
     * condition; a missing one does not fail, it only fills the sidebar.
     *
     * A `side` row is a Side Session: a full session whose host is a `main` row,
     * named by `parent_session_id` (ADR 0059). It stays out of the session list
     * and it becomes `main` when a person promotes it.
     */
    kind: text("kind", { enum: ["main", "subagent", "side", "automation"] })
      .notNull()
      .default("main"),
    /**
     * The Automation that owns this run session.
     *
     * Set only on `kind: "automation"` rows. Deleting the Automation soft-deletes
     * these rows; deleting one row leaves both the Automation and its siblings.
     * The index serves the folder listing and that cascade.
     */
    automationId: text("automation_id"),
    activeHeadId: text("active_head_id"),
    activeStreamId: text("active_stream_id"),
    status: text("status", {
      enum: [
        "idle",
        "running",
        "wait_review",
        "interrupted",
        "done",
        "canceled",
        "timed-out",
        "error",
      ],
    })
      .notNull()
      .default("idle"),
    /**
     * The Approval Policy of this session.
     *
     * The values match `ApprovalPolicy` in `@workspace/agent-client`. The database
     * layer does not depend on the protocol package, so the literals stay here; change both together.
     *
     * It decides only whether to ask, and who gets asked. The Sandbox still decides
     * what is possible, so it is no permission model. A run uses the stored value as it is,
     * whatever started the run.
     */
    approvalPolicy: text("approval_policy", {
      enum: ["edit", "readonly", "auto", "unrestricted"],
    })
      .notNull()
      .default("edit"),
    forkedFromSessionId: text("forked_from_session_id"),
    /**
     * 派生这行的父会话，以及父会话里派生它的那次工具调用的 id。
     *
     * 两者一起只定位「哪一次调用建了它」：同一个调用重跑时找回同一行，而不是再
     * 建一个。它不再决定这一行能不能接着跑——那由子代理名和运行器决定。`main`
     * 行两列都是 null。
     */
    parentSessionId: text("parent_session_id"),
    parentToolCallId: text("parent_tool_call_id"),
    /**
     * The name that reaches this subagent from its parent session.
     *
     * A model addresses a subagent by this name and never by the session id: it copies a
     * short name well and mistypes an id. The name is fixed when the row is written, unique
     * among the parent session's children, and never reused. A `main` row leaves it null.
     */
    subagentName: text("subagent_name"),
    /**
     * The payload the last run started with, in the shape of
     * `inbox_item.payload`.
     *
     * A deferred item wakes a session, and the process that holds the wake may
     * never have run it: a timer carries its own payload for that reason, and a
     * crash-recovery notice has nothing but this row to go on. Null for a
     * session that has not run since this column existed.
     */
    lastPayload: text("last_payload", {
      mode: "json",
    }).$type<SessionPayloadColumn | null>(),
    /**
     * 删除时刻。有值即「已删」：列表和所有读接口都当它不存在。
     *
     * 只加一列时间戳，不加布尔：判别只有一个来源（`deleted_at IS NULL`），
     * 而时间戳多带一条回收站要用的信息（ADR 0022）。
     */
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    // 会话列表按最后活动排序，不按创建时刻：列表上写的是「3 分钟前」，
    // 顺序和读数必须同源，否则顶部是「2 天前」、底部是「3 分钟前」。
    index("idx_session_kind_updated").on(table.kind, table.updatedAt),
    // 按项目列会话的热路径：先按项目收窄，再按 kind 排除子 agent，最后排序。
    index("idx_session_project_kind_updated").on(
      table.projectId,
      table.kind,
      table.updatedAt
    ),
    index("idx_session_bot_kind_updated").on(
      table.botId,
      table.kind,
      table.updatedAt
    ),
    index("idx_session_computer").on(table.computerId),
    // Deleting a Bot must find the child sessions that ran it, not only the
    // sessions it owns.
    index("idx_session_delegate_bot").on(table.delegateBotId),
    // The Side Session switcher lists one host's Side Sessions in reverse
    // activity order, so the host, the kind, and the order are one key.
    index("idx_session_parent_kind_updated").on(
      table.parentSessionId,
      table.kind,
      table.updatedAt
    ),
    uniqueIndex("idx_session_parent_tool_call").on(
      table.parentSessionId,
      table.parentToolCallId
    ),
    // A folder lists the run sessions of one Automation newest first, and
    // deleting an Automation finds all of them.
    index("idx_session_automation_updated").on(
      table.automationId,
      table.updatedAt
    ),
    // Two rows under one parent never share a name, so a name that once meant one
    // subagent never comes to mean another. SQLite lets every null through, which is
    // what a `main` row and a row written before this column existed both carry.
    uniqueIndex("idx_session_parent_subagent_name").on(
      table.parentSessionId,
      table.subagentName
    ),
  ]
);

export type SessionModel = InferSelectModel<typeof session_table>;
export type SessionInsertModel = InferInsertModel<typeof session_table>;
export type SessionStatus = SessionModel["status"];

export const turn_table = sqliteTable(
  "turn",
  {
    /**
     * 物理行 id。
     *
     * 只用于存储：自增主键让聚簇索引按插入顺序增长，二级索引也比 UUID 主键小。
     * SQLite 用 `INTEGER PRIMARY KEY`；换 MySQL 时同一位置用
     * `BIGINT AUTO_INCREMENT`。领域身份是 `turnId`；它只在会话内唯一，fork
     * 复制时保持不变。不要把 `rowId` 放进 `AgentTurn`、事件或客户端协议。
     */
    rowId: integer("id").primaryKey({ autoIncrement: true }),
    /**
     * turn 的业务 id。
     *
     * 会话内唯一。fork 复制 branch 时原样保留，因此内容里的引用
     * （`parentId`、`CompactionRecord.retainedFromTurnId`）不需要重写。
     */
    turnId: text("turn_id").notNull(),
    /** 所属会话。每个 turn 必须属于一个会话。 */
    sessionId: text("session_id").notNull(),
    type: text("type").notNull(),
    metadata: text("metadata", { mode: "json" }),
    parentId: text("parent_id"),
    status: text("status", {
      enum: [
        "streaming",
        "done",
        "wait_review",
        "interrupted",
        "aborted",
        "error",
      ],
    })
      .notNull()
      .default("done"),
    /**
     * turn 级可变字段，不属于任何 step。
     *
     * 包含 `usage`、`performance`、`finishReason`、`rawFinishReason`、
     * `providerMetadata`、`error` 和 `abortReason`。做成 JSON 而不是逐列，
     * 是因为这些字段只被整体读回 `AgentTurn`，没有按列查询的需求。
     */
    detail: text("detail", { mode: "json" }),
    /**
     * The run that opened this turn, when a run did.
     *
     * It is a projection of the turn's events, kept as a column so a reader can
     * tell which run a turn belongs to without reading the events.
     */
    runId: text("run_id"),
    /**
     * The lightweight index of one turn for the first screen of a transcript.
     *
     * Its shape mirrors `TurnSummary` in `@workspace/agent-client`; change both together.
     */
    summary: text("summary", { mode: "json" }).$type<{
      stepCount: number;
      hasChain: boolean;
      toolCount: number;
      failedToolCount: number;
      awaitingApprovalCount: number;
      changedFiles: string[];
      textPartCount: number;
      chainPartCount: number;
      startedSubagentIds: string[];
      startedJobIds: string[];
      deliverables?: {
        deliverableId: string;
        key: string;
        revisionNumber: number;
        title: string;
        kind:
          | "image"
          | "audio"
          | "video"
          | "document"
          | "spreadsheet"
          | "presentation"
          | "code"
          | "bundle"
          | "file";
        thumbPath?: string;
      }[];
      artifacts?: {
        artifactId?: string;
        deliverableId?: string;
        key: string;
        revisionNumber: number;
        title: string;
        kind: string;
        thumbPath?: string;
      }[];
    }>(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    // 业务身份只在会话内唯一；写入和按 id 读取都以这个唯一键定位。
    uniqueIndex("idx_turn_session_turn").on(table.sessionId, table.turnId),
    index("idx_turn_session_parent").on(table.sessionId, table.parentId),
  ]
);

export type TurnModel = InferSelectModel<typeof turn_table>;
export type TurnInsertModel = InferInsertModel<typeof turn_table>;

/**
 * The append-only record of one session.
 *
 * One row is one fact. `turn` is a read model over the three rebuilding types,
 * and a step exists only here. `seq` is allocated inside the write transaction
 * and is unique per session; `at` is when the fact happened, and the two clocks
 * are never mixed. `type` stays a string: a writer this build does not know
 * writes its fact, and a reader skips it rather than failing.
 *
 * `turnId` / `stepId` / `runId` / `stepSeq` are projections of the payload, kept
 * so a reader can page. The body stays in `payload`.
 */
export const session_event_table = sqliteTable(
  "session_event",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sessionId: text("session_id").notNull(),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    v: integer("v").notNull(),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    turnId: text("turn_id"),
    stepId: text("step_id"),
    runId: text("run_id"),
    stepSeq: integer("step_seq"),
    payload: text("payload", { mode: "json" }).notNull(),
  },
  (table) => [
    uniqueIndex("idx_event_seq").on(table.sessionId, table.seq),
    index("idx_event_page")
      .on(table.sessionId, table.turnId, table.stepSeq)
      .where(sql`type = 'step.settle'`),
  ]
);

export type SessionEventModel = InferSelectModel<typeof session_event_table>;
export type SessionEventInsertModel = InferInsertModel<
  typeof session_event_table
>;

/**
 * 会话的收件箱：已经到达、还没进入模型循环的东西。
 *
 * `kind` 说明这一行是什么：用户消息、后台任务结算后的完成通知，或者定时器
 * 到点后调度器投的待办项。
 * `deliver-at` 是它最早能交进去的边界：`step-boundary` 表示正在跑的回合可以在下
 * 一个模型步领走它，`run-boundary` 表示要等下一次运行。领取成功就删除这一行，
 * 内容随后写进 `turn` / `step`。
 *
 * `seq` 自增，保证 FIFO；`(session_id, dedupe_key)` 唯一，客户端重试不会重复
 * 入队。`content` 存完整的 `AgentUserTurn`，`payload` 存起跑所需的宿主配置。
 */
export const inbox_item_table = sqliteTable(
  "inbox_item",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    id: text("id")
      .notNull()
      .unique()
      .$defaultFn(() => randomUUID()),
    sessionId: text("session_id").notNull(),
    // `job-notice` / `timer` / `subagent-settled` / `automation` follow the
    // constants of @workspace/agent-client; this layer keeps the literals.
    kind: text("kind", {
      enum: [
        "user-message",
        "job-notice",
        "timer",
        "subagent-settled",
        "automation",
      ],
    })
      .notNull()
      .default("user-message"),
    dedupeKey: text("dedupe_key").notNull(),
    deliverAt: text("deliver_at", {
      enum: ["step-boundary", "run-boundary"],
    }).notNull(),
    content: text("content", { mode: "json" }).notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex("idx_inbox_session_dedupe").on(
      table.sessionId,
      table.dedupeKey
    ),
    index("idx_inbox_session_delivery_seq").on(
      table.sessionId,
      table.deliverAt,
      table.seq
    ),
  ]
);

export type InboxItemModel = InferSelectModel<typeof inbox_item_table>;
export type InboxItemInsertModel = InferInsertModel<typeof inbox_item_table>;

/**
 * 会话的定时器：到点之后往收件箱写一条待办项，会话因此可能被唤醒。
 *
 * The table holds **pending** one-shot follow-ups only. When one is due, the
 * scheduler writes its inbox row and deletes the row in one transaction. So there
 * is no state column: a row exists while a firing is still to come. Recurring work
 * is not a timer; it is an Automation (ADR 0031).
 *
 * `payload` 和 `inbox_item.payload` 同形（`model` / `modelEffort` /
 * `projectId`）：进程重启之后内存里没有模型配置，到点那次运行只能靠这份快照。
 * `(session_id, tool_call_id)` 唯一，重试同一步不会排两个定时器。
 */
export const timer_table = sqliteTable(
  "timer",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    sessionId: text("session_id").notNull(),
    /** 设定它的那次工具调用；同一个调用重试时挡住重复的定时器。 */
    toolCallId: text("tool_call_id").notNull(),
    /** 模型写下的「为什么要醒」，到点原样带回去。 */
    note: text("note").notNull(),
    dueAt: integer("due_at", { mode: "timestamp_ms" }).notNull(),
    payload: text("payload", { mode: "json" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex("idx_timer_session_tool_call").on(
      table.sessionId,
      table.toolCallId
    ),
    // 扫描热路径：按到期时刻取。
    index("idx_timer_due").on(table.dueAt),
    // 每会话的上限检查与列表。
    index("idx_timer_session_due").on(table.sessionId, table.dueAt),
  ]
);

export type TimerModel = InferSelectModel<typeof timer_table>;
export type TimerInsertModel = InferInsertModel<typeof timer_table>;

/**
 * Outbox records for settled non-subagent Runs that need the Operator (ADR-0019, ADR-0094).
 *
 * Each row points at the Run and settled turn without copying the reply text.
 * `(session_id, run_id)` is unique so a resumed `wait_review` turn that reuses
 * `turn_id` can still record its next delivery. `kind` aligns with
 * `OUTBOX_DELIVERY_KINDS` in `@workspace/shared/ws-protocol`.
 */
export const outbox_item_table = sqliteTable(
  "outbox_item",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    sessionId: text("session_id").notNull(),
    /** Run id that settled; null only on legacy rows created before migration 0044. */
    runId: text("run_id"),
    /** Settled turn id, or null when an early error stopped the Run before a turn existed. */
    turnId: text("turn_id"),
    /** Delivery kind; aligns with `OUTBOX_DELIVERY_KINDS` in `@workspace/shared/ws-protocol`. */
    kind: text("kind", {
      enum: ["done", "wait_review", "interrupted", "error"],
    })
      .notNull()
      .default("done"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    /** Receipt stamped after the desktop confirms the system notification showed. */
    deliveredAt: integer("delivered_at", { mode: "timestamp_ms" }),
    /** Time the server stopped trying to deliver this row. */
    expiredAt: integer("expired_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("idx_outbox_session_run").on(table.sessionId, table.runId),
    index("idx_outbox_pending").on(table.deliveredAt, table.createdAt),
    index("idx_outbox_created").on(table.createdAt),
  ]
);

export type OutboxItemModel = InferSelectModel<typeof outbox_item_table>;
export type OutboxItemInsertModel = InferInsertModel<typeof outbox_item_table>;

export const dict_table = sqliteTable("dict", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  content: text("content", { mode: "json" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

export type DictModel = InferSelectModel<typeof dict_table>;
export type DictInsertModel = InferInsertModel<typeof dict_table>;

/**
 * Normalized Allow Rules across session, Project, and Bot scopes (ADR 0089 §6.2).
 *
 * `server_identity` is nullable: new MCP Allow Rules bind `host:<serverId>`,
 * `install:<installId>:<serverKey>`, or `repo:<canonicalId>:<serverKey>`, while
 * legacy `NULL` MCP rows match `host` origin only. `transport_digest` pins the
 * `(transport.type, url | command)` identity so offline changes cannot reuse a
 * stale rule even outside `McpHost.reconcile`.
 */
export const allow_rule_table = sqliteTable(
  "allow_rule",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    /** Aligns with `AllowRuleScope` in `@workspace/agent-client`. */
    scope: text("scope", {
      enum: ["session", "project", "bot"],
    }).notNull(),
    scopeId: text("scope_id").notNull(),
    /** Aligns with `AllowRule["kind"]` in `@workspace/agent-client`. */
    kind: text("kind", {
      enum: ["command", "mcp", "path", "host", "tool"],
    }).notNull(),
    ruleKey: text("rule_key").notNull(),
    /** Nullable MCP server identity (`host:<id>`, `install:<installId>:<serverKey>`, `repo:<canonicalId>:<serverKey>`). */
    serverIdentity: text("server_identity"),
    /** Optional deterministic digest of `(transport.type, url | command)` for MCP Allow Rules. */
    transportDigest: text("transport_digest"),
    /** Computer identity bound on command/path Allow Rules so Bot approvals never cross Computers (ADR-0098). */
    computerId: text("computer_id"),
    /** Serialized `AllowRule` JSON payload. */
    ruleJson: text("rule_json", { mode: "json" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex("idx_allow_rule_scope_key").on(
      table.scope,
      table.scopeId,
      table.ruleKey
    ),
    index("idx_allow_rule_scope_created").on(
      table.scope,
      table.scopeId,
      table.createdAt
    ),
    index("idx_allow_rule_server_identity").on(table.serverIdentity),
    index("idx_allow_rule_kind_identity").on(table.kind, table.serverIdentity),
    index("idx_allow_rule_computer").on(table.computerId),
  ]
);

export type AllowRuleRowModel = InferSelectModel<typeof allow_rule_table>;
export type AllowRuleRowInsertModel = InferInsertModel<typeof allow_rule_table>;

/**
 * MCP Authorization credentials scoped by server, Capability Scope, and resource URL.
 *
 * One row per kind (`tokens`, `client`, `verifier`). `generation` increments in SQL on
 * every write so late invalidations cannot erase a concurrently refreshed token.
 */
export const mcp_credential_table = sqliteTable(
  "mcp_credential",
  {
    serverId: text("server_id").notNull(),
    /** Aligns with `CapabilityScope` (`operator`, `bot`, `project`). */
    scope: text("scope", {
      enum: ["operator", "bot", "project"],
    })
      .notNull()
      .default("operator"),
    scopeId: text("scope_id").notNull().default("operator"),
    /** Canonical remote URL so different endpoints never overwrite stored tokens. */
    resourceKey: text("resource_key").notNull().default(""),
    kind: text("kind").notNull(),
    generation: integer("generation").notNull().default(0),
    content: text("content", { mode: "json" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    primaryKey({
      columns: [
        table.serverId,
        table.scope,
        table.scopeId,
        table.resourceKey,
        table.kind,
      ],
    }),
    index("idx_mcp_credential_scope").on(table.scope, table.scopeId),
  ]
);

export type McpCredentialModel = InferSelectModel<typeof mcp_credential_table>;
export type McpCredentialInsertModel = InferInsertModel<
  typeof mcp_credential_table
>;

/**
 * The Operator: the one person who uses this machine.
 *
 * Better Auth owns the columns; the table keeps the name this repository already
 * used. There is one row and its id is the literal `operator`, so a Access Token
 * always resolves to the same subject. `email` is a placeholder, not a mailbox:
 * Better Auth requires one and this product has no password or mail flow.
 */
export const auth_user_table = sqliteTable("auth_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" })
    .notNull()
    .default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

export type AuthUserModel = InferSelectModel<typeof auth_user_table>;

/**
 * A Better Auth session row.
 *
 * This product authenticates with Access Tokens only, so no browser writes here.
 * The table stays because Better Auth requires the model and mocks a session for
 * every API key; see `enableSessionForAPIKeys` in `packages/server/src/auth.ts`.
 */
export const auth_session_table = sqliteTable(
  "auth_session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => auth_user_table.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("idx_auth_session_token").on(table.token),
    index("idx_auth_session_user").on(table.userId),
  ]
);

export type AuthSessionModel = InferSelectModel<typeof auth_session_table>;

/**
 * A Better Auth account row.
 *
 * Always empty: this product has no OAuth sign-in and no password. Better Auth
 * requires the model to exist, so the table is created and never written.
 */
export const auth_account_table = sqliteTable(
  "auth_account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => auth_user_table.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", {
      mode: "timestamp_ms",
    }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", {
      mode: "timestamp_ms",
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("idx_auth_account_user").on(table.userId)]
);

export type AuthAccountModel = InferSelectModel<typeof auth_account_table>;

/**
 * A Better Auth verification row.
 *
 * Always empty: no email verification, no password reset, no one-time token.
 */
export const auth_verification_table = sqliteTable(
  "auth_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [index("idx_auth_verification_identifier").on(table.identifier)]
);

export type AuthVerificationModel = InferSelectModel<
  typeof auth_verification_table
>;

/**
 * One Access Token, one device.
 *
 * `key` holds the SHA-256 of the token, never the token itself, so a copy of the
 * database file cannot be traded for a session. `start` keeps the first six
 * characters in clear so the owner can tell devices apart in a list.
 */
export const auth_api_key_table = sqliteTable(
  "auth_api_key",
  {
    id: text("id").primaryKey(),
    configId: text("config_id").notNull().default("default"),
    name: text("name"),
    start: text("start"),
    referenceId: text("reference_id").notNull(),
    prefix: text("prefix"),
    key: text("key").notNull(),
    refillInterval: integer("refill_interval"),
    refillAmount: integer("refill_amount"),
    lastRefillAt: integer("last_refill_at", { mode: "timestamp_ms" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    rateLimitEnabled: integer("rate_limit_enabled", { mode: "boolean" })
      .notNull()
      .default(false),
    rateLimitTimeWindow: integer("rate_limit_time_window")
      .notNull()
      .default(86_400_000),
    rateLimitMax: integer("rate_limit_max").notNull().default(10),
    requestCount: integer("request_count").notNull().default(0),
    remaining: integer("remaining"),
    lastRequest: integer("last_request", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    permissions: text("permissions"),
    metadata: text("metadata"),
  },
  (table) => [
    index("idx_auth_api_key_reference").on(table.referenceId),
    index("idx_auth_api_key_key").on(table.key),
  ]
);

export type AuthApiKeyModel = InferSelectModel<typeof auth_api_key_table>;

/**
 * Per-session Memory Snapshot freeze state and Dreaming turn watermark.
 *
 * The Memory Adapter owns the content inside `snapshot_text`; the host keeps
 * only the frozen priority-110 tail block, its per-scope token shares, the
 * upstream prefix digest, and the highest settled turn sequence processed by
 * Dreaming. Forked and promoted sessions initialize `dreamed_until_turn_seq`
 * to their fork point so parent turns are never re-processed.
 */
export const session_memory_state_table = sqliteTable("session_memory_state", {
  sessionId: text("session_id").primaryKey(),
  snapshotText: text("snapshot_text"),
  snapshotBreakdown: text("snapshot_breakdown", {
    mode: "json",
  }).$type<{
    operatorTokens: number;
    botTokens: number;
    projectTokens: number;
  } | null>(),
  snapshotPrefixDigest: text("snapshot_prefix_digest"),
  snapshotFrozenAt: integer("snapshot_frozen_at", { mode: "timestamp_ms" }),
  snapshotLastUsedAt: integer("snapshot_last_used_at", {
    mode: "timestamp_ms",
  }),
  dreamedUntilTurnSeq: integer("dreamed_until_turn_seq").notNull().default(0),
  memoryEnabled: integer("memory_enabled", { mode: "boolean" })
    .notNull()
    .default(true),
});

export type SessionMemoryStateModel = InferSelectModel<
  typeof session_memory_state_table
>;
export type SessionMemoryStateInsertModel = InferInsertModel<
  typeof session_memory_state_table
>;

/**
 * Audit record for one background or manual Dreaming run.
 *
 * The shapes of `scope`, `trigger`, `status`, `changed_files`, and `usage`
 * align with `@workspace/agent-client` (`memory.ts`); this package does not
 * depend on the protocol package, so the literals stay here. Change both
 * together.
 */
export const memory_dream_run_table = sqliteTable(
  "memory_dream_run",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    scope: text("scope", {
      enum: ["operator", "bot", "project", "batch"],
    }).notNull(),
    scopeId: text("scope_id").notNull(),
    trigger: text("trigger", {
      enum: ["idle", "pre_compact", "manual"],
    }).notNull(),
    status: text("status", {
      enum: ["running", "done", "skipped", "failed"],
    })
      .notNull()
      .default("running"),
    sessionIds: text("session_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    changedFiles: text("changed_files", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    modelProviderId: text("model_provider_id"),
    modelId: text("model_id"),
    usage: text("usage", {
      mode: "json",
    }).$type<{
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    } | null>(),
    summary: text("summary"),
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }).notNull(),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("idx_memory_dream_run_scope_started").on(
      table.scope,
      table.scopeId,
      table.startedAt
    ),
    index("idx_memory_dream_run_started").on(table.startedAt),
  ]
);

export type MemoryDreamRunModel = InferSelectModel<
  typeof memory_dream_run_table
>;
export type MemoryDreamRunInsertModel = InferInsertModel<
  typeof memory_dream_run_table
>;

/**
 * One settled turn of a main Session, as the recall index keeps it.
 *
 * The Session Event Log is the source of truth. This row is the search surface:
 * every field a query filters on is a real column with a real index, so a read,
 * a session delete, or the Fork de-duplication never scans the whole history.
 * `text` is the bounded excerpt the index holds, and `transcript_fts` indexes it
 * with external content, so the words are stored once.
 */
export const transcript_turn_table = sqliteTable(
  "transcript_turn",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** The Bot that owns the Session. */
    botId: text("bot_id").notNull(),
    sessionId: text("session_id").notNull(),
    /** The Turn id; a Fork copies it. */
    turnId: text("turn_id").notNull(),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    settledAt: integer("settled_at", { mode: "timestamp_ms" }).notNull(),
    /** The recall text: the Turn's text parts, cut to a bounded excerpt. */
    text: text("text").notNull(),
  },
  (table) => [
    // One row per Turn of one Session, so indexing one Turn twice is a no-op.
    uniqueIndex("idx_transcript_turn_session_turn").on(
      table.sessionId,
      table.turnId
    ),
    // A Fork copies the Turn id; a search keeps the earliest Session of the copies.
    index("idx_transcript_turn_bot_turn").on(table.botId, table.turnId),
    // Read one Session's turns in order, and drop them with the Session.
    index("idx_transcript_turn_session_settled").on(
      table.sessionId,
      table.settledAt
    ),
    // The LIKE fallback walks one Bot's turns from the newest.
    index("idx_transcript_turn_bot_settled").on(table.botId, table.settledAt),
  ]
);

export type TranscriptTurnModel = InferSelectModel<
  typeof transcript_turn_table
>;
export type TranscriptTurnInsertModel = InferInsertModel<
  typeof transcript_turn_table
>;

/** Aligns with `ArtifactFileEntry` in `@workspace/agent-client`. */
export type ArtifactFileColumn = {
  relativePath: string;
  sha256: string;
  bytes: number;
  mediaType: string;
  width?: number;
  height?: number;
  blobOwnerSessionId?: string;
};

/**
 * One versioned deliverable presented in a session (ADR 0068).
 *
 * Ownership stays on `session_id`; `bot_id` is stored beside it so the Bot
 * portfolio view queries all sessions owned by a Bot without scanning turns.
 */
export const artifact_table = sqliteTable(
  "artifact",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    sessionId: text("session_id").notNull(),
    botId: text("bot_id").notNull().default("default"),
    key: text("key").notNull(),
    title: text("title").notNull(),
    kind: text("kind").notNull(),
    latestRevision: integer("latest_revision").notNull().default(1),
    archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex("idx_artifact_session_key")
      .on(table.sessionId, table.key)
      .where(sql`deleted_at IS NULL`),
    index("idx_artifact_session_updated").on(
      table.sessionId,
      table.deletedAt,
      table.updatedAt
    ),
    index("idx_artifact_bot_updated").on(
      table.botId,
      table.deletedAt,
      table.updatedAt
    ),
  ]
);

export type ArtifactModel = InferSelectModel<typeof artifact_table>;
export type ArtifactInsertModel = InferInsertModel<typeof artifact_table>;

/**
 * One numbered immutable snapshot (`v1`, `v2`, ...) of an Artifact (ADR 0068).
 *
 * `blob_owner_session_id` names the session directory holding the content-addressed
 * digest files so Subagent adoption and Fork inheritance reuse objects zero-copy.
 */
export const artifact_revision_table = sqliteTable(
  "artifact_revision",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    artifactId: text("artifact_id").notNull(),
    sessionId: text("session_id").notNull(),
    revisionNumber: integer("revision_number").notNull(),
    turnId: text("turn_id"),
    stepId: text("step_id"),
    toolCallId: text("tool_call_id"),
    description: text("description"),
    entryPath: text("entry_path"),
    sourcePath: text("source_path"),
    totalBytes: integer("total_bytes").notNull(),
    fileCount: integer("file_count").notNull(),
    files: text("files", { mode: "json" })
      .$type<ArtifactFileColumn[]>()
      .notNull(),
    blobOwnerSessionId: text("blob_owner_session_id").notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex("idx_artifact_revision_number").on(
      table.artifactId,
      table.revisionNumber
    ),
    uniqueIndex("idx_artifact_revision_tool_call")
      .on(table.sessionId, table.toolCallId)
      .where(sql`tool_call_id IS NOT NULL`),
    index("idx_artifact_revision_session").on(
      table.sessionId,
      table.deletedAt,
      table.createdAt
    ),
  ]
);

export type ArtifactRevisionModel = InferSelectModel<
  typeof artifact_revision_table
>;
export type ArtifactRevisionInsertModel = InferInsertModel<
  typeof artifact_revision_table
>;

/** Kernel Deliverable alias backed by the existing `artifact` table (zero SQL migration). */
export const deliverable_table = artifact_table;
export const deliverable_revision_table = artifact_revision_table;
export type DeliverableModel = ArtifactModel;
export type DeliverableRevisionModel = ArtifactRevisionModel;
export type DeliverableFileColumn = ArtifactFileColumn;

/**
 * One source Artifact id that a Fork inherited, and the Fork's own Artifact id.
 *
 * A Fork records one row per ancestor Artifact id it can inherit. A read of an
 * inherited turn replaces the source id with `artifact_id`; the revision number
 * stays the same because a Fork copies the revision numbers it inherits.
 */
export const artifact_fork_reference_table = sqliteTable(
  "artifact_fork_reference",
  {
    sessionId: text("session_id").notNull(),
    sourceArtifactId: text("source_artifact_id").notNull(),
    artifactId: text("artifact_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.sourceArtifactId] }),
    index("idx_artifact_fork_reference_artifact").on(
      table.sessionId,
      table.artifactId
    ),
  ]
);

/** Kernel Deliverable fork reference alias backed by `artifact_fork_reference`. */
export const deliverable_fork_reference_table = artifact_fork_reference_table;

/** Aligns with `ArtifactSource` in `@workspace/shared/plugin`. */
export type PluginArtifactSourceColumn = {
  kind: "local" | "registry" | "git";
  locator: string;
  registryNamespace?: string;
  distribution?: string;
};

/** Aligns with `ResolvedPin` in `@workspace/shared/plugin`. */
export type PluginResolvedPinColumn = {
  version?: string;
  commitSha?: string;
  treeSha?: string;
  integrity?: string;
};

/**
 * Host-managed ledger for one installed Plugin or standalone Registry Item (ADR 0089).
 *
 * Metadata stays in SQLite while package files live in immutable Install Revisions
 * (`~/.aify-zero/plugins/<installId>/<revision>/`) or `local_path`, and runtime
 * state lives in `~/.aify-zero/plugin-data/<installId>/` (`${PLUGIN_DATA}`).
 * Literal enums and JSON shapes align with `InstallRecord` in `@workspace/shared/plugin`.
 */
export const plugin_install_record_table = sqliteTable(
  "plugin_install_record",
  {
    installId: text("install_id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    canonicalId: text("canonical_id").notNull(),
    kind: text("kind", {
      enum: ["plugin", "skill", "mcp-server", "theme"],
    }).notNull(),
    format: text("format", {
      enum: ["aify-native", "agent-plugins", "standalone"],
    }).notNull(),
    sourceJson: text("source_json", { mode: "json" })
      .$type<PluginArtifactSourceColumn>()
      .notNull(),
    previousSourceJson: text("previous_source_json", {
      mode: "json",
    }).$type<PluginArtifactSourceColumn>(),
    pinJson: text("pin_json", { mode: "json" })
      .$type<PluginResolvedPinColumn>()
      .notNull(),
    previousPinJson: text("previous_pin_json", {
      mode: "json",
    }).$type<PluginResolvedPinColumn>(),
    activeRevision: text("active_revision").notNull(),
    previousRevision: text("previous_revision"),
    installMode: text("install_mode", {
      enum: ["managed-copy", "local-link"],
    }).notNull(),
    localPath: text("local_path"),
    runtimeName: text("runtime_name"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    defaultForAllBots: integer("default_for_all_bots", { mode: "boolean" })
      .notNull()
      .default(true),
    disabledComponentsJson: text("disabled_components_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    installedBy: text("installed_by", {
      enum: ["operator", "dependency"],
    })
      .notNull()
      .default("operator"),
    dependentsJson: text("dependents_json", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    status: text("status", {
      enum: ["active", "quarantined", "broken"],
    })
      .notNull()
      .default("active"),
    errorSummary: text("error_summary"),
    installedAt: integer("installed_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex("idx_plugin_install_canonical").on(table.canonicalId),
    index("idx_plugin_install_enabled_status").on(table.enabled, table.status),
  ]
);

export type PluginInstallRecordModel = InferSelectModel<
  typeof plugin_install_record_table
>;
export type PluginInstallRecordInsertModel = InferInsertModel<
  typeof plugin_install_record_table
>;

/** Aligns with `RegistrySourceConfig` in `@workspace/shared/plugin`. */
export type PluginRegistrySourceConfigColumn = {
  skillMode?: "well-known" | "github" | "skills-sh";
  directMode?: "git" | "local";
  branch?: string;
  subpath?: string;
  cacheTtlMs?: number;
};

/**
 * Host-managed Registry configurations and built-in preset enablement overrides (ADR 0089).
 *
 * Built-in presets (`@skills`, `@mcp`, `@official`) persist enablement overrides here and
 * cannot be deleted or redirected. `auth_headers_json` stores placeholder templates only
 * (`${ENV_VAR}` or `${secret.<key>}`); plaintext credentials never enter SQLite or URLs.
 * Literal enums and JSON shapes align with `RegistrySourceRecord` in `@workspace/shared/plugin`.
 */
export const plugin_registry_source_table = sqliteTable(
  "plugin_registry_source",
  {
    sourceId: text("source_id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    namespace: text("namespace").notNull(),
    displayName: text("display_name").notNull(),
    adapterKind: text("adapter_kind", {
      enum: ["aify-json", "mcp-registry", "skill-source", "direct-source"],
    }).notNull(),
    url: text("url").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    builtinPreset: integer("builtin_preset", { mode: "boolean" })
      .notNull()
      .default(false),
    authHeadersJson: text("auth_headers_json", { mode: "json" })
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'`),
    configJson: text("config_json", { mode: "json" })
      .$type<PluginRegistrySourceConfigColumn>()
      .notNull()
      .default(sql`'{}'`),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex("idx_plugin_registry_source_namespace").on(table.namespace),
    index("idx_plugin_registry_source_enabled_kind").on(
      table.enabled,
      table.adapterKind
    ),
  ]
);

export type PluginRegistrySourceModel = InferSelectModel<
  typeof plugin_registry_source_table
>;
export type PluginRegistrySourceInsertModel = InferInsertModel<
  typeof plugin_registry_source_table
>;

/**
 * Non-secret host configuration values for Plugins and standalone Registry Items
 * across the three Capability Scopes (`operator`, `bot`, `project`) (ADR 0089).
 */
export const plugin_config_table = sqliteTable(
  "plugin_config",
  {
    scope: text("scope", {
      enum: ["operator", "bot", "project"],
    }).notNull(),
    scopeId: text("scope_id").notNull(),
    canonicalId: text("canonical_id").notNull(),
    key: text("key").notNull(),
    valueJson: text("value_json", { mode: "json" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    primaryKey({
      columns: [table.scope, table.scopeId, table.canonicalId, table.key],
    }),
    index("idx_plugin_config_scope").on(table.scope, table.scopeId),
    index("idx_plugin_config_canonical").on(table.canonicalId),
  ]
);

export type PluginConfigModel = InferSelectModel<typeof plugin_config_table>;
export type PluginConfigInsertModel = InferInsertModel<
  typeof plugin_config_table
>;

/**
 * Host-encrypted Managed Secrets or allowlisted local environment variable
 * bindings for Plugins and standalone Registry Items (ADR 0089).
 *
 * Encrypted rows use AES-256-GCM with a random per-row IV and GCM AAD bound to
 * `(scope, scopeId, canonicalId, key)` so ciphertext cannot be replayed across
 * scopes or plugins.
 */
export const plugin_managed_secret_table = sqliteTable(
  "plugin_managed_secret",
  {
    scope: text("scope", {
      enum: ["operator", "bot", "project"],
    }).notNull(),
    scopeId: text("scope_id").notNull(),
    canonicalId: text("canonical_id").notNull(),
    key: text("key").notNull(),
    mode: text("mode", { enum: ["encrypted", "env"] }).notNull(),
    ciphertextBlob: blob("ciphertext_blob", { mode: "buffer" }),
    ivBlob: blob("iv_blob", { mode: "buffer" }),
    authTagBlob: blob("auth_tag_blob", { mode: "buffer" }),
    envVarName: text("env_var_name"),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    primaryKey({
      columns: [table.scope, table.scopeId, table.canonicalId, table.key],
    }),
    index("idx_plugin_managed_secret_scope").on(table.scope, table.scopeId),
    index("idx_plugin_managed_secret_canonical").on(table.canonicalId),
  ]
);

export type PluginManagedSecretModel = InferSelectModel<
  typeof plugin_managed_secret_table
>;
export type PluginManagedSecretInsertModel = InferInsertModel<
  typeof plugin_managed_secret_table
>;

/**
 * Explicit Operator confirmation allowing a lower Capability Scope to continue
 * inheriting higher-scope Managed Secrets after overriding a `format: "url"` field.
 *
 * Bound to `url_fingerprint` so a later URL change trips the circuit breaker again.
 */
export const plugin_url_secret_ack_table = sqliteTable(
  "plugin_url_secret_ack",
  {
    scope: text("scope", {
      enum: ["operator", "bot", "project"],
    }).notNull(),
    scopeId: text("scope_id").notNull(),
    canonicalId: text("canonical_id").notNull(),
    urlFingerprint: text("url_fingerprint").notNull(),
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    primaryKey({
      columns: [table.scope, table.scopeId, table.canonicalId],
    }),
    index("idx_plugin_url_secret_ack_scope").on(table.scope, table.scopeId),
    index("idx_plugin_url_secret_ack_canonical").on(table.canonicalId),
  ]
);

export type PluginUrlSecretAckModel = InferSelectModel<
  typeof plugin_url_secret_ack_table
>;
export type PluginUrlSecretAckInsertModel = InferInsertModel<
  typeof plugin_url_secret_ack_table
>;

/**
 * Local Workspace Trust state and `dir-sha256` fingerprint for repository-declared
 * capabilities under one Project's `primaryDir` (ADR 0089).
 */
export const workspace_trust_table = sqliteTable(
  "workspace_trust",
  {
    primaryDir: text("primary_dir").primaryKey(),
    state: text("state", {
      enum: ["untrusted", "trusted", "safe-mode"],
    })
      .notNull()
      .default("untrusted"),
    fingerprint: text("fingerprint"),
    reviewedSummaryJson: text("reviewed_summary_json", { mode: "json" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [index("idx_workspace_trust_state").on(table.state)]
);

export type WorkspaceTrustModel = InferSelectModel<
  typeof workspace_trust_table
>;
export type WorkspaceTrustInsertModel = InferInsertModel<
  typeof workspace_trust_table
>;

/**
 * Derived SQLite execution span index for Trace View and AI self-analysis (ADR 0096).
 *
 * The Session Event Log remains the sole source of truth. Every row here is
 * rebuildable from `trace.span` events and keeps large payloads out of SQLite.
 */
export const trace_span_table = sqliteTable(
  "trace_span",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    spanId: text("span_id").notNull(),
    traceId: text("trace_id").notNull(),
    parentSpanId: text("parent_span_id"),
    sessionId: text("session_id").notNull(),
    rootSessionId: text("root_session_id").notNull(),
    runId: text("run_id"),
    turnId: text("turn_id"),
    stepId: text("step_id"),
    stepSeq: integer("step_seq"),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    actionCategory: text("action_category"),
    status: text("status").notNull(),
    entityKind: text("entity_kind"),
    entityId: text("entity_id"),
    startedAt: integer("started_at").notNull(),
    endedAt: integer("ended_at").notNull(),
    durationMs: integer("duration_ms").notNull(),
    ttftMs: integer("ttft_ms"),
    tpotMs: real("tpot_ms"),
    waitMs: integer("wait_ms").notNull().default(0),
    providerId: text("provider_id"),
    modelId: text("model_id"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    totalTokens: integer("total_tokens").notNull().default(0),
    contextTokens: integer("context_tokens"),
    requestDigest: text("request_digest"),
    requestSummary: text("request_summary", { mode: "json" }).$type<{
      messageCount: number;
      sectionCount: number;
      toolCount: number;
      compactionEpoch?: string;
    }>(),
    attrs: text("attrs", { mode: "json" }).$type<
      Record<string, string | number | boolean | null>
    >(),
    inputBytes: integer("input_bytes"),
    outputBytes: integer("output_bytes"),
    summary: text("summary"),
    errorCode: text("error_code"),
    errorText: text("error_text"),
    eventSeq: integer("event_seq").notNull(),
    refEventSeq: integer("ref_event_seq"),
  },
  (table) => [
    uniqueIndex("idx_trace_span_session_span").on(
      table.sessionId,
      table.spanId
    ),
    index("idx_trace_span_session_time").on(table.sessionId, table.startedAt),
    index("idx_trace_span_root_time").on(table.rootSessionId, table.startedAt),
    index("idx_trace_span_session_turn").on(
      table.sessionId,
      table.turnId,
      table.startedAt
    ),
    index("idx_trace_span_session_entity").on(
      table.sessionId,
      table.entityKind,
      table.entityId
    ),
    index("idx_trace_span_parent").on(table.parentSpanId),
    index("idx_trace_span_session_kind_dur").on(
      table.sessionId,
      table.kind,
      table.durationMs
    ),
    index("idx_trace_span_root_name_time").on(
      table.rootSessionId,
      table.name,
      table.startedAt
    ),
    index("idx_trace_span_session_status").on(table.sessionId, table.status),
  ]
);

export type TraceSpanModel = InferSelectModel<typeof trace_span_table>;
export type TraceSpanInsertModel = InferInsertModel<typeof trace_span_table>;

/**
 * Derived SQLite objective step-facet index for read-time View Projection (ADR 0096).
 *
 * Stores pure facts as bitmasks inside a covering B-tree index so display modes
 * compile to indexed bitwise filters with zero LIKE scans and zero backfills.
 */
export const step_index_table = sqliteTable(
  "step_index",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sessionId: text("session_id").notNull(),
    turnId: text("turn_id").notNull(),
    stepSeq: integer("step_seq").notNull(),
    stepId: text("step_id").notNull(),
    stepType: text("step_type").notNull(),
    status: text("status").notNull(),
    createdAt: integer("created_at").notNull(),
    completedAt: integer("completed_at"),
    eventSeq: integer("event_seq").notNull(),
    facetMask: integer("facet_mask").notNull().default(0),
    actionMask: integer("action_mask").notNull().default(0),
    durationMs: integer("duration_ms"),
    totalTokens: integer("total_tokens"),
  },
  (table) => [
    uniqueIndex("idx_step_index_session_turn_seq").on(
      table.sessionId,
      table.turnId,
      table.stepSeq
    ),
    index("idx_step_index_covering").on(
      table.sessionId,
      table.turnId,
      table.stepSeq,
      table.facetMask,
      table.actionMask,
      table.stepType,
      table.status,
      table.eventSeq
    ),
  ]
);

export type StepIndexModel = InferSelectModel<typeof step_index_table>;
export type StepIndexInsertModel = InferInsertModel<typeof step_index_table>;

/**
 * Derived inverted tag index for open-extensible step queries (ADR 0096).
 *
 * Maps namespaced tags (`tool:*`, `cat:*`, `entity:*`, `plugin:*`) to exact
 * `(session_id, turn_id, step_seq)` positions via a unique B-tree index.
 */
export const step_tag_table = sqliteTable(
  "step_tag",
  {
    sessionId: text("session_id").notNull(),
    turnId: text("turn_id").notNull(),
    tag: text("tag").notNull(),
    stepSeq: integer("step_seq").notNull(),
  },
  (table) => [
    uniqueIndex("idx_step_tag_pk").on(
      table.sessionId,
      table.turnId,
      table.tag,
      table.stepSeq
    ),
  ]
);

export type StepTagModel = InferSelectModel<typeof step_tag_table>;
export type StepTagInsertModel = InferInsertModel<typeof step_tag_table>;

/** Persisted Operator enablement and component-disable overrides for Built-in Plugins. */
export const builtin_plugin_state_table = sqliteTable("builtin_plugin_state", {
  canonicalId: text("canonical_id").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  disabledComponentsJson: text("disabled_components_json", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'`),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
});

export type BuiltInPluginStateModel = InferSelectModel<
  typeof builtin_plugin_state_table
>;
export type BuiltInPluginStateInsertModel = InferInsertModel<
  typeof builtin_plugin_state_table
>;

/**
 * Registered execution Computers (ADR-0097, ADR-0098).
 *
 * The built-in Local Computer uses `id = "local"` and cannot be deleted.
 * Remote Computers authenticate via hashed `token_hash` (reverse WS) or connect
 * on demand via `ssh_config`. Plaintext `env` stays server-side.
 */
export const computer_table = sqliteTable(
  "computer",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    name: text("name").notNull(),
    /** Aligns with `ComputerTransport` in `@workspace/agent-client`. */
    transport: text("transport", { enum: ["local", "ws", "ssh"] })
      .notNull()
      .default("ws"),
    /** Aligns with `ComputerStatus` in `@workspace/agent-client`. */
    status: text("status", {
      enum: ["online", "offline", "version_mismatch"],
    })
      .notNull()
      .default("offline"),
    /** Aligns with `ComputerOs` in `@workspace/agent-client`. */
    os: text("os", { enum: ["darwin", "linux", "win32"] }),
    arch: text("arch"),
    /** Aligns with `ComputerShellKind` in `@workspace/agent-client`. */
    shells: text("shells", { mode: "json" })
      .$type<("bash" | "powershell" | "cmd")[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Aligns with `IsolationTier` in `@workspace/agent-client`. */
    supportedIsolationTiers: text("supported_isolation_tiers", { mode: "json" })
      .$type<("direct" | "os" | "container")[]>()
      .notNull()
      .default(sql`'["direct"]'`),
    /** Aligns with `IsolationTier` in `@workspace/agent-client`. */
    defaultIsolationTier: text("default_isolation_tier", {
      enum: ["direct", "os", "container"],
    })
      .notNull()
      .default("direct"),
    env: text("env", { mode: "json" })
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'`),
    /** SHA-256 hash of the revocable Computer Token for reverse WebSocket pairing. */
    tokenHash: text("token_hash"),
    /** Optional SSH transport settings for zero-install Remote Computers. */
    sshConfig: text("ssh_config", { mode: "json" }).$type<Record<
      string,
      unknown
    > | null>(),
    /** Computer-local stdio MCP server configurations. */
    mcpServers: text("mcp_servers", { mode: "json" })
      .$type<unknown[]>()
      .notNull()
      .default(sql`'[]'`),
    protocolVersion: integer("protocol_version"),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    index("idx_computer_status").on(table.status),
    uniqueIndex("idx_computer_token_hash").on(table.tokenHash),
  ]
);

export type ComputerModel = InferSelectModel<typeof computer_table>;
export type ComputerInsertModel = InferInsertModel<typeof computer_table>;

/**
 * Short-lived single-use Pairing Codes minted by the control plane to onboard
 * a Remote Computer and exchange it for one permanent Computer Token (ADR-0097).
 */
export const computer_pairing_code_table = sqliteTable(
  "computer_pairing_code",
  {
    id: text("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    codeHash: text("code_hash").notNull(),
    computerName: text("computer_name"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    usedAt: integer("used_at", { mode: "timestamp_ms" }),
    computerId: text("computer_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    uniqueIndex("idx_computer_pairing_code_hash").on(table.codeHash),
    index("idx_computer_pairing_code_expires").on(table.expiresAt),
  ]
);

export type ComputerPairingCodeModel = InferSelectModel<
  typeof computer_pairing_code_table
>;
export type ComputerPairingCodeInsertModel = InferInsertModel<
  typeof computer_pairing_code_table
>;

/**
 * Persisted Sandbox Physical Ids for restart recovery and Delete Session cleanup (ADR-0098).
 *
 * Host and OS-native adapters hold no persistent Physical Id and write no row.
 * Container and future cloud adapters persist their handle here so server restarts
 * reattach to the same environment and Delete Session releases it cleanly.
 */
export const session_sandbox_handle_table = sqliteTable(
  "session_sandbox_handle",
  {
    sessionId: text("session_id").primaryKey(),
    computerId: text("computer_id").notNull().default("local"),
    /** Aligns with `IsolationTier` in `@workspace/agent-client`. */
    isolationTier: text("isolation_tier", {
      enum: ["direct", "os", "container"],
    }).notNull(),
    adapterName: text("adapter_name").notNull(),
    physicalId: text("physical_id").notNull(),
    image: text("image"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [index("idx_session_sandbox_handle_computer").on(table.computerId)]
);

export type SessionSandboxHandleModel = InferSelectModel<
  typeof session_sandbox_handle_table
>;
export type SessionSandboxHandleInsertModel = InferInsertModel<
  typeof session_sandbox_handle_table
>;
