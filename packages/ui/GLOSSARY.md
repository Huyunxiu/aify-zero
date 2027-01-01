# UI

The session panel and its views: files, changes, terminal, background activity, a
subagent's record, and a Side Session. It draws the external state a session can reach —
workspace files, git changes, and background work — as areas a reader can click and read.

## Language

**Review View**:
A view in the session panel. It lists the changes on the right and draws the content
diff of the selected change on the left.
_Avoid_: Changes page, diff panel

**Side Session View**:
A view in the session panel. It holds one Side Session: the switcher of the host's Side
Sessions on the left of its header, the Promote and Delete actions on the right, and the
conversation body under them. A tab with no Side Session shows the chooser instead.
_Avoid_: Side chat view, side panel, btw panel

**Change**:
A file path in the workspace that differs from the baseline. One path is one change,
whatever the number of times it changed.
_Avoid_: Changed item, diff, patch

**Baseline**:
The reference that answers "what changed". It is the `HEAD` of the repository. When the
repository has no first commit, the baseline is the empty tree.
_Avoid_: Target version, original version

**Untracked File**:
A file that git does not record. It is one whole addition against the baseline.
_Avoid_: New file, not under version control

**Change Status**:
The nature of one change against the baseline: added, modified, deleted, renamed,
untracked.
_Avoid_: Difference kind, change kind

**Pure Rename**:
A change whose path changed and whose content did not. The review view draws the whole
content as an addition on its left side.
_Avoid_: Empty change, path-only change

**Bot Identity**:
The least a face needs: which Bot, its name, and the file name of its image. A record draws it
beside an answer, and a Delegated Bot's record draws the Delegated Bot's identity instead of its
owner's.
_Avoid_: Bot summary, avatar model, bot info

**Icon Key**:
A name that points to one brand image. A key with the `-color` suffix points to the
colored image; every other key points to the monochrome image.
_Avoid_: Logo name, icon id

**Provider Icon**:
The brand image of the provider side. It comes from the provider preset when one
matches, otherwise from the **Provider** name, then its **Protocol**, then the
neutral `generic` image.
_Avoid_: Brand avatar, provider logo

**Model Maker**:
The side that made a model. It is a property of the model, and it is not the same
identity as the provider that serves the calls.
_Avoid_: Model vendor, model author, vendor

**Model Icon**:
The brand image of the model maker, independent of the model version: two versions from
one maker draw the same image.
_Avoid_: Model avatar, model logo

**Icon Style**:
The ink and fill treatment of the interface icons: Line, Line two-tone, Solid, or Solid tint.
The ThemeProvider holds the active Icon Style, and every icon reads it.
_Avoid_: icon drawing, icon variant, icon theme

**Step**:
One segment of a turn: a piece of content that the model wrote, or one tool call. Every
row in the chain is a step.
_Avoid_: Link in the chain, node

**Step View**:
The way one step is drawn in the chain: what the row says, and what a click shows. Its
unit is the kind of part, not the tool name — one view can serve several tools.
_Avoid_: Tool component, tool panel, renderer

**Step Chain**:
The collapsible list of steps inside one assistant turn. It starts collapsed for both running
and finished turns, and loads its steps in pages from the newest steps backward when opened.
While collapsed, it surfaces started subagent cards and pending approvals or questionnaires;
when opened, it hides the duplicate subagent cards so each subagent appears once in step order.
_Avoid_: Activity fold, chain of turn, tool log

**Subagent View**:
A view in the session panel. It draws the transcript of a subagent that one `task` call of
this session started. It has no Composer and no fork action. It answers a held Tool call,
because its reader is the person who owns the parent session and the same decision is
offered in the `Subagent Approval Bar`.
_Avoid_: Subagent page, subagent pane, mini transcript

**Approval Card**:
The component that asks the Operator about a held Tool call. It draws the question, the Tool,
the input, and the numbered Approval Actions. The Subagent View and the Subagent Approval Bar
draw it. In code, the component is `ApprovalCard`.
_Avoid_: Approval panel, permission card, Tool prompt

**Subagent Approval Bar**:
The strip above the `Background Dock`. It lists the held Tool calls of every subagent of this
session. The head names the subagent that asked. It draws one `Approval Card` at a time: a pager
moves between the waiting calls, and the Later arrow folds the strip to one line. The card shows
the Tool input with the question. It is drawn only while a decision is open.
_Avoid_: Approval dock, pending banner, review strip

**Activity View**:
A view in the session panel. It lists the background activity of the session — subagents,
jobs, and timers — keeps the active units apart from the finished ones, and draws the live
output of a job. A subagent row opens its `Subagent View`.
_Avoid_: Jobs panel, activity page, background tab

**Background Dock**:
The row above the Composer that says what the session runs behind itself. A chip opens the
units of its kind in a popover, and the row's action opens the `Activity View`.
_Avoid_: Activity bar, status bar, jobs bar

**Outputs View**:
A view in the session panel that lists a session's kernel **Deliverables** newest first. Clicking
a row opens that **Deliverable** in an **Output Detail Tab**. This surface stays enabled even
when `@aify/artifacts` is disabled.
_Avoid_: Artifacts panel, preview workbench, canvas

**Output Detail Tab**:
A session panel tab beside the **Outputs View** that shows one **Deliverable**. It switches between
Deliverable revisions, dispatches read-only previews through the **Viewer Registry**, and offers
actions to download, restore, archive, or delete the Deliverable.
_Avoid_: Artifact detail view, artifact preview tab

**Output Strip**:
The compact row of **Deliverable** cards at the bottom of an assistant turn that presented or
updated one or more **Deliverables**. Clicking a card selects that **Deliverable** in the
**Outputs View**; clicking its row opens the **Output Detail Tab**.
_Avoid_: Artifact bar, attachment bar

**Output Page**:
A standalone full-viewport screen at `/outputs/$sessionId/$deliverableId` that displays one
**Deliverable** and its revisions outside the sidebar shell and without mounting a
**Session Host**. Opening it from a browser launches a new tab; opening it from the desktop shell
navigates the current window to full screen.
_Avoid_: Fullscreen canvas, standalone preview, artifact popup

**Viewer Registry**:
The shared extension and MIME type dispatcher used by both **Outputs View** and `Files View` to
select a built-in read-only previewer (image/gallery, audio, video, PDF, Markdown, CSV/TSV table,
read-only static HTML via **Sandbox Proxy**, code, or fallback file card) or a matching Plugin
`ui.fileViewers` view with an **Open with** switcher.
_Avoid_: Kind switch, preview map

**Block**:
One segment of the interface, made of components, that owns the code computing its own
content. A sidebar, one settings section, and the view of one step are blocks.
_Avoid_: element, element component, widget

**Filter**:
One condition on the value of a field. It limits the rows a view shows. A **Filter Bar**
shows the active filters and the actions that add or clear them.
_Avoid_: search, query, facet

**Composer**:
The block where the reader writes one question. It holds the draft and the attachments, and it
says when a send is possible.
_Avoid_: Prompt input, input box, editor

**Turn Usage**:
The tokens one Assistant Turn spent. The word is defined in `packages/agent/GLOSSARY.md`; the
answer shows a quiet count, and its Popover breaks the total down.
_Avoid_: Token total, cost, context usage

**Turn Performance**:
The time of one Assistant Turn. The word is defined in `packages/agent/GLOSSARY.md`; the same
Popover shows it below the count, and a turn that reported no time has no section.
_Avoid_: Latency, speed, benchmark

**Context Occupancy**:
The token footprint the next prompt reads. The word is defined in
`packages/agent/GLOSSARY.md`; the Composer ring draws it, and the Popover expands it. "Context
Window" names the limit, not the occupancy.
_Avoid_: Context usage, token count, context size

**Context Breakdown**:
The parts of the Context Occupancy in the Composer Popover: six categories, each with a share
of the window and its details on demand. The categories are System Prompt, Context Files,
Skills, Tools, Memory, and Messages. Memory is the **Memory Snapshot** the prompt carries at its
tail, broken down by **Memory Scope** (`operator`, `bot`, and `project`). The word is defined in
`packages/agent/GLOSSARY.md`; the Popover shows the categories as short labels — Files for Context
Files, Conversation for Messages — and draws the window as a composition grid.
_Avoid_: Context usage detail, token chart, context composition

**Session Statistics**:
The time and the spend of one branch, inherited turns included. The Composer's statistics
Popover shows it as one list: turns and steps, total tokens, the average, peak, and latest
speed, the cache share and the input and output counts, then the model time, tool time, and
average first-token delay. A chart carries the speed and the cache hit rate of the recent
turns. A branch with no settled step has none, so its entry is absent.
_Avoid_: Session speed, session cost, branch metrics

**Draft**:
What the reader has written in the composer and has not sent: the text, the editor document, and
the attachments. The composer holds it, and a send takes it away.
_Avoid_: Prompt, message, state, buffer

**Attachment**:
One file in a draft. Its bytes stay beside an object URL, and the URL lives until a send takes
the draft or the reader removes it.
_Avoid_: Upload, file part, image

**Session Configuration**:
The values the session panel chooses for a session: the Model and its effort, the Approval
Policy, and the attached Project. The Bot supplies the first values. After the first message,
the session row owns the Approval Policy and the Project; the Model and effort stay a page
choice.
_Avoid_: Session settings, session defaults, run payload

**Page Header**:
The top bar of a page in the main pane. It holds the sidebar trigger, the page name or a
breadcrumb, and optional page actions.
_Avoid_: Title bar, toolbar, nav bar

**Page Content**:
The centered content column of a page. It sets the common horizontal inset and the maximum
width.
_Avoid_: Page body, content pane

**Page Layout**:
The full-height column of a page. It holds the Page Header and an optional toolbar, and it
gives the page one scroll area. A list page places the Page Header inside that scroll area.
_Avoid_: Page frame, page shell

## Where a session lives

**Session Host**:
The session instance that holds state on screen. The shell holds it; a change of address
does not change it.
_Avoid_: Session page, keep-alive

**Covered**:
The session still runs and still reads its event stream, but another route covers it and
the reader cannot see it.
_Avoid_: Hidden, paused, in the background

**Hidden**:
The session is mounted and keeps its stream, draft, and scroll position, but a route of its
own takes the main pane and draws it out of view. `/automations` hides the session; it does
not cover it, and it does not unmount it.
_Avoid_: Unmounted, covered, closed

**Automations Page**:
The `/automations` screen in the main pane: the Automations of every Bot with their state,
their rule, their next run, and their actions. A row opens the Automation Subpage. The
sidebar stays beside it, and the session stays hidden behind it.
_Avoid_: Automation settings, schedule page, automation overlay

**Automation Subpage**:
The `/automations/$automationId` screen for one Automation in the main pane. It has two
views in a Segmented Control: `Overview` and `Run history`. `Overview` is a narrow
centered reading column that
edits the name, trigger, prompt, and access settings in place. Its prompt uses the shared
Composer: `/` lists the skills of the selected Bot and Project, ModelSelect owns the Model
and Effort, ApprovalPolicySelect sits in the toolbar, and BotSelect and ProjectSelect pick
the Bot and the Project. A change shows a floating bar with `Cancel` and `Save`.
`Run history` lists the runs and shows the selected run's Session in a separate Island
beside them. The New
Automation page uses this same page header and Overview editor. A row title or the folder
menu opens the screen.
_Avoid_: Automation detail, automation dialog, edit popup

**Capabilities Page**:
The `/capabilities` screen in the main pane that centralizes shared capabilities by kind
(`Plugins`, `Skills`, and `MCP Servers`) while showing each item's Capability Origin (`builtin`,
`host`, `registry`, or `plugin`), `Local / Dev` state, and Bot assignments. The sidebar stays
beside it, and the session stays hidden behind it.
_Avoid_: Plugin settings, extension hub, MCP settings page

**Automation Folder**:
The sidebar row of one Automation that has at least one run. It opens on its runs, newest
first, and its menu has one item: `Open Automation`, which opens the Automation Subpage on
`Overview`. An Automation with no run has no folder.
_Avoid_: Automation group, automation list, run list

**Read Mark**:
The act that clears a session's unread tick and expires its pending Outbox Items. A page
marks a session read only while the page is visible and the session is not Covered
(ADR-0020).
_Avoid_: Mark as read, seen flag

**Session Outline**:
The table of contents on the left of the session transcript. Each entry matches one
question from the reader and holds the replies after that question and before the next
one. A click on an entry moves the transcript to that question.
_Avoid_: Minimap, timeline, directory tree

**Question**:
One user turn that the reader wrote, including a steering message sent during a run. Completion
notices and timers also arrive as user turns, but they are not questions and do not become
entries of the session outline.
_Avoid_: Message, prompt, input

**Settings Section**:
One partition of settings on an address. One section is one route, and it opens on its
own.
_Avoid_: Settings page, settings tab, tab

**Shortcut**:
A key combination that triggers one action from anywhere in the interface, also while a
text editor has the focus. Its modifiers are logical, so one saved binding gives Command on
macOS and Control on Windows and Linux.
_Avoid_: Hotkey, keybinding, accelerator

**Theme**:
A declarative CSS stylesheet—either built in under `packages/ui/src/theme/themes/` or externally
managed and recompiled by the host strictly from `--aify-*` **Theme Tokens**—that defines one or
both `Modes`. Built-in themes may also include `UI Part` rules, while external themes stay
token-only. It answers "how does this interface look and feel", including color, surface optics,
corner radius, border weight, typography, and density.
_Avoid_: Skin, palette, recipe, color scheme

**Plugin View (插件视图)**:
A sandboxed interactive interface—provided by either a third-party **Plugin** or an official
**Built-in Plugin**, unifying MCP Apps `ui://` resources and plugin-bundled static `./ui/` views—
mounted as an in-transcript tool card, an **Inline View**, a session panel tab, a standalone
main-pane page (`HIDES_SESSION`), or an on-demand fullscreen view, degrading to plain text when
unavailable. Each view declares a trust tier (`plugin` or `untrusted-content`).
_Avoid_: 插件小组件, App Widget, Extension Step View

**Inline View (内嵌视图)**:
A **Plugin View** placed between two prose paragraphs of an assistant turn through a
plugin-agnostic `aify-view` fenced Markdown block. It deduplicates against the turn's bottom
tool-view card and obeys a session-scoped active-iframe budget.
_Avoid_: 内嵌块, inline artifact, embed widget

**Sandbox Proxy (沙箱代理)**:
A read-only static relay container served from an origin isolated from the host (Desktop
`aify-sandbox://<canonical-hash>/`, Web `AIFY_SANDBOX_ORIGIN`, or the default opaque sandbox) that
enforces a strict `default-src 'none'` CSP and bridges JSON-RPC `postMessage` for a **Plugin View**.
_Avoid_: 预览壳, iframe 包装器, preview wrapper

**Theme Token**:
A public CSS custom property with the `--aify-` prefix defined by a `Theme` (for example
`--aify-bg-page`, `--aify-brand`, `--aify-surface-blur`, `--aify-radius`). `globals.css`
bridges every `Theme Token` to Tailwind CSS and `ui-sdk` component roles.
_Avoid_: Ramp step, raw variable, palette color

**UI Part**:
A stable `data-part` attribute placed on a core interface region, an overlay, or the
visible surface of an overlay (such as `sidebar`, `popover`, `dialog`, `dialog-backdrop`,
`menu`, `composer`, `session-panel`, `transcript`, `setting-group`, or `code-block`) so
themes and future style snippets can style surface optics and layout cleanly without
fragile DOM selectors.
_Avoid_: Widget selector, DOM hook, skin slot

**Elevation**:
How far a surface sits above the background. Elevation is expressed through the surface's
background color, backdrop blur, and `--aify-shadow-*` tokens.
_Avoid_: Depth, z-index, layer

**Surface**:
A panel with its own background color and optical treatment: the page, a card, a popover,
the sidebar.
_Avoid_: Background, panel, container

**Transparency**:
An appearance setting that lets the reader see the background through the
**Surfaces** of any **Theme**. It is independent of the **Mode Preference**.
_Avoid_: Transparent theme, transparent mode

**Transparency Level**:
The amount of background that the reader can see through the **Surfaces**
when **Transparency** is on.
_Avoid_: Image opacity, blur strength

**Background Image**:
A picture behind the **Surfaces** of the workspace. The reader can select
it independently of the current **Theme**.
_Avoid_: Wallpaper, theme image

**Background Blur**:
The amount of blur on the selected **Background Image**, in pixels. It is
independent of the **Transparency Level**.
_Avoid_: Transparency, window blur

**Wash**:
A hint painted with the foreground color over whatever surface is under it, so a hover or
a selected state works on a page, a card, and a popover without knowing which one it is.
_Avoid_: Hover color, overlay, tint

**Mode**:
One side of a `Theme` — light or dark. A `Theme` supports one mode or both; a single-mode
`Theme` locks the interface to that mode while active without discarding the reader's stored
preference.
_Avoid_: Polarity, appearance, variant

**Mode Preference**:
The reader's choice of a `Mode`, or `system` to follow the operating system.
_Avoid_: Appearance mode, theme mode

**Syntax Theme**:
The color assignment used to highlight source code and diffs for a `Theme` in one `Mode`.
_Avoid_: Highlight theme, Shiki theme, code skin

**Terminal Palette**:
The sixteen ANSI colors (0 through 15) supplied to the terminal through `--aify-terminal-0`
to `--aify-terminal-15` for a `Theme` in one `Mode`.
_Avoid_: ANSI table, console colors, term colors

**Trace View**:
A view in the session panel that displays a session's **Trace** as an expandable waterfall
timeline, a Self vs Total summary ledger, filters, and a **Span** detail inspector.
_Avoid_: Trace panel, telemetry tab, debug timeline
