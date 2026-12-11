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
The brand image of the provider side, taken from the identity of the provider.
_Avoid_: Brand avatar, provider logo

**Model Maker**:
The side that made a model. It is a property of the model, and it is not the same
identity as the provider that serves the calls.
_Avoid_: Model vendor, model author, vendor

**Model Icon**:
The brand image of the model maker, independent of the model version: two versions from
one maker draw the same image.
_Avoid_: Model avatar, model logo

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

**Subagent Approval Bar**:
The strip above the `Background Dock`. It lists the held Tool calls of every subagent of
this session: which subagent asked, the real Tool, its input as text, and the Approve and Deny
actions. A Tool input longer than the limit arrives cut, and the bar says that it cut it. It is
drawn only while a decision is open.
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

**Block**:
One segment of the interface, made of components, that owns the code computing its own
content. A sidebar, one settings section, and the view of one step are blocks.
_Avoid_: element, element component, widget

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
of the window and its details on demand. The sixth is Memory: the Bot Memory Index the prompt
carries at its tail. The word is defined in `packages/agent/GLOSSARY.md`;
the Popover lists the parts and draws them as a segmented bar.
_Avoid_: Context usage detail, token chart, context composition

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
their rule, their next run, and their actions. The sidebar stays beside it, and the session
stays hidden behind it.
_Avoid_: Automation settings, schedule page, automation overlay

**Automation Folder**:
The sidebar row of one Automation that has at least one run. It opens on its runs, newest
first, and its menu has one item: `Open Automation`. An Automation with no run has no
folder.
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

**Ramp**:
An ordered set of color steps that runs from one end to the other. A step is named by
its number, and the same number means the same place on every ramp. A ramp is a color,
not a use.
_Avoid_: Scale, palette, swatches

**Palette**:
The ramps a theme draws from. It holds the neutral ramp and one ramp for each color the
interface can name.
_Avoid_: Theme, colors, color scheme

**Recipe**:
The rules that turn a palette into the tokens and the depth that an interface uses: which
step becomes a border, which one a surface takes, how a shadow behaves in a mode. Two
palettes share a recipe and still look related.
_Avoid_: Theme, mapping, tokens

**Theme**:
A palette and a recipe, seen in one mode. It is the answer to "what does this interface
draw with", not a preference the reader picked.
_Avoid_: Skin, look, color scheme

**Elevation**:
How far a surface sits above the background. Elevation decides a surface's own color, not
only its shadow.
_Avoid_: Depth, z-index, layer

**Surface**:
A panel with its own background color: the page, a card, a popover, the sidebar. Two
surfaces at the same elevation share a color.
_Avoid_: Background, panel, container

**Wash**:
A hint painted with the foreground color over whatever surface is under it, so a hover or
a selected state works on a page, a card, and a popover without knowing which one it is.
_Avoid_: Hover color, overlay, tint

**Glass**:
A floating surface that lets the page through a blur. A menu is glass; every other floating
surface is opaque.
_Avoid_: Frosted, blur, translucent surface

**Mode**:
One side of a theme — light or dark. A palette supports one mode or both; a single-mode
palette locks the interface to that mode while active without discarding the reader's stored
preference.
_Avoid_: Polarity, appearance, variant

**Syntax Theme**:
The color assignment used to highlight source code and diffs for a palette in one mode.
_Avoid_: Highlight theme, Shiki theme, code skin

**Terminal Palette**:
The sixteen ANSI colors (0 through 15) supplied to the terminal for a palette in one mode.
_Avoid_: ANSI table, console colors, term colors
