# Storybook is a local workbench inside the UI package

The session bottom area combines the `Composer` with a missing-model alert, queued inbox
items, the `Background Dock`, a `Questionnaire` takeover, busy steering and follow-up
controls, a stop menu, and the `Context Occupancy` gauge. Each part has many visual and
interactive states. A live session reaches few of them, and a contrived backend flow is
slow. A developer must see an error state, a near-full window, a narrow layout, a second
`Palette`, or an overflowed translation without such a flow.

## Decision

- **Storybook lives in the UI package.** The configuration is in
  `packages/ui/.storybook`, and a story is next to the block or component that it
  demonstrates. A change to a block is one directory away from its story.
- **A story is pure and offline.** A story gets plain props and fixture data. It uses no
  network mock and no router mock. A seam that needs the router or a query is a sign of a
  block that must first take the value as a prop.
- **Fixtures stay in the configuration area.** Shared builders live in
  `packages/ui/.storybook`, not in the production source. They never enter a production
  export or bundle.
- **The workbench is local, with one CI exception.** `storybook` runs from the repository
  root and delegates to the UI package. `build-storybook`, Storybook test runners, and
  visual snapshots stay out of `vp run ready` and out of CI. Because the desktop update
  stories cover many visible states, the e2e CI job starts the workbench for one
  Playwright smoke test of them.
- **`vp check` covers the configuration and the stories.** The UI package TypeScript
  configuration includes both, so a renamed prop or a changed signature fails the check.
- **Core tools and the accessibility addon only.** Controls, Actions, and Viewport come
  from Storybook core. `@storybook/addon-a11y` adds the contrast and label checks. The
  documentation addon stays out, because MDX bundling costs build time and the stories
  themselves are the documentation.

## Considered options

- **A separate app package.** It keeps the UI package free of Storybook
  devDependencies. It also puts every story far from its block, and it needs a second set
  of workspace aliases that drifts from the UI package.
- **Network and router mocks in stories.** A mock lets a connected view render. It also
  hides the coupling that makes the view hard to test, and each mock becomes a second
  definition of the protocol.
- **Every Storybook check in CI.** A story build and a test runner for every story add
  minutes to every change, and they fail on bundling problems that a developer finds in
  one local run.
- **The documentation addon.** MDX pages cost a heavier build and a second place to
  describe one block.

## Consequences

- A block shows every state from plain props. Two seams left the session for that reason:
  `ContextOccupancy` takes a `Context Breakdown` value directly, and the `Background Dock`
  asks its context for the subagent selection instead of reading the router.
- The session bottom area is the pure `SessionComposer` block, so its composite states
  render offline.
- A new story uses the shipping global stylesheet and the theme, language, tooltip, and
  toast providers. The toolbar switches the `Palette`, the mode, and the language.
- Storybook is a developer tool. It is not a deployment target, and it is not a general
  test suite.
