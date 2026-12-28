# Guidelines

1. Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.
2. Fix a bug at its cause, reasoning from first principles and established best practice. Do not patch over the symptom.
3. Reply in the language of the user's message.
4. Write English text — docs, comments, commits — in ASD-STE100 Simplified Technical English. Always read GLOSSARY.md files, and use their ubiquitous language.
5. Explain at ELI5 level by default. Give more depth only when I ask.

<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] In the repair loop, run `vp run verify:changed` after each fix. It runs the migration,
      document, comment, path, story, and glossary checks, `vp check`, type checks, and the changed
      tests. It does not run the build, the full test suite, or e2e. It is not the final gate. See
      [docs/agents/verification.md](docs/agents/verification.md).
- [ ] Do not run `vp run ready` after each fix. Run it once after code freeze and before you mark
      the PR Ready, or use a green CI run at the same HEAD. Run the e2e cases for a UI change. The
      full checks, the relevant e2e cases, and live acceptance are all still required. Do not lower
      the final gate.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

## Environment

`CI=true vp install --frozen-lockfile` installs without a terminal; a plain `vp install`
stops when it must rebuild `node_modules`. When a check fails in files the change did not
touch, run `vp run doctor`: it names the missing native package or browser and the command
that fixes it. Use `vp --version` and `vp run doctor` for diagnostics; the generated
checklist's `vp env doctor` command is not present in the pinned CLI. If a build task cannot
load TypeScript through the global `vp`, run it with `pnpm exec vp`. See
`docs/development/environment.md`.

What a person must prove in a browser, and the scene each proof needs:
`docs/testing/subagent-acceptance.md` and `docs/testing/session-client-acceptance.md`.

To run one end-to-end case: `vp run e2e e2e/<file>.e2e.ts` (do not put `--` between the task
and the path). The browser and its libraries live under `.e2e/`; the e2e config finds the
repository copy in worktrees automatically. See `docs/testing/e2e.md`. For the workbench and
a story screenshot, see `docs/development/storybook.md`.

## Agent skills

### Issue tracker

Issues live in Linear, workspace `Aify0`, team `AIFY0`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical roles. Four map to same-named Linear labels; `wontfix` means state `Canceled`. See `docs/agents/triage-labels.md`.

### Domain docs

Multi-context: a root `GLOSSARY-MAP.md` points at one `GLOSSARY.md` per app and package. See `docs/agents/domain.md`.

### Commit messages

Use Conventional Commits. The `commit-msg` hook rejects a message that breaks the rules. Put the Linear key in the `Refs:` footer, not in the subject. Do not use `git commit --no-verify`. See `docs/agents/commit-message.md`.

### Pull request evidence

The Evidence section must include `- **Uncovered:**` copied from the latest acceptance report's `Uncovered Scope`. Label it as the acceptance-time record. Put any later final gate in a separate dated `Post-acceptance final gate` section; make its relationship to the Uncovered line explicit.

### Language

Every document is English and has a Chinese copy. A new or changed code comment is English; a comment a change does not touch keeps the language of its file. See `docs/agents/language.md`.

### Review

Judgement calls only: naming from the glossary, one concept per directory, one authoritative rule, tests against their seam. See `CODING_STANDARDS.md`.

### Verification

The verification policy is in [docs/agents/verification.md](docs/agents/verification.md).

### Design

The interface uses declarative CSS themes built on `--aify-*` Theme Tokens, so a component names a role and never a colour. Read `DESIGN.md` before writing or changing a component, choosing a shadow, or adding a theme.

### UI SDK

Before you use `ui-sdk`, follow the `ui-sdk` skill if it is installed, and read `node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `node_modules/@ui-sdk/react/docs/core.md` by heading and read `node_modules/@ui-sdk/react/docs/rendering.md`.
