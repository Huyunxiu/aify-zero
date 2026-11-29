# A composer draft is one module

The composer was two vendored components and a helper. A provider held the text and the
attachments. A form could run with that provider or without it. `prompt-submit.ts` took a draft
through six host callbacks. One caller used the provider path. The other path had no caller, and
it kept the file at 1,672 lines behind a file-wide lint disable.

The provider reached the form through eight `__internal` members: read the text, test emptiness,
restore text, detach, restore, and dispose attachments, test for attachments, register the file
input. Each name existed because two components had to agree about one draft without sharing it.

## Decision

One module holds the draft. `createComposerDraft` takes the limits, the error sink, and two ports:
an object URL port and a blob reader. It owns the text, the editor document, the attachments, and
the order of a send. A send takes the draft, converts the attachments, hands them to `onSubmit`,
and disposes the files. On failure it restores the draft only while the draft is still empty, and
disposes the files otherwise.

The editor pushes its text and document on every update. One `EditorPort` writes a restored
document back. The React side is a thin binding over the module, plus the block that draws the
composer.

The eight escape hatches go away. A part that needs a read reads the draft. The three attachment
steps are private to the send. The file input belongs to the block that renders it.

The draft is created above the composer, because the composer can leave the screen while its
draft must stay: a held questionnaire takes the composer's place, and the reader's text and
attachments come back with it.

## Considered Options

- **Keep the provider and remove only the local mode.** Smallest diff. The eight hatches stay,
  because the provider is still a second component that must reach the form and the editor.
- **Keep the draft in React state inside the composer.** No new file. The attachment and blob
  lifetime could then be tested only by rendering a DOM, and this package has no DOM test
  environment.
- **Add jsdom and Testing Library and keep the state in the components.** The tests would drive
  the real component. A rendered component still cannot observe `revokeObjectURL` without
  replacing the global, and the suite would gain a DOM environment that no other test uses.
- **Read the text from the editor at send time.** This is the current behaviour under another
  name. It keeps two copies of the text that have to agree, which is why `__getText` existed.

## Consequences

- The draft is tested in the node environment: a real `File`, a recording object URL port, and a
  blob reader that returns a known string.
- The word "internal" leaves the code. There is no other module to hide from.
- `prompt-input.tsx` and `prompt-input-tiptap.tsx` are gone, and the package no longer ignores
  them in lint or format. Their 84 exported names come down to the ones the composer and the
  three toolbar selectors use.
- The composer decides when a send is possible. The session says whether a model is chosen, and
  the empty state comes from the draft. The form no longer queries its own submit button.
- The limits of a draft — its accepted types and its size ceiling — arrive with the draft, not
  with the composer, because the draft outlives the composer. The file input reads the same
  limits from it.
