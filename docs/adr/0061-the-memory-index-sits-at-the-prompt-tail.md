# The Memory Index sits at the prompt tail

Bot Memory is injected, not fetched. The Assistant must know the Operator's preferences and the
map of the notes before it decides what to do, without a tool call first. The prompt is one string,
and a provider caches its prefix: the first byte that differs ends the shared prefix.

`MEMORY.md` changes often, and a session must not pay to re-prefill the rules, the project
instructions, the skills, and the tools because the index changed. The index therefore runs at
priority 110, after `This session` at priority 100, and the extension loads one snapshot in
`init`. That is the rule of ADR 0029 applied to one more value that changes on its own.

## Considered Options

- **Put the index beside the project instructions.** It is stable only while the Operator does not
  write a note. Every edit then forks the prefix near the top.
- **Read the index on every step.** The prompt would follow each write, and two steps of one Run
  would read two different prompts.
- **Snapshot once per Run at the tail (chosen).** The prefix stays stable inside a Run, and a change
  shows on the next Run.
- **Inject the whole Memory Directory.** The prompt would carry every note, which is the cost the
  index exists to avoid. The Assistant reads a note when it applies.

## Consequences

- A write by `memory-write`, `memory-edit`, or `memory-delete` reaches the prompt on the next Run.
  Inside the current Run the Assistant reads the file again when it needs to.
- The snapshot is bounded at 200 lines or 25 KB, whichever comes first. A larger index is cut on a
  line boundary and ends with one notice that tells the reader to move details to a note.
- The Context Breakdown reads the `memory:index` section as a sixth category, so the Operator sees
  how many tokens the index holds. That category does not exist when the section is absent.
- Guidance about what belongs in memory is part of the same section. It tells the Assistant to keep
  durable items and to leave out source code and the state of one task.
