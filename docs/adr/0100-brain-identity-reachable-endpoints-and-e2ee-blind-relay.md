# Permanent Brain Identity, Reachable Endpoints, and E2EE Blind Relay

A **Brain** server runs in mixed environments: an Electron desktop app bound to `127.0.0.1` on an
ephemeral port, a standalone machine on a home or office LAN, a host behind Tailscale, or a cloud
server behind a reverse proxy. Previously, **Remote Computer** pairing, **Sign-in Link** generation,
and installer scripts each guessed an address from `AIFY_PUBLIC_ORIGIN` or the request origin, and a
**Worker** stored only one static URL. That caused three failures:

1. A desktop **Brain** listening only on `127.0.0.1` with an ephemeral port produced pairing
   commands that other machines could not reach and that broke on restart.
2. **Remote Computer** pairing and **Sign-in Links** could disagree on which address another device
   should open.
3. Moving between networks or restarting behind NAT broke a **Worker** bound to one hardcoded URL,
   and an unverified port could impersonate a **Brain**.

We introduce four cooperating primitives without vendor SDK lock-in:

- **Permanent cryptographic Brain Identity (`<dataRoot>/brain-identity.json`, `0o600`)**: On first
  startup, the server creates the identity atomically without overwriting an existing file. It
  generates an Ed25519 signing keypair and an X25519 key-exchange keypair, and derives a permanent
  `brainId` (`aify_br_<base64url>`). `GET /health` returns `{ ok: true, brainId, protocolVersion }`.
  With `GET /health?challenge=<nonce>`, the **Brain** also returns the nonce and an Ed25519
  signature over the domain-separated message. Every **Worker** verifies `brainId` and, when
  `brainPublicKey` is configured, rejects unsigned or wrongly signed responses before it connects.
  This blocks active replay of the public `brainId`; a legacy config without the public key falls
  back to the `brainId` check and needs a re-pair for signed verification.
- **Default-stealth Access Mode with locked LAN port and mDNS (`<dataRoot>/network-access.json`)**:
  The server starts in `loopback_only` mode (`127.0.0.1`, no mDNS broadcast). When the **Operator**
  enables LAN access, the server locks and persists a fixed TCP port (trying `18086` first and
  stepping upward on conflict), listens on `0.0.0.0`, and advertises `_aify-brain._tcp.local` over
  mDNS with `brainId`, `name`, and `v=1` TXT records. The configuration reserves a `relays[]` array
  for future **Blind Relays**.
- **Single-authority `BrainAccessService` with non-lying Reachable Endpoints**: One server service
  computes every candidate **Reachable Endpoint** as the intersection of the actual listener scope
  and discovered network paths. While listening only on loopback, LAN and local-port Tailnet
  candidates carry `reachable: false` (`unavailableReason: "loopback_only"`). Discovery filters
  Docker, VM, and link-local virtual interfaces, recognizes Tailscale CGNAT (`100.64.0.0/10`) and
  running `tailscale serve` HTTPS proxies read-only without any Tailscale SDK, and gives
  `AIFY_PUBLIC_ORIGIN` highest override precedence. Both **Remote Computer** pairing and **Sign-in
  Links** read their recommended address from this single service.
- **Multi-route `WorkerConfig v2`, `EndpointRouter`, and reserved E2EE Blind Relay slot**: Each
  **Worker** persists `{ version: 2, brainId, brainPublicKey, endpoints[], computerId, token, name }`
  atomically. On startup and reconnect, `EndpointRouter` probes candidates in priority order
  (`lan > tailnet > public > relay`), verifies `/health.brainId` and the signed challenge, switches
  automatically when the active route fails, and persists refreshed `endpoints[]` pushed by the
  **Brain** during `worker.hello` and network changes. End-to-end encrypted **Blind Relays** plug into the reserved
  `relays[]` and `relay` endpoint slots in the next milestone so relay nodes forward ciphertext only
  and never read tokens, prompts, or workspace bytes.

## Considered Options

- **Require Cloudflare Tunnel or Tailscale SDK inside the server**: Ties core connectivity to one
  third-party vendor, requires third-party accounts or daemons, and breaks offline LAN and
  self-hosted setups.
- **Guess a LAN IP even when listening on `127.0.0.1`**: Generates commands that always fail from
  another device and misleads the **Operator** instead of showing the real listener state.
- **Keep one static URL in Worker `config.json`**: Breaks whenever a laptop moves between LAN,
  Tailnet, and public or relayed routes, forcing manual re-pairing.
- **Multi-Brain offline bidirectional sync**: Introduces split-brain conflicts across **Sessions**,
  **Memory**, and approvals without solving single-Brain remote execution.

## Consequences

- **Remote Computer** pairing, installer scripts, and **Sign-in Links** share one authoritative
  endpoint model and never fabricate unreachable LAN addresses.
- Switching candidate endpoints or entering a custom origin in the pairing UI updates `install.sh`,
  `install.ps1`, CLI, and QR deep links immediately without consuming another **Pairing Code**.
- The E2EE **Blind Relay** transport (`AIFY0-342`) and Electron remote-Brain mode (`AIFY0-339`)
  consume `brainId`, `x25519`/`ed25519` public keys, `relays[]`, and `EndpointRouter` directly
  without changing the core **Worker** protocol.
