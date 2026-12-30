# Agent

The Assistant of one session: the model loop. A session holds turns. A turn holds steps. One run
drives one or more assistant turns. Tools, hooks, and instructions sections enter this loop at assembly.

## Language

**Assistant (助理)**:
The agent one session talks to: the model loop, with the tools, skills, subagents, and timers it
can use. The code calls it `Agent`, and the table calls it `agents`; the user-facing word is
Assistant. The word also names the role of one turn — an assistant turn holds the answer — and
that turn is not the Assistant.
_Avoid_: 助手、智能体、机器人、bot

**Subagent (子代理)**:
An Assistant that one session starts to carry one brief. It has its own session and transcript,
its own tools, and the approval policy the delegating session held when it started. It cannot
start another subagent, and it opens no questionnaire: a free-form question has no reader. A
Tool call that needs a decision parks it in `wait_review`, and a person answers that call from
the parent session. It reports to the Assistant that started it, and that Assistant can message
it again after it reports. A Subagent is either a
built-in type (`general`, `explore`, `plan`) or a Delegated Bot; a built-in one that a custom Bot
starts also reads that Bot's instructions.
_Avoid_: 子 agent、子代理进程、worker、后台代理

**Delegated Bot (委派 Bot)**:
A Subagent that runs a custom Bot instead of a built-in type: the target Bot's instructions, model
and effort, skills, MCP servers, tool groups, environment variables, and Bot Workspace. It keeps
the parent session's Bot as its owning Bot, and a separate column names the target Bot. Its
Approval Policy and sandbox adapter are never weaker than the parent's. It cannot delegate again,
ask the user, name its own session, register a timer, or manage Bots.
_Avoid_: 子 Bot、机器人子代理、远程代理

**Delegatable Bot (可委派 Bot)**:
A custom Bot that one Bot's Delegation policy allows its sessions to start. It appears in the
Subagent catalog only while the policy allows it, and it is the `bot_id` that `create-subagent`
accepts. A Bot is never a Delegatable Bot to itself.
_Avoid_: 可用 Bot、允许的 Bot、白名单 Bot

**Subagent Name (子代理名)**:
The handle one session uses to reach one of its subagents. It is unique among that session's
subagents, and it does not change. Two sessions can each hold a subagent of the same name.
_Avoid_: id、句柄、别名

**Subagent Supervisor (子代理监管器)**:
The runner-owned instance object that serializes subagent starts, settlements, and stops per
parent session, tracks live run ages, silences children stopped with their parent, and announces
crashed child runs at startup.
_Avoid_: 子代理工厂、监管服务、全局锁

**Memory Snapshot (记忆快照)**:
The frozen tail block of the **System Prompt** holding the top-level **Pinned Memory** and
**Memory Index** across the active **Memory Scopes**. It stays identical across consecutive Runs in
one session to preserve the provider prefix cache, refreshing only after an idle timeout or when an
upstream prefix change already invalidates the cache.
_Avoid_: 记忆块, prompt memory, 静态记忆

**Transcript Recall (历史检索)**:
The search and the bounded read over settled main-session **Transcripts** (including concise
tool-action skeletons). The Assistant uses it to recover details absent from **Memory Notes**,
scoped to a Bot or shared Project, excluding the calling session, Subagent sessions, and
soft-deleted sessions.
_Avoid_: 会话搜索, 历史记录, 全文检索

**Memory Tool (记忆工具)**:
A host-side scope-aware tool that reads or writes **Memory**: `memory-list`, `memory-read`,
`memory-write`, `memory-edit`, `memory-delete`, `search-transcripts`, and `read-transcript`. The
write tools mount only in a main session and in **Dreaming**; a built-in **Subagent**, a
**Delegated Bot**, a **Side Session**, and an **Automation Session** read only. These tools stay
outside the `mutate` **Approval Class**, so a `readonly` session can still use them.
_Avoid_: 文件工具, 记忆 API

**Turn (回合)**:
One message unit in the order of a session. A user turn holds one input (a user message, a
steering message, a completion notice, or a timer firing). An assistant turn holds the model
work and answer that follow. One run can make many user turns and many assistant turns: when
steering or a mid-run notice enters at a step boundary, the current assistant turn settles and
the run opens a new user turn and a new assistant turn.
_Avoid_: 轮、对话轮、用户回合

**Transcript (会话记录)**:
All the turns that settled in order in one session. The transcript of a subagent is the
transcript of its own session. Pending approvals live in it. Compaction appends markers and
summaries to it, and the text of a covered turn stays there: compaction changes the
model-side history, not the transcript.
_Avoid_: 转录、对话记录、历史

**Session Event Log (会话事件日志)**:
The append-only record of one session: one entry per fact, numbered by `seq`. It is the
only truth of the session; a turn row is a read model over it, and a step exists only
inside it. The word names the record, not the live stream: the stream is a screen.
_Avoid_: 流水、日志文件、ledger、event stream

**Session Event (会话事件)**:
One fact in the Session Event Log. `turn.begin`, `turn.settle`, and `step.settle` rebuild a
turn; `run.start`, `run.end`, `recovery`, and `action` are facts a timeline reads. A type
this build does not know is skipped, not an error.
_Avoid_: 消息、日志行、record

**Hot Log (热日志)**:
The Session Event Log of one session as the plain `events.jsonl` file. A write appends one
line to it, and a read takes a byte range from it.
_Avoid_: 活动文件、open log

**Cold Log (冷日志)**:
The Session Event Log of one idle session as the zstd-compressed `events.jsonl.zst` file.
A read decompresses it in memory and leaves the file compressed; a write seals it back to
a Hot Log first.
_Avoid_: 归档、压缩日志

**Seal (封存)**:
The atomic change of one session's log between its Hot Log and its Cold Log: write a
temporary file, sync it, rename it, then delete the old file. A crash in the middle leaves
both files, and the Hot Log wins.
_Avoid_: 压缩、archive

**Step Request (步骤请求)**:
The input facts of one model call: the model, its provider, the effort, the Approval Policy
in force, and the digests of the prompt, its sections, and the tool list. The bodies are
stored once by digest. It is not the message history; the events rebuild that.
_Avoid_: 请求参数、prompt、入参

**Turn Summary (回合摘要)**:
The lightweight turn-level metadata cache for the first screen of a transcript. It updates
incrementally as each step settles and holds counts, changed files, and Deliverable or Artifact
strip entries, while **View Projection** selects which steps to load through the step index.
_Avoid_: 预览、标题、snippet

**Turn Usage (回合用量)**:
The tokens one Assistant Turn spent, summed over every model step it kept. It is spending,
not the size of the prompt: a turn of five calls reports all five. A turn that still runs
has none.
_Avoid_: token 总量、消耗、cost、context

**Turn Performance (回合性能)**:
The work of one Assistant Turn in time: total wall duration, active AI duration after human
approval or questionnaire wait, wait time, model time, serial and wall-clock tool time, first
output delay, and output rate. A turn whose provider reports no timing has none.
_Avoid_: 耗时、性能指标、latency、benchmark

**Context Occupancy (上下文占用)**:
The token footprint the latest prompt holds in the model's window, which is what the next
call reads. It is not cumulative spend: a compaction can make it fall while the spend keeps
rising. The turn header field keeps the name `contextTokens`, which the wire contract fixes.
_Avoid_: 上下文用量、context tokens、context usage、prompt size

**Context Breakdown (上下文构成)**:
The parts that fill the Context Occupancy: System Prompt, Context Files, Skills, Tools,
Memory, and Messages. Each part is an estimate reduced to the authoritative total, so the
parts add to the occupancy and not to a second count. Each read derives it again; nothing
stores it.
_Avoid_: Context usage detail, token breakdown, context composition

**Session Action (会话动作)**:
A person's intervention, recorded as one fact with a `kind`: a setting change, an approval
answer, a steering message, or a stop. It is written even when it changed nothing.
_Avoid_: 操作、点击、用户事件

**Fork (分叉)**:
A session that starts from one turn of another session. The turn stays in the session that
owns it, and the source keeps its own record. After the fork, neither session changes the
other.
_Avoid_: 分支、副本、克隆

**Fork Deliverable Reference (分叉交付物引用)**:
The mapping from one ancestral Deliverable id to the Deliverable that a Fork copied it to. A Fork
records one for every Deliverable id it can inherit, and a reader of an inherited turn resolves
the source id through it, so the reader opens the Fork's Deliverable and revision. It holds no
bytes and is not a Deliverable Revision.
_Avoid_: alias、ID 映射、reference map

**Run (运行)**:
One model execution from start to end, identified by a run id. At its start, the run claims
every inbox item, makes each item a user turn, and then drives the assistant turn that
follows the last one. When steering or a mid-run notice enters at a step boundary, the same
run settles the current assistant turn, writes a new user turn, and opens a new assistant turn.
It also writes its payload onto the session: the next process has no
memory of it, and a deferred item still has to wake that session. The event stream, the
claim, and a pause all have the run as their boundary.
A run records `run.start` and `run.end` in the Session Event Log; a start without its end
means the process died. A run that a newer one replaced gets its end from the successor.
_Avoid_: 任务、会话、流

**Inbox (收件箱)**:
The things in a session that arrived in order and did not enter the loop. User messages,
timer firings, and external events write here. A run claims from it at its start.
_Avoid_: 待发箱、发送队列

**Inbox Item (待办项)**:
One row in the inbox. It holds the content, the arrival order, and the earliest boundary
where the item can enter: in the middle of the current run, or at the next run. A run can
claim many items at start; each item is a separate user turn, and an assistant turn follows
the last one. An item that enters at a step boundary settles the running assistant turn,
becomes a new user turn, and opens the next assistant turn in the same run.
_Avoid_: 消息、事件、任务、合并

**Payload (载荷)**:
The configuration a run needs to start: the model, the effort, and the project it works in.
An inbox item carries one, because the item is what starts the run. A session keeps the
last one it used, because a deferred item may have to wake a session that the current
process has never run.
_Avoid_: 模型配置、参数、配置

**Outbox (发件箱)**:
The attention records of a session that settled and need the **Operator** while the page is
not visible. It is the opposite of the **Inbox**: the inbox holds what comes in, and the
outbox holds what goes out. A **Run** leaves one record when control returns to the Operator:
`done` with spoken text, `wait_review`, `interrupted`, or `error`. A run leaves no record
when it settles as silent `done`, when the Operator cancels it, or when it is a **Subagent**.
_Avoid_: 发送队列、通知列表

**Outbox Item (发件项)**:
One row in the outbox. It points at a settled turn. It does not store the body: the body is
in the steps of the turn, and a copy of it would diverge on compaction and regeneration. It
stays for the record after delivery. An item that did not deliver stays for the record
after it expires.
_Avoid_: 消息、通知、提醒、推送

**Delivery (投递)**:
Delivery turns one outbox item into one system notification. It counts when the notification
shows, not when the user sees it. Delivery is not a handoff: a handoff puts an inbox item
into the model loop (inbound), and delivery sends an outbox item to a person (outbound).
_Avoid_: 发送、推送、通知

**Delivery Dispatcher (投递器)**:
The scan loop in the process. It picks the outbox items that meet the condition, pushes
them to the desktop connection that waits, and collects the receipt. It does not show a
notification. It does not decide if the user saw it. A row that it pushed does not go out a
second time.
_Avoid_: 调度器、发送器、worker

**Job (后台任务)**:
A command or a unit of work that the model starts and that lives longer than one request. A
registry records its identity, owner, lifecycle, and output. The producer owns the execution
resource. In prose, "task" is a short form of it, but "task" must not name a run.
_Avoid_: 作业、job（中文行文）、后台进程

**Completion Notice (完成通知)**:
One message that a background unit of work sends to its owner after it settles. The producer
is a job or a subagent. It is not user input. It does not end a run.
_Avoid_: 完成消息、回调、完成事件

**Background Activity (后台活动)**:
One of the three session-owned units that can exist or run outside a single request: a `Subagent`,
a `Job`, or a `Timer`. A session owns only the background activities that it started; a `Fork`
does not get the background activities of its source session.
_Avoid_: 任务、Tasks、后台任务合集

**Timer (定时器)**:
An object on a session that has one fire time. At that time, it writes one inbox item, and
the session can wake for that item. A timer does not run the model itself, does not belong
to one run, and fires one time. It is not a recurring task; that is an Automation.
_Avoid_: 提醒、闹钟、定时任务、cron

**Follow-up (跟进)**:
The one thing a timer does: it wakes the session one time. After it fires, the timer no
longer exists. The run at that time uses the model that was set when the timer was made.
_Avoid_: 提醒、一次性任务、超时

**Automation (自动化)**:
A recurring task of one Bot. It holds a prompt, a **Recurrence Rule**, an optional **Firing
Window**, a Bot, an optional Project, the run settings, an output mode, and an enabled flag.
It is not a Session and it is not a Timer: it outlives the chat that made it, and every
firing runs in an Automation Session. The Operator creates one on the Automations page, or a
chat creates one with the `automation-*` tools.
_Avoid_: 日程、Schedule、周期定时器、cron、定时任务

**Output Mode (输出方式)**:
How an Automation gives its runs a session. `merged` reuses one session, so the runs share
context. `isolated` starts a new session per firing, so no run reads another. Changing the
mode never deletes a run.
_Avoid_: 会话策略、复用模式

**Automation Session (自动化会话)**:
The session of one Automation firing, with `kind = "automation"`. It holds a full
transcript and reads **Memory**. It never appears in a Bot or Project session list, and it
is outside **Dreaming** and **Transcript Recall**.
_Avoid_: 定时任务会话、后台会话

**Recurrence Rule (重复规则)**:
The rule that gives the firing times of an Automation: a fixed interval, a minute of each
hour, a time on each day, selected days of the week, or a day of each month. A calendar
rule holds the **Time Zone** it was written with.
_Avoid_: cron 表达式、RRULE、Schedule、周期规则、周期表达式

**Steering (插话)**:
One message that a person or another agent adds during a run. It enters at the next step
boundary, settles the current assistant turn as `done`, becomes a separate user turn, and
continues in a new assistant turn within the same run.
_Avoid_: steer、中途消息

**Session Event Stream (会话事件流)**:
The event channel of a session. It joins successive runs into one sequence for the reader.
Each run is its own segment (`run.start` to `run.end`), and the gaps between runs do not
close it. The reader reads forward from the session cursor, so the reader already watches
when a queued inbox item is claimed.
_Avoid_: 数据流、事件流（一次运行的）

**Run Handle (运行句柄)**:
The object the registry returns for one live run. It carries the run id, the agent to stop,
and the promise that settles when the run ends. The package exports this type; the class
behind it stays inside the module.
_Avoid_: 流条目、SessionRun、运行对象

**Tool (工具)**:
One action that the model can request. A name, a description, and an input structure
describe it. Built-in tools and MCP tools are both tools; only their source is different.
_Avoid_: 函数、函数调用、能力

**MCP Server (MCP 服务器)**:
One separate process or HTTP service that supplies tools over the MCP protocol.
_Avoid_: 插件、集成、连接器、外部服务

**MCP Tool (MCP 工具)**:
One tool that belongs to an MCP server. It has the same rank as a built-in tool in a
session, but its availability depends on whether that server connects.
_Avoid_: 远程工具、外部工具、第三方工具

**Exposure (暴露方式)**:
The choice to declare a tool to the model with each step request, or to keep it in the tool
catalog until the model searches for it.
_Avoid_: 可见性、模式、mode、懒加载

**Tool Catalog (工具目录)**:
The set of tools that the model cannot see now but can find by search. It is not a new
source. It is only the hidden part of the tools.
_Avoid_: 注册表、索引、工具箱

**Route (转调)**:
The model gives the exact tool name and input. The kernel finds that tool and runs it. The
model does not call the tool directly.
_Avoid_: 代理、包装、网关、gateway

**Authorization (授权)**:
The process where the client gets the access credential of an MCP server after the user
agrees on that server. The user starts this process. The client does not agree on behalf of
the user.
_Avoid_: 鉴权、登录、认证

**Authorization Token (授权令牌)**:
The credential that the client holds after authorization and sends to the MCP server with
each request. It is not the access token of the local API. The first belongs to a
third-party server. The second only proves that the request comes from the local client.
_Avoid_: 密钥、apiKey

**Extension (扩展)**:
One piece of internal kernel code that registers tools, hooks, or instructions sections at session
assembly; third parties never define an Extension. An extension can register more than one tool,
and an MCP server is not an extension. The Assembly Generation owns the extension and disposes it
when the generation retires and the last holder releases the hold.
_Avoid_: 插件、模块、集成

**Plugin Hook (插件钩子)**:
An external short-lived subprocess hook declared by a **Plugin** that runs inside the session
Sandbox over `stdin`/`stdout` JSON. It can tighten an **Approval Policy** or add context, and is
distinct from in-process hooks registered by an **Extension**.
_Avoid_: 扩展钩子、脚本扩展、extension hook

**Assembly Generation (装配代际)**:
One assembled `Agent` and everything it mounted: its tools, MCP leases, prompt sections, and
hooks. It starts with one primary hold, which the run owns. A subagent or an Extension Task
takes a second hold while it works. Ending the run retires the primary hold; the generation
disposes when the count reaches zero. A configuration change between runs builds the next
generation at once, and a retired one lives only while a holder still needs it.
_Avoid_: 装配快照、实例、版本、generation（中文行文）

**Resource Lease (资源租约)**:
One hold on an Assembly Generation. The holder releases it when its work ends, and a second
release changes nothing. It is not a copy of the resources: they stay in one place, and the
count decides when the resources are released.
_Avoid_: 引用计数、锁、句柄、租期

**Extension Task (扩展任务)**:
Background work that an extension starts and that can outlive the turn that started it, such
as session title generation. The session tracks it, it holds a Resource Lease while it runs,
and a delete or a runner shutdown cancels it and waits for it. It is not a Job: the model
controls a Job, and an extension controls an Extension Task.
_Avoid_: 后台任务、Job、异步任务

**System Prompt (系统提示)**:
The text a session sends as the model's instructions with every step request. It starts with an
identity: the main session reads `MAIN_INSTRUCTIONS`, and a subagent reads its own preamble. Each
instructions section then contributes its block, in priority order. Nothing else writes it: a start patch
changes the call, not the prompt. The code names this field `instructions`.
_Avoid_: 提示词、提示片段、系统消息、system message

**Instructions Section (指令段)**:
One block of system prompt text that an extension contributes at assembly. It holds an id, a
priority, and a render function; a lower number renders earlier. The function returns the
section's own block and nothing else: the writer joins the blocks, so no section writes a
separator. A section belongs to the extension that registers it. It gives a subagent different
text through `renderForSubagent` when what it says does not hold for a subagent, and an empty
block means the subagent does not read it at all.
_Avoid_: 提示片段、prompt fragment

**Skill (技能)**:
A set of instructions stored as a `SKILL.md` file in a skill directory or bundled as a
**Built-in Skill**, which one session loads on demand with the `load-skill` tool or by reading
the file. The system prompt lists the available skills with their descriptions; the body enters the
conversation only when the model loads it, and it stays there for the rest of the task.
_Avoid_: 提示模板、prompt template、插件

**Built-in Skill (内置技能)**:
A **Skill** shipped inside the application rather than scanned from project, Bot, or global
directories. It ranks below project, Bot, and global skills so user skills of the same name
override it, and it stays available even when a Bot disables global host skills.
_Avoid_: 系统技能、默认技能、system skill、default skill

**Retry (重试)**:
One new request with the same history in the same turn, after a step fails. A retry is a
step itself. The count applies to retries only. The first request does not count, and each
new request after it counts as one retry.
_Avoid_: 重发、再试、重新生成、尝试

**Runner (运行器)**:
The resident driver of one session. It claims inbox items, starts a run, and pauses after a
failure or an abort. It holds the only run lock. It runs create / resume / stop / compact /
fork for the session. Only the runner starts a run of the main session.
_Avoid_: 调度器、worker、后台服务、运行时

**Paused (暂停)**:
The state where the runner does not start the next run automatically. A pause is a brake on
automatic progress. It does not close the session.
_Avoid_: 停止、中断、挂起

**Stop (停止)**:
The request to end the run a session is making, now. It answers a second question too:
whether the subagents that run started end with it. The default takes them along; the other
answer ends the run alone, and the children report later, into an inbox that starts no turn.
A stop is not a pause: it ends this run, and the next turn starts when the user speaks.
_Avoid_: 中断、取消、kill

**Approval Policy (审批策略)**:
The asking stance of one session on tool calls: readonly, edit, auto, or unrestricted. It decides which calls pass, which calls ask the Operator, which calls the **Approval Judge** inspects, and which calls the session refuses. The policy decides only if the session asks or refuses; the sandbox decides if the call can occur. The policy lives on the session, and every run applies it as it is.
_Avoid_: 权限模式、permissionMode、授权、策略模式、auto mode

**Approval Class (审批类别)**:
The approval category of one tool: read, mutate, exec, interact, or unknown. The policy
answers by class, not by tool name. The class of an MCP tool comes from the annotation of
its server. If that annotation is absent, the class is unknown.
_Avoid_: 风险等级、权限级别、工具类型

**Fast Path (快速通道)**:
The deterministic set of tool calls that passes with no approval ask under `edit` and `auto`. It covers reads, Memory Tools, session coordination tools, `readOnlyHint` MCP tools, and workspace-contained `write-file`/`edit-file` calls outside `.git` and external worktrees. A Fast Path call does not reach the **Approval Judge**.
_Avoid_: 免审白名单、自动批准、allowlist

**Approval Judge (审批裁判)**:
The model-based risk evaluator that inspects tool calls outside the **Fast Path** and outside **Allow Rules** under the auto **Approval Policy**. It reads sanitized Operator intent and pending call details without raw tool outputs, and it returns allow or deny before execution.
_Avoid_: 分类器、classifier、审查模型、AI 审批

**Allow Rule (放行规则)**:
A structured permission rule that the Operator adds from an approval card to pass matching tool calls automatically in one session, Project, or Bot. A command Allow Rule names one exact command and the absolute directory it runs in; it does not match a prefix. A tool Allow Rule for `bash` or `powershell` is an explicit grant to run all shell in its scope. It outranks an edit ask and the **Approval Judge**, never overrides a readonly refusal, and never applies to a questionnaire.
_Avoid_: 白名单、allowlist、权限规则、自动放行项、前缀规则、head-only

**Approval Action (审批动作)**:
One of the four replies an approval card offers: approve once; approve and add a session **Allow Rule**; approve and add a persistent **Allow Rule** scoped to the attached Project, or to the Bot when no Project is attached; and deny with optional guidance. Each reply sends one decision to the host.
_Avoid_: 审批选项、approval button、allow/deny

**Attachment (附件)**:
The bytes one read recorded. A transcript replays its reads, so an attachment never changes:
the digest of its bytes identifies it, not a name. It is not an Asset: an asset is a mutable
file an owner replaces by name.
_Avoid_: 资源、上传、文件、blob

**Content (内容)**:
What a read answers with, in one of three forms: the text of a file, the entries of a
directory, or an attachment. The path decides the form; the model does not choose it.
_Avoid_: 正文、数据、结果

**Input Kind (输入种类)**:
One media kind a model route declares it accepts, as the settings schema spells it: text,
image, audio, video, or pdf. A model route that declares nothing accepts text only, so an
unknown model route never receives an image.
_Avoid_: 模态、能力、modality

**Normalized Copy (规范化副本)**:
The stored form of an image attachment: one frame, 8-bit, sRGB, no metadata, inside fixed
pixel and byte budgets. It is what a read stores; the source file stays where it was, and the
reference records the original dimensions so a reader can map coordinates back.
_Avoid_: 缩略图、缓存图、派生图

**Model Route (模型路线)**:
One model call's destination, in the two facts request assembly needs: the protocol the
provider accepts, and the media kinds the model reads. It is read once per step, because a
patch can move the session to another model. It is not a `Route`: the route of this file
redirects a tool call.
_Avoid_: 模型配置、供应商、通道

**Region (区域)**:
The part of an image one read keeps, given as four fractions of its width and height. A read
without a region keeps the whole image; a read with one works at source resolution inside it.
_Avoid_: 裁剪框、crop、视口

**Crop Box (裁剪框)**:
The same region as `Region`, in source pixels: where the box starts and how large it is after
orientation. A region is what a caller asks for; a crop box is what the read did.
_Avoid_: 矩形、rect、bounding box

**Artifact (产物)**:
An interactive creative canvas item (such as a React app or interactive HTML page) owned by
`@aify/artifacts` or a swappable third-party Artifact **Plugin** on the shared **Plugin View**
platform. It holds a stable `key` within its session and is distinct from always-on kernel
**Deliverables** (`Outputs`).
_Avoid_: 交付物、deliverable、output、static file

**Artifact Revision (产物版本)**:
One numbered immutable snapshot (`v1`, `v2`, …) of an interactive **Artifact**, identified by its
content digests, format, and runtime version (such as `react-v1`). A later presentation with the
same `key` appends the next revision without changing earlier ones.
_Avoid_: 快照、版本副本、snapshot

**Deliverable (交付物)**:
An always-on kernel output file or file bundle produced during a session (UI label: `Outputs`).
Each Deliverable belongs to one of 9 stable OS categories (`image`, `audio`, `video`, `document`,
`spreadsheet`, `presentation`, `code`, `bundle`, `file`), while read-only previewers dispatch by
file extension and MIME type. Operators always see Deliverables even when disabling interactive
**Built-in Plugins**.
_Avoid_: 交互产物、Interactive Artifact、插件视图

**Run Progress (运行进度)**:
The live, read-only progress summary of an active **Run** that a built-in sidecar **Extension**
derives from tool-action skeletons for the **Operator**. It is not written by the main model
and does not enter the **System Prompt** or model history.
_Avoid_: 任务清单、检查清单、checklist、todo list、工作计划

**Run Guard (运行护栏)**:
The runtime guard that watches one **Run** for repeated tool loops, **Equivalent Tokens** budget
exhaustion, or the step safety fuse. It nudges once on the first warning and stops the turn as
`interrupted` on a repeat or hard limit, pausing automatic queue advance so the **Operator** can
decide the next move.
_Avoid_: 熔断器、步数限制、loop detector、safety limiter

**Equivalent Tokens (等效 Token)**:
The weighted token count that **Run Guard** sums over one **Run**, discounting cached input
relative to uncached input and output so long cache-heavy runs do not trip false budget stops.
It is a guard meter, distinct from raw **Turn Usage** and **Context Occupancy**.
_Avoid_: 折算用量、有效 token、费用 token、cost tokens

**Trace (追踪)**:
The full execution tree of one session, its **Subagent** subtree, its background **Jobs** and
**Timers**, and its sidecar model calls. It is derived from the **Session Event Log** and
merged with live in-flight work.
_Avoid_: 调用链、日志树、telemetry log

**Span (跨度)**:
One timed execution unit inside a **Trace** — a **Run**, turn, model call, **Retry**, tool
call, hook, **Approval Judge** evaluation, human wait, compaction, **Subagent**, **Job**,
**Timer**, or sidecar call. It uses W3C `traceId` and `spanId` identifiers, an open dotted
`kind`, a universal entity link, timing, tokens, byte sizes, and open attributes.
_Avoid_: 节点、trace item、log entry

**View Projection (视图投影)**:
A read-time rule that selects and pages which steps of each turn a transcript query returns,
evaluated against objective step facts and tags rather than write-time UI flags. Built-in
presets (`concise`, `standard`, `detailed`) and custom filters share one bounded query path.
_Avoid_: 展示模式表、UI 过滤缓存、step filter mode
