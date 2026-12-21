# Event assembly (agent-client)

It builds the `turn → step → part` tree from agent stream events. The server uses it
to decide which steps to store. The browser uses it to build the transcript that it
renders. Both use the same code.

## Structure

| Name                 | Responsibility                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `AgentTurnAssembler` | Owns the fixed handler table, the turn and step indexes, the open parts, and change tracking.                      |
| Core handler groups  | Handle the protocol events. The groups keep the source readable, but the assembler always uses the same fixed set. |

The dispatch table is fixed. `push` looks up the handler for the event type. A
`custom` event becomes an opaque `custom` part.

## Invariants

1. **`push` awaits handlers in sequence.** Event order is arrival order. `tool.input-delta` awaits the partial JSON parse, and parallel dispatch would overwrite the parse result.
2. **A streaming part opens only through `openPart`.** This appends the part to the step and records its settle action. `settle` only needs that action: text becomes `done`, and compaction removes the part and its empty step.
3. **The handler table is fixed.** There is no registration API. The client and the server always use the same handlers, so a replay builds the same transcript. Extensions send protocol events and use `api.stream` to declare `AgentExtensionPart` content.
4. **The open-part table does not hold tool parts.** A tool part has its own state machine. `settle` does not change it.
5. **The handler table is complete at compile time.** `MissingHandlers` fails the build if a protocol event type has no handler.

## Add a protocol event

A protocol event belongs to the assembly package. Make three changes; the compiler
checks one of them:

1. `src/types.ts`: Define the event type and add it to the `AgentStreamEvent` union.
2. `src/agent-turn-assembler.ts`: Add a handler to the matching handler group. If you omit it, `MissingHandlers` fails the build and names the event type.
3. If the event produces a new part: Add the part to the `AgentPart` union. Add one projection in the server (`packages/agent/src/compaction/project.ts`) and one renderer in the UI.

## Extension events

An extension does not add assembler handlers. It sends protocol events with `api.stream`
and declares `AgentExtensionPart` content. The extension part handlers in the core
table build that content.

## Checks

| Time         | Mechanism                                   | Catches                                                  |
| ------------ | ------------------------------------------- | -------------------------------------------------------- |
| Compile time | `MissingHandlers<Missing>` (`coreHandlers`) | A protocol event type with no handler                    |
| Run time     | `warnUnhandled`                             | An unknown event from a server/client version difference |
