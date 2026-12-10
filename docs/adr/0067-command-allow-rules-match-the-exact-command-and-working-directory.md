# Command Allow Rules match the exact command and working directory

A command **Allow Rule** no longer stores a token prefix. It stores one shell tool, the exact command string, and the absolute directory the command runs in. Matching is byte equality after the rule and the tool call use the same canonical command text. The rule applies only when both the command and the resolved working directory equal the stored values. A compound or multi-line command is one string and matches only itself.

The Operator sees the exact command and its directory on the approval card. The rule list shows both. A long command is truncated in the list; its full text stays available.

The command parser and its allowlist are removed. They tried to answer "which commands are safe", but a command head does not bound its effects: `rg --pre` runs a command, `uniq <input> <output>` writes a file, and `git reset --h` runs `--hard`. Removing prefix matching removes that question.

Scopes stay: session, Project, and Bot. The absolute directory pins where the command runs; the scope only selects where the rule loads. A Project or Bot rule does not need a directory-containment check: exact matching already limits it to that directory. If the directory no longer resolves, the rule does not match and the session asks again.

A tool Allow Rule for `bash` or `powershell` is an explicit grant to run all shell commands in its scope. The approval card never offers it; only an API or rule-management write can add it. The rule list labels it `All shell`. A readonly refusal still outranks it.

## Considered Options

- **Token prefix plus a safe command allowlist**: rejected. A command head does not bound its effects; `rg --pre`, `uniq <input> <output>`, and versioned names bypass the list.
- **Exact full tool input**: rejected. Timeout, background, and description do not change file authority, and matching them loses reuse.
- **Session-only command rules**: rejected. The directory already pins execution; scope still expresses where the Operator wants the rule.
- **Directory containment for Project and Bot command rules**: rejected. Exact matching is the authority; a moved Project makes the rule stale, not broader.
- **An approval-card "trust all shell" action**: rejected. It is a footgun next to "approve once"; the API or rule management is the explicit path.
- **Migrating old token rules**: rejected. The branch is unreleased; no rule has a user.

## Consequences

- Operators get less reuse: only a repeated exact command in the same directory passes without a question.
- The shell parser, its adversarial tests, and the safe-command lists are deleted.
- Rule lists show the directory; two rules with the same command in different directories stay distinct.
- A future prefix design needs a new ADR and must answer "which effects does this prefix cover?".
- Trusting all shell is coarse and visible in the rule list; switching to `unrestricted` remains the simpler way to remove all asks.
