# Coding standards

The implementation agent does not read this page: it works from `AGENTS.md`. This page
holds the judgement rules for review.

Mechanical rules do not live here: `vp check` and `vp run ready` stop format, lint,
type, and migration drift. Written text for those rules would only go stale. What remains
is what a linter cannot judge.

## Check the glossary first for a name

Give a new concept one word in the matching package `GLOSSARY.md` first, then use that
word in code. The review question is "is this word in the glossary", not "is this word
good".

One thing must not have two words. In the session loop, `handoff` is inbound and
`delivery` is outbound; a place that mixes them is wrong. A rename covers test names,
documents, and comments too. A half-old word is worse than a wrong one.

## One directory, one concept

A directory name says what it holds. When it stops fitting, first ask "did two concepts
get put in one directory", not "can the directory get a wider name".

Counterexample: the tray once lived under `notifications/`, but it is not a notification.

## One authority per judgement

When the same rule is written in two places, review asks which place is the authority.
Delete the copy when one can go. When two places must stay, state in the code why they
cannot merge.

Counterexample: the delivery condition exists only in one SQL query; the dispatcher does
not judge it a second time.

## Tests against the seam

A test proves the seam in its name. When hand-made data feeds the function under test,
ask "does the real input look like this" — the outbox body read at the wrong level is the
cost of this mistake: the fake data is right, and the real data is wrong.

Use the public client, service, or API call when it can create the same state. Write a
row directly only when no seam exists, and say why the test premise needs the direct write.
Server tests start from `packages/server/tests/helpers.ts`. A storage-unit test opens its
database and store with `openTestStore` from that file.

A listener, callback, or port wired at the composition root is proven through that root: at
least one test exercises each wired event path, not only a callback handed directly to the
unit.

When a change deletes a module or a test fixture, read every branch in the old module and
every caller that used it. A replacement test file does not prove those branches still
have a test.

An assertion must fail when the value is missing. `a?.b !== null` is true also when `a`
is `undefined`; a nullable value needs a missing counterexample, or that line is
decoration.

A UI acceptance assertion names the user-visible result: a measured contrast ratio, a
pixel difference, a panel or row bound, a persisted read-back, or a visible element. Do
not assert a CSS implementation threshold that matches the current code, such as an alpha
range that matches the current fill. That threshold can pass while the interface still
fails the requirement. Measure text contrast with the shared helper,
`docs/verify-aify-zero/scripts/contrast.ts`, instead of copying a local approximation.

When a case stays alive by a longer delay or by writing a row directly into the database,
state the premise and assert it: the premise is part of the test, and a broken premise
must fail on the premise, not on an unrelated wait.

A seam that returns promises can leave one rejected when a caller returns early. Attach
a rejection handler to every returned promise before the caller starts to read a stream
or await another result. A regression test for that path must delay the rejection until
the read starts and must assert that no `unhandledRejection` event occurs; a helper that
attaches the handler before the test reaches the path hides the defect.

When a change moves a lock, registration, or settlement boundary, list each failure
window around it before the change and test every window: `onFinish` before
registration, a rejection before registration and after registration but before the
marker lands, and a peer decision while the run has left the registry but settlement is
not done. Each window asserts which owner holds the lock or handle, which write
survives, and which release runs once. A peer decision is a start, handoff, approval,
or stop. Live acceptance does not replace these tests.

For each new branch or guard, run one mutation in a scratch copy: a branch whose removal
keeps the tests green is a test gap. Assert the owner and the final state, not only that
the promise resolves.

## Decisions live in ADRs

Write a decision with two or more candidates and one chosen candidate into `docs/adr/`,
with the rejected options and the reason. Review asks "does the reason still hold", not
"is the conclusion right".
