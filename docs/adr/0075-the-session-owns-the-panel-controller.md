# The session owns the panel controller

The Session Panel draws tabs beside the conversation body. Its tab state lived
in `SessionPanel`. The Session passed each command as a request prop with a
counter, and an effect in the panel copied that prop into the reducer. The
Conversation also reported background activity and the named subagent's
identity upward with effects. One action then crossed two components, and one
of those reports had caused a render loop before (commit `025784fb`).

## Decision

- **`Session` owns one panel controller.** `usePanelController` holds the tab
  state and the open state. It exposes commands for a file, the Activity View,
  an Artifact, a Side Session, and a subagent. The Session, the Conversation,
  and the panel call these commands directly.
- **The address stays in `useSelectionAddress`.** The controller opens the tab
  that an address names when the session mounts. It also opens the tab when a
  later address names a record, including Back and Forward. A closing tab
  clears the address only when the address names that tab.
- **One conversation client serves the page.** `Session` owns the client from
  `useConversationClient`. `Conversation` binds the record slices it draws with
  `useConversationSession`. `Session` builds the background activity value from
  the same client with `useSessionActivityValue`. `SessionPanel` resolves the
  title and the Delegated Bot of a subagent tab from that client's turns.
- **A tab is a union of its view.** `PanelTab` is a discriminated union keyed
  by `view`. Each variant carries only its own state. The Artifacts list tab
  carries the request from a chat link. The list reports an unavailable
  Artifact and clears the request through a command. `ArtifactsView` has no
  nonce and no request-sync effect.
- **Only the active Artifacts tab keeps a request.** The reducer clears an
  unopened request when its tab stops being active or the panel closes. A chat
  link selects the Artifacts view and highlights the row. A click on the row
  opens the detail tab with the pinned revision.

## Considered Options

- **Keep the request props and effects in SessionPanel.** Every command would
  still need a prop, a counter where a repeated click matters, and an effect.
  The Session and the panel would still hold two copies of the panel state.
- **Move the resizable layout into Conversation.** The body is shared with a
  Side Session that has no panel. That move would put the layout owner inside
  the shared body and add a layout branch to it.
- **Keep the panel reducer in a module-level store.** The store would outlive
  the mounted Session and need its own reset rules. ADR 0027 keeps one Session
  mounted per address, so the controller can live with that Session.
- **Keep the conversation client inside Conversation.** The panel would then
  need another stream or a report from the body. A second stream would duplicate
  the connection; a report is the effect this decision removes.

## Consequences

- The five request props of SessionPanel and the seven effects that copied them
  into state are gone. ADR 0027, ADR 0035, ADR 0055, and ADR 0059 still hold.
- The Conversation no longer reports activity or subagent state upward. Its
  snapshot does not bind the activity slices, so an activity change does not
  re-render it. `SessionComposer` reads the activity value from context.
- The controller applies an address change during render with state updates.
  The reducer makes a repeated open idempotent, so StrictMode does not open a
  second tab. `session-panel-controller.test.tsx` covers that path.
- A subagent tab opened inside a Side Session still reads its identity from the
  host record. If the host record does not name that subagent, the tab falls
  back to "Subagent" and the host Bot. A fix needs an identity source for the
  Side Session record.
- Tests sit at the new seams. `session-panel-tabs.test.ts` covers the reducer
  and the Artifact request lifecycle. The panel E2E cases prove the live flows.
