# Feature map

One file per user-facing feature that a change can break. An acceptance pass walks the
files that the change touched. The index itself is checked against the app: an entry that
no longer opens is a doc bug, not a pass.

| Feature                                           | Entry point                                        | Scene scenario                                   | Automated check                                                                                                              |
| ------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| [Session lifecycle](session-lifecycle.md)         | `New Session` in the sidebar                       | `session-delete`                                 | `drive.ts --feature session-lifecycle`, `e2e/session-delete.e2e.ts`                                                          |
| [Composer and queue](composer-queue.md)           | the composer at the bottom                         | `slow-answer`                                    | `e2e/composer.e2e.ts`, `e2e/batching.e2e.ts`                                                                                 |
| [Approvals](approvals.md)                         | the policy button in the composer                  | `edit-then-answer`; `job-notice` for the card    | `e2e/approval-policy.e2e.ts` covers the postures and file writes only; no case drives the card, `Auto`, or `Allow Rules` yet |
| [Subagent view](subagent-view.md)                 | `?subagent=<id>` on a session                      | `subagent`                                       | `e2e/subagent-view.e2e.ts`, `e2e/subagent.e2e.ts`                                                                            |
| [Subagent approvals](subagent-approvals.md)       | the strip above the `Background Dock`              | `subagent-approval`                              | `e2e/subagent-approval.e2e.ts`                                                                                               |
| [Subagent continuation](subagent-continuation.md) | a queued Inbox Item on a subagent (API)            | `subagent-continuation`                          | `drive.ts --feature subagent-continuation`, `e2e/subagent-continuation.e2e.ts`                                               |
| [Bot Delegation](bot-delegation.md)               | `Configure` on a Bot row → `Delegation`            | any                                              | `e2e/bot-delegation.e2e.ts`                                                                                                  |
| [Delegated Bot run](delegated-bot.md)             | `Delegation` → `Selected`, then a message          | `delegated-bot`                                  | `e2e/delegation-run.e2e.ts`                                                                                                  |
| [Shortcuts](shortcuts.md)                         | `Settings` → `Shortcuts`, or the sidebar badges    | any                                              | `vp run e2e --grep "Shortcuts start a Session\|A cleared Shortcut frees"`                                                    |
| [Providers and settings](providers-settings.md)   | `Settings` at the bottom left                      | any                                              | `e2e/bots-settings.e2e.ts`, `e2e/settings-keepalive.e2e.ts`                                                                  |
| [Fork](fork.md)                                   | the split icon in an answer's action row           | by hand                                          | `packages/ui/tests/assistant-message-fork.test.tsx`, `packages/server/tests/session-fork-composition.test.ts`                |
| [Side sessions](side-session.md)                  | `/btw` in the composer, the panel tab, or `?side=` | `docs/verify-aify-zero/scenes/side-session.json` | `drive.ts --feature side-session`, `e2e/side-session.e2e.ts`                                                                 |
| [Automations](automations.md)                     | `Automations` under `New Session`                  | `docs/verify-aify-zero/scenes/automations.json`  | `drive.ts --feature automations`, `e2e/automation.e2e.ts`                                                                    |

## Keep the map honest

- Add a file when a person can reach a new surface. A new route, a new panel, or a new
  composer control counts. A new helper function does not.
- Delete a file when the surface is gone. Do not keep a file "for later".
- Name the scenario that the feature needs. The scene fixes one fake provider script for
  its whole life, so a feature that needs another script needs another scene.
- Name the automated check when one exists. A manual path without a spec is the reason this
  guide exists; say so instead of implying coverage.
