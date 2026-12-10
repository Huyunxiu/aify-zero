# Edit policy asks outside workspace edits, and allow rules scope to session, project, or bot

Fulfilling ADR 0024's requirement for a separate ADR before changing `edit`, `edit` now passes only workspace-contained `write-file` and `edit-file` calls (strictly inside `realpath`-resolved `projectDirs` including `Bot Workspace`, excluding `.git/` directories and `.git` pointer files; external sibling worktrees stay outside) alongside `read`, Memory Tools, session coordination tools, and `readOnlyHint` MCP tools. Commands (`bash`/`powershell`), `delete-file`, outside-workspace or `.git` writes, `web-fetch`, Bot/Automation mutations, and non-readOnly MCP tools pause for approval under `edit`.

This yields a strict monotonic order `readonly (0) < edit (1) < auto (2) < unrestricted (3)`, keeping `edit` as the default. Both Bot tools (`create-bot`/`update-bot`) and Automation tools (`automation-create`/`automation-update`) enforce this ceiling via `strictestApprovalPolicy`.

Interactive approval across main/side session cards, `SubagentApprovalBar`, and `SubagentView` offers four actions: approve once; approve and add a session **Allow Rule**; approve and add a persistent **Allow Rule** scoped to the attached Project (or to the Bot when no Project is attached, with UI copy explicitly naming the active scope); and deny with optional guidance `reason` forwarded to the Assistant. Precedence is `readonly` refusal > Allow Rule > `edit` ask / `auto` judge, and `interact` (`questionnaire`) never accepts Allow Rules. Session Allow Rules persist across restarts, Subagents share and write session Allow Rules on the parent session, and Forks and Side Sessions copy rules at creation and stay independent afterward.

Matching is tool-aware: MCP by `server · tool`, outside-workspace file writes by tool plus directory prefix, `web-fetch` by target host, and other built-in tools by tool name. A command **Allow Rule** matches one exact command in one absolute directory: it stores one shell tool, the exact command string, and the absolute directory the command runs in. Matching is byte equality after the rule and the tool call use the same canonical command text, and the canonical form is a trim of the leading and trailing whitespace; no other normalization runs. The rule applies only when both the command and the resolved working directory equal the stored values. A compound or multi-line command is one string and matches only itself.

The Operator sees the exact command and its directory on the approval card. The rule list shows both. A long command is truncated in the list; its full text stays available.

The command parser and its allowlist are removed. They tried to answer "which commands are safe", but a command head does not bound its effects: `rg --pre` runs a command, `uniq <input> <output>` writes a file, and `git reset --h` runs `--hard`. Removing prefix matching removes that question.

Scopes stay: session, Project, and Bot. The absolute directory pins where the command runs; the scope only selects where the rule loads. A Project or Bot rule does not need a directory-containment check: exact matching already limits it to that directory. If the directory no longer resolves, the rule does not match and the session asks again.

A tool Allow Rule for `bash` or `powershell` is an explicit grant to run all shell commands in its scope. The approval card never offers it; only an API or rule-management write can add it. The rule list labels it `All shell`. A readonly refusal still outranks it.

## Considered Options

- **Deleting `edit` instead of tightening it**: rejected because Operators need a zero-judge-cost middle tier between `readonly` and `unrestricted`.
- **Auto-allowing sibling linked git worktrees outside `projectDirs`**: rejected because it breaks worktree branch isolation when a session mounts one feature worktree; Operators can grant a session directory Allow Rule with one click when working across an external worktree.
- **Global-only persistent Allow Rules**: rejected because project-specific commands such as deploy scripts should not leak across projects.
- **Token prefix plus a safe command allowlist**: rejected. A command head does not bound its effects; `rg --pre`, `uniq <input> <output>`, and versioned names bypass the list.
- **Exact full tool input**: rejected. Timeout, background, and description do not change file authority, and matching them loses reuse.
- **Session-only command rules**: rejected. The directory already pins execution; scope still expresses where the Operator wants the rule.
- **Directory containment for Project and Bot command rules**: rejected. Exact matching is the authority; a moved Project makes the rule stale, not broader.
- **An approval-card "trust all shell" action**: rejected. It is a footgun next to "approve once"; the API or rule management is the explicit path.
- **Migrating old token rules**: rejected. The branch is unreleased; no rule has a user.

## Consequences

- Existing `edit` sessions gain command and external-write approval prompts without a database value migration.
- Operators inspect and remove saved rules in `ProjectDialog` (Project rules), `BotRuntimeSection` (Bot rules), and beside the session's `ApprovalPolicySelect` (Session rules).
- Operators get less reuse: only a repeated exact command in the same directory passes without a question.
- The shell parser, its adversarial tests, and the safe-command lists are deleted.
- Rule lists show the directory; two rules with the same command in different directories stay distinct.
- A future prefix design needs a new ADR and must answer "which effects does this prefix cover?".
- Trusting all shell is coarse and visible in the rule list; switching to `unrestricted` remains the simpler way to remove all asks.
