# Environment

What this repository needs besides `node_modules`, and what to do when a check fails in
files a change never touched.

## Install

```bash
CI=true vp install --frozen-lockfile
```

A plain `vp install` stops when it must rebuild `node_modules`:

```text
ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY
```

It asks for a terminal to confirm the removal, and an agent shell has none. `CI=true`
answers that question once, for this command. `--frozen-lockfile` keeps the lock file as it
is, so the install cannot change a dependency either.

## Vite+ CLI

Use `vp --version` and `vp run doctor` for setup diagnostics. The generated checklist names
`vp env doctor`, but the currently pinned Vite+ CLI has no `env` command.

If `vp run -r build` reports `Cannot find module 'typescript'` while
`node_modules/typescript` exists, the global `vp` binary cannot load the project's optional
TypeScript peer. Run the same task with the project-local binary:
`pnpm exec vp run -r build` (or `pnpm exec vp run ready`). This command works on macOS,
Linux, and Windows.

## Native packages

Three dependencies ship one package per platform:

| Dependency         | What it does                    | Directory              |
| ------------------ | ------------------------------- | ---------------------- |
| `sharp`            | decodes images for attachments  | `node_modules/@img`    |
| `@libsql`          | native binding for the database | `node_modules/@libsql` |
| `@lydell/node-pty` | native binding for the terminal | `node_modules/@lydell` |

They are optional dependencies. An install that skips optional packages leaves them out
and reports no error. The same gap then looks like four unrelated failures:

| Symptom                                    | Where                                                                                                                  |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| around 120 type errors                     | `packages/agent/src/attachments/`                                                                                      |
| 15 failed tests                            | `attachments/normalize.test.ts`, `tools/read-file.test.ts`                                                             |
| a failed build task                        | `scripts/stage-server-dist.ts`, "sharp platform packages missing"                                                      |
| `vp run -r build` cannot find `typescript` | a local install missing TypeScript, or a global `vp` without its optional TypeScript peer (see [Vite+ CLI](#vite-cli)) |
| the database or the terminal cannot load   | at run time                                                                                                            |

None of those files is the change. `vp run doctor` names the absent package and the command
that installs it.

## The terminal PTY

A restricted sandbox can block PTY creation even when `@lydell/node-pty` is installed.
The terminal tests then fail to start a shell with `posix_openpt`, `out of pty devices`, or
`forkpty(3) failed`. They skip on those errors, because the code under test did not fail.
Run the terminal tests outside the sandbox, or let CI run them, to prove the terminal path.

`vp run doctor` starts and stops one short PTY when the package is present. It reports a
blocked PTY as a runtime warning, not a missing package.

## The browser

`vp run e2e` needs Chromium. It does not live in `node_modules`; Playwright keeps it in its
own cache, or in `PLAYWRIGHT_BROWSERS_PATH` when that variable is set. `vp run doctor`
reads the same two places.

The e2e config and verification scripts call `configurePlaywrightEnv()`. They use
`.e2e/browsers` when it exists in the current checkout, then in the main checkout of a
worktree. On Linux, they also use `.e2e/sysroot/usr/lib/x86_64-linux-gnu` when it exists.
An explicit `PLAYWRIGHT_BROWSERS_PATH` or `LD_LIBRARY_PATH` value takes precedence. Each
operating system needs its own browser install.

```bash
vp exec playwright install chromium
```

A Linux machine that cannot install the browser needs the manual steps in
[`docs/testing/e2e.md`](../testing/e2e.md).

## Container Isolation Tier

The Local Computer reports `container` in `supportedIsolationTiers` only when the macOS
Apple container probe succeeds. The CLI can be installed while its service is stopped, and
a container run then fails with:

```text
Ensure container system service has been started with `container system start`.
```

Check and start the service before a container Isolation Tier acceptance:

```bash
container system status
container system start --disable-kernel-install
```

Stop the service after the pass:

```bash
container system stop
```

`vp run doctor` does not check the container service.

## What doctor does not check

It reads package directories, starts one short PTY probe, and checks whether a global `vp`
launcher can resolve TypeScript through its `NODE_PATH`. It does not run a model, start a
server, check the container service, or look at configuration. A fresh CI install has every package, so CI does not
run it; a local machine that disagrees with CI is where it helps.
