# Edit policy asks outside workspace edits, and allow rules scope to session, project, or bot

> Amended by ADR 0067: a command Allow Rule now matches one exact command and its absolute working directory. The token-prefix paragraph below is superseded.

Fulfilling ADR 0024's requirement for a separate ADR before changing `edit`, `edit` now passes only workspace-contained `write-file` and `edit-file` calls (strictly inside `realpath`-resolved `projectDirs` including `Bot Workspace`, excluding `.git/` directories and `.git` pointer files; external sibling worktrees stay outside) alongside `read`, Memory Tools, session coordination tools, and `readOnlyHint` MCP tools. Commands (`bash`/`powershell`), `delete-file`, outside-workspace or `.git` writes, `web-fetch`, Bot/Automation mutations, and non-readOnly MCP tools pause for approval under `edit`.

This yields a strict monotonic order `readonly (0) < edit (1) < auto (2) < unrestricted (3)`, keeping `edit` as the default. Both Bot tools (`create-bot`/`update-bot`) and Automation tools (`automation-create`/`automation-update`) enforce this ceiling via `strictestApprovalPolicy`.

Interactive approval across main/side session cards, `SubagentApprovalBar`, and `SubagentView` offers four actions: approve once; approve and add a session **Allow Rule**; approve and add a persistent **Allow Rule** scoped to the attached Project (or to the Bot when no Project is attached, with UI copy explicitly naming the active scope); and deny with optional guidance `reason` forwarded to the Assistant. Precedence is `readonly` refusal > Allow Rule > `edit` ask / `auto` judge, and `interact` (`questionnaire`) never accepts Allow Rules. Session Allow Rules persist across restarts, Subagents share and write session Allow Rules on the parent session, and Forks and Side Sessions copy rules at creation and stay independent afterward.

Matching is tool-aware: MCP by `server · tool`, outside-workspace file writes by tool plus directory prefix, `web-fetch` by target host, other built-in tools by tool name, and `bash`/`powershell` by token-level command prefix parsed through an isolated, zero-dependency fail-closed TypeScript shell parser. The parser accepts only a strict safe subset (simple words, single or double quotes without expansion, safe `KEY=val` prefixes, safe `2>&1`/`>/dev/null` redirects, and compound separators `&&`, `||`, `;`, `|`, `\n` requiring every subcommand to match) and rejects any dynamic expansion, command or process substitution, file redirection, control flow, dangerous env var, wrapper binary (`bash`/`sh`/`eval`/`sudo`/`env`/`xargs`/`busybox`), or dangerous flag (`git -c`, `find -exec`, etc.). A head-only rule is offered only for the safe command set; versioned interpreters and other wrappers get no rule (ADR 0066).

## Considered Options

- **Deleting `edit` instead of tightening it**: rejected because Operators need a zero-judge-cost middle tier between `readonly` and `unrestricted`.
- **Auto-allowing sibling linked git worktrees outside `projectDirs`**: rejected because it breaks worktree branch isolation when a session mounts one feature worktree; Operators can grant a session directory Allow Rule with one click when working across an external worktree.
- **Global-only persistent Allow Rules**: rejected because project-specific commands such as deploy scripts should not leak across projects.
- **`shell-quote`, `bash-parser`, or immediate `tree-sitter-bash` WASM**: rejected for v1; `shell-quote` parses permissively rather than fail-closed, `bash-parser` is unmaintained, and WASM adds desktop bundling complexity; isolating `parseShellCommand` allows swapping in WASM later.

## Consequences

- Existing `edit` sessions gain command and external-write approval prompts without a database value migration.
- Operators inspect and remove saved rules in `ProjectDialog` (Project rules), `BotRuntimeSection` (Bot rules), and beside the session's `ApprovalPolicySelect` (Session rules).
