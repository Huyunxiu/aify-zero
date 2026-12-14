# A skill body stays in the message history

A skill is instruction for a whole task, and the model reads it once, when it decides to follow it. Two
parts of the context lifetime used to erase that instruction without a word. The pruner cut the middle of
a body over 8192 characters and left the opening and closing tags in place, so the body looked complete.
Compaction folded a loaded skill into the summary, and the model continued with the steps but not the
rules.

The rule: a rendered skill stays in the message history as it was written. `prune` never trims text that
starts with `<skill_content`. `compactHistory` copies every whole skill body in the region into the
checkpoint, under `<retained-skills>`, and the record carries those blocks: the projection rebuilds the
checkpoint from the record on every read, so a block held only by the message that built it is gone at
the next rebuild. A second `load-skill` for a skill the conversation still holds
whole returns one line instead of the body.

The shape is one shape. `load-skill` and a whole-file `read-file` of a `SKILL.md` both render through
`renderSkillContent`, so the pruner, the checkpoint, and the dedup check read one marker instead of a
tool name. Context Breakdown is not part of this: it still counts a skill by the `load-skill` call, so
a body that arrived through `read-file` counts as a file read.

## Considered Options

- **Put the loaded skill in the system prompt**: rejected. The prompt is sent whole with every request,
  and the prefix cache compares bytes. The first activation inside a session would fork the prefix at the
  point where the skill block landed, and every later step would pay for the whole block again.
- **Let the summary keep the skill**: rejected. A summary keeps what happened; a skill is what to do. In
  practice the summariser kept the steps and dropped the rules.
- **Trim a long skill the way other tool output is trimmed**: rejected. A body with its middle cut out
  still opens and closes correctly, so the model cannot see that instruction is missing.
- **Protect by tool name**: rejected. One skill reaches the model through two tools, and a name list
  would protect the one the model did not use. The marker travels with the text.
- **Keep the skill only in the checkpoint**: rejected. A skill loaded after the cut point is still in the
  retained segment, and a skill loaded before it is in the region. Reading both places costs less than
  reasoning about which one applies.

## Consequences

- A checkpoint can be larger than the summary alone, by the size of the skills it carries. The cap is
  four skills, which is more than a session normally loads.
- A checkpoint that carries skills is larger than the summary alone. When that payload is what stops the
  summary from being materially smaller, the checkpoint drops to the summary and names the skills it left
  out. Compaction must still make progress: a lost body costs one reload, a session that never compacts
  costs the session.
- A pruned body is not retained and not deduplicated: it no longer says what the skill asked for, so the
  next load returns it whole again.
- A whole-file read of a `SKILL.md` returns the body and not the front matter, so a caller that wants to
  edit the file reads a line range instead. A range keeps the numbered form.
- The dedup check reads the conversation instead of a side table. It costs no state, and it ends when the
  context that holds the body ends.
- After a compaction, Context Breakdown no longer lists the skill under Skills: the block is part of the
  checkpoint text, so its tokens count with the checkpoint. The instructions survive; the row does not.
