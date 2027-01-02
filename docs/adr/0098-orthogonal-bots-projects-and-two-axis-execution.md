# Keep Bots and Projects orthogonal and split execution into Computer and Isolation Tier

Previously, **Bot** stored `defaultProjectId`, `workspaceDirOverride`, and a flat OS-specific
sandbox adapter enum (`host`, `isolated`, `apple-container`). In a multi-**Computer** system,
coupling a **Bot** to a local project or OS-specific adapter creates conflicting states (such as a
**Bot** bound to a Windows **Project** while configured for a macOS computer or `apple-container`)
and blocks cross-OS portability.

We make the domain model strictly orthogonal during Beta:

- **Decouple Bot from Project**: Remove `Bot.defaultProjectId` and `Bot.workspaceDirOverride`. A
  **Project** binds strictly to one **Computer** with directory paths validated by that
  **Computer** (allowing a macOS Brain to manage Windows `C:\...` projects). A **Bot** owns persona
  and capabilities plus an optional default **Computer** used only when no **Project** is attached.
- **One deterministic target formula**: Every **Session** and **Automation** resolves its target
  **Computer** as: attached **Project**'s **Computer** → explicit **Computer** choice (project-less
  only) → **Bot** default **Computer** → **Local Computer**. A **Session** locks its `computerId` at
  creation.
- **Two-axis execution (`Computer × Isolation Tier`)**: Replace flat adapter names on **Bots** with
  OS-agnostic **Isolation Tiers** (`inherit`, `direct`, `os`, `container`). Each **Computer**
  reports its supported tiers on handshake and maps tiers to concrete local adapters. Cross-OS
  **Delegated Bot** clamping compares tiers monotonically (`direct < os < container`), clamping
  upward to a supported stricter tier or failing closed if none exists.
- **Computer-scoped safety**: Persist sandbox **Physical Ids** in SQLite for restart recovery and
  orphan cleanup, layer environment variables as `Computer.env` overridden by `Bot.env`, and bind
  **Bot**-scoped `command` and `path` **Allow Rules** to `computerId`.

## Considered Options

- **Keep `Bot.defaultProjectId` as a mutually exclusive default alongside `defaultComputerId`**:
  Still ties a reusable **Bot** (and **Bot Templates**) to one machine's directory and adds override
  precedence ambiguity during **Delegated Bot** launches.
- **Keep flat adapter names (`host` / `seatbelt` / `bwrap` / `apple-container` / `docker`) on Bot**:
  Breaks whenever a **Bot** runs on a **Computer** with a different OS.

## Consequences

- Updates ADR-0032 by removing `Bot.defaultProjectId` and `Bot.workspaceDirOverride`; session
  creation UI handles convenience shortcuts (starting a session from a **Project** pre-selects that
  **Project** and its **Computer**).
- Future **Docker** support drops cleanly into the `container` **Isolation Tier** on macOS, Linux,
  and Windows without changing **Bot** schemas.
- **Delegated Bots** can execute on their own **Computer** when launched without inheriting a
  parent **Project**, enabling parallel cross-OS orchestration.
