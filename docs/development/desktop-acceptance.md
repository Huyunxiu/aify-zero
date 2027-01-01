# Desktop acceptance

Read this page when you must prove a change in the real Electron desktop shell.
[verify-aify-zero.md](../verify-aify-zero.md) drives the web app. The desktop shell shares
the same renderer, but it adds `aify-app://app/`, the preload bridge `window.aifyDesktop`,
and the main-process IPC handlers. Use the shared helper for that launch path instead of
writing a new driver.

## Launch the shared helper

`docs/verify-aify-zero/scripts/desktop-scene.ts` starts one isolated stack with
`e2e/harness.ts` (temporary HOME and database, fake provider, real API, Vite web), seeds
the desktop shell token files, starts the real app through `vp exec electron-forge start`,
and connects over the Chrome DevTools Protocol and the Node inspector of the main process.

Check the shell and the bridge, then stop it:

```bash
vp exec tsx docs/verify-aify-zero/scripts/desktop-scene.ts --scenario edit-then-answer --smoke
```

It prints `[verify-desktop] ready` with `api`, `runDir`, `profileDir`, `cdp`, `inspect`,
and `evidence`, and writes `smoke.json` and `electron.log` under
`.e2e/verify/evidence/desktop-<stamp>/`. Without `--smoke`, it holds the scene until SIGINT
or SIGTERM, then stops the Electron process group and the stack.

Feature drivers import the helper:

```ts
import { startDesktopScene } from "./desktop-scene";

const scene = await startDesktopScene({
  scenario: "edit-then-answer",
  evidenceDir,
});
try {
  // scene.page is the Playwright page attached to the real Electron window.
  await scene.page.getByRole("button", { name: "Files" }).click();
  // scene.evalMain runs code in the main process with `electron` in scope.
  const result = await scene.evalMain<{ visible: boolean }>(
    `const win = electron.BrowserWindow.getAllWindows()[0];
     return { visible: win !== undefined && win.isVisible() };`
  );
  console.log(result);
} finally {
  await scene.stop();
}
```

`scene.evalMain` runs a synchronous function body in the main process with `electron`
available. Return a JSON-serializable value. Use it to read window state or wrap
`shell.showItemInFolder` and `shell.openPath` for side-effect proof. Always call
`scene.stop()` in `finally`; it quits the app, stops the process group it started, closes
the browser, and stops the stack.

## Gotchas

- `AIFY_SERVER_MODE=attach` attaches the shell to the stack API. The helper sets
  `AIFY_API_ORIGIN`, clears the other `AIFY_*` variables, gives the shell a fresh `HOME`
  and `--user-data-dir`, and writes the stack token into `access-token` files before
  launch.
- The window document is `aify-app://app/`. Wait for the trusted page, not for a Vite URL.
  In development Vite can reload once after the first dependency optimization; wait for the
  authenticated shell (`Settings`) before asserting.
- `window.aifyDesktop` is frozen (`Object.isFrozen === true`). Do not redefine its methods
  in the renderer; use the main-process inspector (`scene.evalMain`) to observe or wrap
  main-process calls.
- `page.evaluate` callbacks compiled by `tsx` can emit `__name`; the helper installs a
  no-op `globalThis.__name` before feature assertions.
- The helper starts Electron in its own process group and stops only that group. Do not
  kill Electron by name; another checkout can hold an instance.
- The helper needs the installed workspace and native packages (`vp run doctor`). On macOS
  it uses real LaunchServices and app icons; Windows and Linux use the fallback provider.
- Live acceptance evidence belongs under `.e2e/verify/evidence/<stamp>/`. Pass
  `evidenceDir` to the helper; it holds `electron.log` and your screenshots or JSON.
- The helper does not run `vp run ready` or e2e. Run those separately.
