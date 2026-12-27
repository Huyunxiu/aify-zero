# Fake provider

A local service that answers with the chat completions protocol. A person can start it and
read the responses, and a test can start it and drive it. Both sides read the same scenario.
It stands in for the provider, not for the kernel.

**How to test with it** — the manual flow, the expected behavior of the seven scenarios,
recording and replay, and diagnosis are in
[docs/testing/fake-provider.md](../../../../../docs/testing/fake-provider.md). This page
covers the scenario format, the action table, and the parameters.

```bash
# Manual: start the service, then add a custom provider in Settings with the printed baseURL
vp run fake:provider -- --scenario retry-then-succeed

# Test: call listen(0) itself, and close when the test ends
const provider = await startFakeProvider({ scenario: "retry-then-succeed" });
```

## Scenarios

A scenario is a file in `packages/agent/scenarios/*.json`. The protocol does not shape it:
it only says what each request gets.

```json
{
  "name": "retry-then-succeed",
  "rules": [
    { "when": { "stream": false }, "answer": "Fake title" },
    { "when": { "stream": true }, "fail": 429, "retryAfter": 2 },
    { "when": { "stream": true }, "answer": "The retry succeeded." }
  ]
}
```

Rules are consumed in file order. A rule whose condition does not match is not consumed; it
waits for a later request.

| Outcome         | What happens on the wire                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------- |
| `answer`        | A streaming request gets the text in chunks; a non-streaming request gets one JSON completion.             |
| `fail`          | Returns a status code, with optional `retryAfter` / `retryAfterMs`.                                        |
| `failMidStream` | Sends `text`, then `{"error":{...}}`.                                                                      |
| `replay`        | Takes the next response from a recording and writes it unchanged; reusable until the recording is used up. |
| `reset`         | Closes the connection directly.                                                                            |
| `corrupt`       | Sends invalid JSON.                                                                                        |
| `toolCall`      | Does not answer; asks for a tool instead: `{name, args?, id?}`.                                            |

`toolCall` exists only on a streaming request: the writer sends `arguments` in 8-character
chunks and the client joins them back into JSON. A non-streaming request that gets this rule
receives a 500 that states it is unsupported; the writer does not fall back silently. The
tool result returns as part of the next request, and the next rule continues.
`failMidStream` also exists only on a stream; a non-streaming request receives a 500.

Modifiers: `slow.firstChunkMs`, `slow.chunkMs`, `hold`, `when.stream`, `when.model`. A rule
with `hold: true` keeps its response open until the test calls `provider.releaseHeld()`.
In an `answer`, `{{handle}}` becomes the newest Plugin View handle in the request. A
scenario uses it to embed the Inline View that the previous tool call returned.

## Recording

```bash
vp run fake:provider -- \
  --record https://api.deepseek.com/v1 \
  --header "authorization=Bearer $KEY" \
  --out packages/agent/scenarios/recorded/deepseek-429.json
```

Proxy mode forwards the response body unchanged and writes it to disk one response at a
time. The write finishes before the response ends, so the file already holds the entry when
the client receives the full response. Headers that determine the length of a connection
(`content-length`, `transfer-encoding`, and others) are not forwarded; the proxy frames the
response itself. After recording, replace the rule in the scenario with
`{ "replay": "recorded/deepseek-429.json" }` and the provider stops calling the real
provider. Recordings go to a directory that `.gitignore` excludes by default: they contain
your prompts and answers.

## Four pitfalls

1. **The title request consumes failures.** Session titles use the same provider and are
   non-streaming. Use `when: { stream: true }` to separate the conversation rules from the
   non-streaming rules.
2. **A mid-stream error must be `data: {"error":{...}}`.** Only then does the SDK normalize
   it into `StreamProviderError` and classify it by `statusCode` and message text; another
   shape becomes a different error.
3. **The approval id does not come from the provider.** The kernel generates it
   (`tools/execution.ts`), so a replay does not need to keep it.
4. **A replay repeats side effects.** Tools run again on the host. To avoid that, replace
   the tools with fakes too.

## Why there is no `raw`

The extension unit is "add one action". `raw` looks easier, but it turns the scenario into a
protocol sketch that no one wants to read, and readable scenarios are why the file exists.
The tradeoff is in
[ADR-0011](../../../../../docs/adr/0011-fake-provider-decouples-scenarios-from-protocols.md).
