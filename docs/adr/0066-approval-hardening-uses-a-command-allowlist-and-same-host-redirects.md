# Approval hardening uses a command allowlist and same-host redirects

> Partly superseded by ADR 0067: the command allowlist and the rejection of a full-argv rule no longer apply, and the two allowlist consequences are removed below. The redirect and audit clauses remain.

The remediation of ADR 0064 and ADR 0065 needs three boundaries that a denylist cannot hold.

First, a head-only Allow Rule is offered only for the commands in `HEAD_ONLY_SAFE_COMMANDS`. Every other command needs a subcommand rule or gets no rule at all. A denylist of dangerous commands cannot close this boundary: versioned interpreters (`python3.11`), wrapper binaries (`busybox`), and unknown tools are unbounded.

Second, `web-fetch` follows a redirect only while it stays on the requested host, does not downgrade HTTPS to HTTP, and stays on HTTP(S). Any other redirect stops the fetch and names the target, so a host Allow Rule cannot be bypassed by a redirect. The Operator fetches that URL again, and the rule or the Approval Judge checks it.

Third, a failed Approval Judge audit append never changes the verdict. The approval pattern catches every throw and returns `ask`; a throw from the audit sink must not become an allow.

## Considered Options

- **A denylist of destructive commands**: rejected. Versions, wrappers, and unknown tools bypass it; the allowlist is closed by construction.
- **A full-argv Allow Rule for every command**: rejected. It removes the useful prefix behavior for safe tools and for `git status`, `pnpm test`, and `pnpm run <script>`.
- **Following every redirect and checking the final host**: rejected. The tool cannot ask mid-call, and a host rule for the requested URL would not cover the final target.
- **Letting an audit append failure end the decision**: rejected. A storage failure must not become execution.
- **Letting a head-only rule cover an unknown command**: rejected. The Operator sees one word and approves every argument that follows.

## Consequences

- A cross-host redirect costs a second fetch, so the host rule is checked again.
- A judge denial, a circuit-breaker escalation, and a judge error survive a broken audit sink.
