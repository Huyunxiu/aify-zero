# Approval hardening stops cross-host redirects and keeps the judge audit fail-closed

Two rules from the ADR 0064 and ADR 0065 remediation do not fit the Approval Policy matrix. ADR 0065 owns the command rule; this page owns only what a tool does around it.

First, `web-fetch` follows a redirect only while it stays on the requested host, does not downgrade HTTPS to HTTP, and stays on HTTP(S). Any other redirect stops the fetch and names the target, so a host Allow Rule cannot be bypassed by a redirect. The Operator fetches that URL again, and the rule or the Approval Judge checks it.

Second, a failed Approval Judge audit append never changes the verdict. The approval pattern catches every throw and returns `ask`; a throw from the audit sink must not become an allow.

## Considered Options

- **Following every redirect and checking the final host**: rejected. The tool cannot ask mid-call, and a host rule for the requested URL would not cover the final target.
- **Letting an audit append failure end the decision**: rejected. A storage failure must not become execution.
- **Blocking the redirect only when a host rule matches**: rejected. The Operator can add that rule after the redirect, and the fetch that already ran cannot be called back.

## Consequences

- A cross-host redirect costs a second fetch, so the host rule is checked again.
- The fetch also stops on a same-site redirect, such as an apex domain to `www`. The Assistant sees the target and fetches it, and the host rule is checked against that host.
- A judge denial, a circuit-breaker escalation, and a judge error survive a broken audit sink.
