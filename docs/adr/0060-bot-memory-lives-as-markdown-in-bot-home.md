# Bot Memory lives as Markdown in Bot Home

A session starts blank. The rules, the project instructions, and the skills are there, and every
preference and every decision from an earlier session is not. The Operator repeats them, or edits a
static file by hand. A Bot that works all day needs a place to keep what it learned.

The place is a directory of Markdown files: `<botHome>/memory`. `MEMORY.md` is the Memory Index,
and every other `.md` file is a Memory Note. The files are the only source of truth. No memory body
is copied into SQLite, and there is no vector store.

## Considered Options

- **A memory table in SQLite.** It queries well and locks well, and it hides the one thing the
  Operator needs most: the ability to read, diff, back up, and correct the memory with the tools
  they already use.
- **A vector database.** Retrieval is better for a large corpus, and it adds an embedding model,
  a second index to keep in sync, and a black box between the Operator and the notes.
- **Markdown files in Bot Home behind host-side tools (chosen).** The Operator reads the same bytes
  the Assistant reads. A backup is a directory copy. A mistake is one edit away.
- **Markdown files inside Bot Workspace.** The sandbox already mounts that directory. A shell
  command, a build script, or a stray `rm` would then reach the memory of the Bot.

## Consequences

- The Memory Directory is not in the Sandbox mount set. A session reads and writes it only through
  the memory tools, and those tools are the same for `host`, `isolated`, and `apple-container`. A
  stronger adapter never changes what a Bot remembers.
- `MemoryStore` enforces the boundary: a relative path, a `.md` suffix, and a real path inside the
  directory after symlinks are followed. A write lands through a temporary file in the same
  directory and a rename. One queue per Bot serializes every mutating call, so two sessions and a
  consolidation pass cannot interleave.
- The memory tools are not in the `mutate` Approval Class table. A `readonly` session can still
  record what it learned, and it still cannot change a workspace file or run a command.
- Deleting a Bot follows the Bot Home rule. The memory stays unless the Operator asks to remove the
  files.
- A built-in Subagent and a Delegated Bot read memory and get no write tool. Only a main session and
  a Memory Consolidation pass change a file.
