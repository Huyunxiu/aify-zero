# Providers and settings

Settings holds the providers, the MCP servers, and the app-wide choices. This file covers
the provider list, the model list under a provider, and the two ways a person reaches them.

## Sub-features

- Global Settings has five sections: `General`, `Appearance`, `Shortcuts`, `Providers`,
  `MCP servers`. Each is a route under `/settings/`.
- Providers: `Add provider` opens a dialog with two steps, `Connect provider` and
  `Choose models`. The first step holds the preset picker, `Protocol`, `API URL`, and
  `API key`. The second step fetches the provider's model list automatically. A provider
  row opens its editor in place; that editor switches the provider active and deletes it.
- Models: The second step and the edit dialog's `Add models` popover share one picker. It
  fetches the list when it opens, filters it from the search field, and accepts a model id
  when the list has no exact match. A model carries its input kinds; the session refuses an
  input kind that the model does not accept.
- A key can come from the environment. The editor then says
  `Key from environment: <NAME>` under `API key`, and no key is stored.
- Bot settings: a Bot's row menu offers `Configure`. The sections are `General`, `Model &
Prompt`, `Skills`, `Memory`, `Delegation`, `MCP servers`, and `Tools & Runtime`.

## How to get to it (user POV)

Press `Settings` at the bottom left. The settings sidebar shows the five sections; press
`Providers`. The scene's seeded provider is already there: the row says `Fake` and
`1 model`, and both are active. Open the row to see `fake-fast`.

`Add provider` opens the dialog. Pick a preset or leave `Custom`, fill `Name`,
`API URL`, and `API key`, then press `Next`. The second step fetches the list. Select the
models to keep, then press `Create provider (<n> models)`. `Save without models` saves the
connection before it has a model. `Add models` opens the picker popover and fetches the
list; select the models to keep, then press `Add <n>`.

The Bot path starts at the Bot name in the sidebar: open its row menu and choose
`Configure`.

## Driving it with the scene

A provider pass needs no model, so the default scenario is enough:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario edit-then-answer
```

Manual path:

1. Open the Sign-in Link, press `Settings`, then `Providers`.
2. Right: `Fake`, `1 model`, and the `Add provider` button.
3. Press `Add provider`. `getByPlaceholder("e.g. OpenRouter")` names the provider,
   `getByPlaceholder("https://api.example.com/v1")` the API URL, and
   `getByPlaceholder("e.g. sk-...")` the key.
4. Press `Next`. The second step fetches the list. Press `Save without models`. The new row
   appears with the name you typed and no model.
5. Open the row. Press `Add models`; the popover fetches the list. Select `fake-fast` and
   press `Add 1`, then press `Save`. The row says `1 model`.
6. Press `Delete provider` in the editor footer, then `Delete`. The footer asks
   `Delete this provider?` while it holds no models, and `Delete it with <n> models?` once it
   does.

For the primary path, create another provider: select a model in the second step and press
`Create provider (1 model)`. If the API URL does not answer, the second step shows an error.
Type a model id into the search field to continue.

Right for a pass: every mutation survives a reload, and the seeded `fake-fast` provider and
model still exist, so the next session can send.

The same path as headless cases:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/settings-keepalive.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/bots-settings.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/provider-settings.e2e.ts
vp exec playwright test --config e2e/playwright.config.ts e2e/provider-models.e2e.ts
```

## Gotchas

- Deleting a provider deletes its models. A model picker that still lists one after the
  delete is a bug.
- A key can be an environment variable name. When the editor says
  `Key from environment`, the key is not in the database; do not expect it to show a value.
- The Bot row menu opens from anywhere in the row. The automated case right-clicks the
  avatar (`row.locator("span[aria-label]").first()`), then chooses `Configure`.
- `Back to app` returns to the session. A settings pass that ends on the settings page
  leaves the app in a state the next pass does not expect.
- The scene owns its data directory. A provider added here disappears when the scene stops;
  that is isolation, not a lost write.
