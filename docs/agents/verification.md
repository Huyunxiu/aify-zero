# Verification

This file is the single authority for this repository's verification policy. `AGENTS.md`
points here. When another document or skill summarizes the policy, or gives a different
default, this file wins.

## The fast check and the full gate

Use the fast check in the repair loop. Use the full gate after the code is frozen.

| Item                                          | `vp run verify:changed`            | `vp run ready`                                                              |
| :-------------------------------------------- | :--------------------------------- | :-------------------------------------------------------------------------- |
| When                                          | In the repair loop, after each fix | Once after code freeze and before Ready; or a green CI run at the same HEAD |
| Migrations                                    | Yes                                | Yes                                                                         |
| Documents, comments, paths, stories, glossary | Yes                                | Yes                                                                         |
| `vp check`                                    | Yes                                | Yes                                                                         |
| Type checks                                   | Yes                                | Yes                                                                         |
| Tests                                         | `vp test --changed main`           | `vp test`, all tests                                                        |
| Build                                         | Worker bundle only                 | Worker bundle, then `vp run -r build`                                       |
| E2E                                           | No                                 | No                                                                          |
| Final gate                                    | No                                 | Yes, for local checks                                                       |

### `vp run verify:changed`

Run this command in the repair loop after each fix:

```bash
vp run verify:changed
```

It runs these checks in this order:

- `vp run db#db:check`
- `vp run check:docs --base main`
- `vp run check:comments --base main`
- `vp run check:docs:paths --base main`
- `vp run check:verify-guide --base main`
- `vp run check:stories --base main`
- `vp run check:glossary --base main`
- `vp check`
- `vp run -r typecheck`
- `vp run @workspace/worker#build`
- `vp test --changed main`

The command list lives in `scripts/run-gates.ts`. It covers migration drift, document
copies, comment language, document paths, stale verification-guide claims, stories, the
glossary, format and lint, type checks, the Worker bundle build, and the tests that the
change touches against `main`. It does not run `vp run -r build`, the full `vp test`, or
e2e. It is not the final gate.

### `vp run ready`

`vp run ready` runs the same checks, builds the Worker bundle before the full `vp test`, and
adds `vp run -r build`. It does not run e2e. CI runs this task with `--base <sha>` so the
changed-file checks read the pull request base commit.

Run `vp run ready` once, after code freeze and before you mark the PR Ready. Or use a green
CI run at the same HEAD. Do not run it after each fix.

### UI changes: run the e2e cases before Audit

When a change touches a UI surface, run its e2e case before the Audit gate. The
"Cases by surface" table in `docs/testing/e2e.md` names a starting case for each surface.
Start one case with `vp run e2e e2e/<file>.e2e.ts`.

When a change adds or changes an e2e case, map the case in both the "Cases by surface"
table in `docs/testing/e2e.md` and the feature map in
`docs/verify-aify-zero/features/README.md`. `check:verify-guide` fails when either
mapping is missing.

A server route, tool, or Sandbox action that a UI view calls is part of that UI surface.
When a change touches that path, run the view's e2e case before Audit.

`check:verify-guide` also requires each pickable Session Panel view in
`packages/ui/src/blocks/session-panel/views.tsx` to name a browser e2e case that is mapped
in both acceptance entry points, or to carry an explicit reason in
`scripts/e2e-guide-coverage.ts`. A new pickable view without a case or a reason fails the
check.

When an acceptance criterion names a verification artifact (for example, "UI E2E for
Files/Changes/Terminal"), the Spec review and Audit must cite the repository file and its
`N passed` line for that artifact. When no such file exists, record a Must-Fix finding or
write the missing artifact into the issue as a Follow-Up before the gate passes.

The final `N passed` line is part of the Audit evidence. A green `verify:changed` or
`vp run ready` does not replace it: those commands do not start the browser or the API
process. While the case has not run, the Audit surface table marks that row `UNEXECUTED`,
not `PROVEN`.

### Keep gate logs out of the conversation

Write a gate run to a file and quote only the failing assertion and the summary line. Do
not paste the full test, E2E, or error-context output into the conversation. For a failed
E2E case, read its assertion and the relevant part of `error-context.md`; open `trace.zip`,
screenshots, or the whole log only when that small view is not enough.

Do not lower the final gate. The full checks, the relevant e2e cases, and live acceptance
are all required.

### Evidence must be reachable for reviewers

Do not cite a path under the ignored `.e2e/` tree as the only acceptance evidence in a PR
or an issue. A reviewer cannot open that file, and worktree cleanup deletes it. Attach the
report, screenshots, or logs to the PR or issue, or paste the decisive output lines into the
PR or issue body. A committed verification script may be cited by path when it regenerates
the evidence. For Linear, upload the report and screenshots with the file upload tool and
post the returned markdown in a comment. For GitHub, paste the decisive output lines and
link the Linear comment when images are needed.

### Scratch probes under `.e2e`

Vitest ignores `.e2e/**` by default, so audit probes and evidence do not enter routine test
runs. To run one scratch probe, opt in for that command only:

```bash
AIFY_TEST_SCRATCH=1 vp test run .e2e/reports/<probe>.test.ts
```

Use the flag only for the explicit probe path. Do not add it to `vp run verify:changed`,
`vp run ready`, or CI.

### Baseline failures

A failure in a file the change did not touch is not proof that it is pre-existing. Before a
report calls a failure baseline, prove the same failure on a clean base commit:

1. Record the current branch and `git rev-parse HEAD`.
2. Create a clean worktree at the merge-base or `main`:
   `git worktree add --detach .e2e/baseline <base>`.
3. If the worktree has no dependencies, run `CI=true vp install --frozen-lockfile` in it, then
   run the same failing test file with the same command.
4. Save both logs. Quote the base commit, the same test names, and the same failing
   assertions from each log.
5. Remove the temporary worktree with `git worktree remove .e2e/baseline`.

If the failure does not reproduce on the clean base, it is not a baseline failure. Keep it in
the gate and fix it. If it does reproduce, report it separately from this change and do not
count it as a defect introduced by this change.

## Findings and gate rounds

Each finding is **blocking** or a **follow-up**. Only blocking findings stop a gate.

A finding is blocking when it is:

- a real product defect;
- an unmet acceptance criterion;
- a data-loss or security problem; or
- a gap that leaves changed behavior unverified.

Follow-up findings include extra test coverage, naming, style, optional refactoring, and
extra document suggestions. Record each follow-up and continue. Do not open a review round
for it.

This split does not lower `CODING_STANDARDS.md` or the acceptance criteria.

Each gate has one review round by default. The hard limit is two rounds.

After a fix, re-review only the blocking findings that the original review reported and the
regressions that the fix introduced. A new finding outside that scope is a follow-up
finding. It does not add a round.

The `2/2` stop rule stays. If two fixes fail on the same premise, run the Premise Attack
test from `/remediate`. If the premise is still blocked at `2/2`, pause and escalate.

Use the Evidence Invalidation Matrix in the `/remediate` skill. The common rows are:

| Change         | Gates to re-run                                                                       |
| :------------- | :------------------------------------------------------------------------------------ |
| Tests only     | `Audit` only                                                                          |
| Documents only | No `Audit` or `Accept`; also re-run `Accept` when a runnable command or guide changed |
| Product code   | Delta `Review` -> `Audit` -> `Accept`                                                 |

Delta `Review` reads the change since `<pre-remediate-sha>`. A broad product change starts
at a scoped `Clean`, then delta `Review`. The full matrix in `/remediate` is the authority
for the other cases.

After code freeze, `Audit` and `Accept` can run in parallel on the same surface checklist.
If `Audit` finds a must-fix item, re-run only the acceptance items that the fix can affect.

## Early draft PR

When you have authorization to push (`auto-pr`, or an explicit instruction), push the
branch and open a draft PR after the first buildable commit. The full CI checks run there in
parallel with the later gates. Update the draft PR as the branch changes.

Mark the PR Ready only after every gate passes and CI is green on the same HEAD. Never
merge a PR automatically.

## Subagent constraints

Each subagent kickoff must make it read this file first, including a kickoff from a
general skill:

> Read `docs/agents/verification.md` before anything else.

Unless the kickoff explicitly requires it, a subagent must not run `vp run ready` or the
full `vp test`. It runs only the checks that the kickoff names. It marks each check that it
did not run as `INCONCLUSIVE`.

Write the detailed output to a file. Return only a short summary. Do not expand the scope of
the kickoff. Report a new issue outside that scope as a follow-up finding. Keep long logs
out of the main context and keep reports short, so the work does not need repeated context
compaction.

## Safety rules

These rules never change:

- Do not lower the final gate.
- Do not merge automatically.
- Do not skip required acceptance.
