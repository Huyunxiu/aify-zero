# Add a theme

A **Theme** is a declarative CSS file under `packages/ui/src/theme/themes/` that supplies
every `--aify-*` **Theme Token** and optional `UI Part` styling for one or both **Modes**.
See [ADR-0067](../adr/0067-declarative-css-themes-and-ui-parts.md) for the contract and
surface model.

## 1. Create the CSS file

Create `packages/ui/src/theme/themes/<id>.css`.

- For a single-mode theme, declare all required `--aify-*` tokens under
  `:root[data-theme="<id>"], [data-theme="<id>"]`.
- For a dual-mode theme, declare light tokens under `:root[data-theme="<id>"],
[data-theme="<id>"]` and dark tokens under `:root[data-theme="<id>"].dark,
[data-theme="<id>"].dark`.
- Include all color, shadow, surface optics (`--aify-surface-blur`), geometry
  (`--aify-radius`, `--aify-border-width`), typography, scrollbar, and 16 terminal tokens
  listed in `packages/ui/src/theme/contract.ts`.
- Optionally target stable `[data-part="<part>"]` selectors (such as `sidebar`, `popover`,
  `dialog`, `dialog-backdrop`, `menu`, `composer`, `session-panel`, `transcript`,
  `setting-group`, `code-block`) scoped under `[data-theme="<id>"]`. Never use broad `> *` child rules
  because `ui-sdk` popups render in place as `[popover]`.

## 2. Import it in `globals.css`

Import `../theme/themes/<id>.css` in `packages/ui/src/styles/globals.css` after
`system.css` and before `surfaces.css`.

## 3. Register metadata

Add an entry to `THEMES` in `packages/ui/src/theme/registry.ts` with `modes`, `cssFile`,
and optional `syntax` theme mappings. The object key is the theme id.

Add `<id>` to the `themes` map in `apps/web/index.html` with `"light"`, `"dark"`, or `null` (for a dual-mode theme) so first paint validates the theme and applies `.dark` or `.light` without a flash.

## 4. Label it

Add `settings.appearance.theme.<id>` to `packages/ui/src/i18n/locales/en-US/common.json` and `packages/ui/src/i18n/locales/zh-CN/common.json`. Both Appearance settings and `packages/ui/.storybook/preview.tsx` read the labels from these files automatically.

## 5. Verify

```sh
vp test packages/ui/tests/theme-contract.test.ts packages/ui/tests/theme-registry.test.ts packages/ui/tests/theme-syntax.test.ts
vp check
```

The contract and registry tests automatically validate every theme registered in `THEMES`:
all required `--aify-*` tokens, `globals.css` bridging, basic contrast floors, and
alignment with `apps/web/index.html`.
