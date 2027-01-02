# Transparency

Transparency is an Appearance setting for every Theme in Web and Electron. It is off by
default and keeps the current Mode Preference. The accepted behavior is in
[the plan](../../plans/transparency.md).

## Sub-features

- The `Transparency` switch controls the glass effect for the whole window. When it is off,
  the Transparency Level slider and the Background Image controls are hidden, and the
  interface uses the usual Theme styles.
- Transparency Level runs from 0 to 100 and starts at 60. The sidebar shows more of the
  background than the reading area. The system Theme uses a 3% hover wash in light mode, a
  6% hover wash in dark mode, and an 11% selected wash.
- Background Image supports choosing, replacing, and removing one local image. There is no
  built-in image. The browser stores the image in IndexedDB database `aify-appearance`,
  store `backgrounds`, key `workspace`. It is never uploaded or synced.
- Background Blur appears only while a local image is set. It runs from 0 to 32 px in steps
  of 1 and starts at 0. It changes only the image filter, not the layout or the Transparency
  Level.
- Menus, dialogs, and other floating surfaces blur what is behind them even when Background
  Blur is 0.
- Electron on macOS uses the native window material when no local image is set. A local
  image takes priority over the native material. Web uses soft colors from the current Theme.
- The system reduced-transparency preference turns the glass off and restores the usual
  Theme styles.

## How to get to it (user POV)

Open the app. Press `Settings` at the bottom left, then `Appearance`. The `Transparency`
switch sits under Mode. Turn it on to show `Transparency level` and `Background image`.

With Transparency on, `Choose image` opens the file chooser. After an image is set, the
button becomes `Replace image`, `Remove image` appears, and `Background blur` appears. The
file types are JPEG, PNG, WebP, and AVIF. A broken image shows the alert
`Cannot load or save this image. Try another image or check local storage.` and keeps the
previous image.

On macOS Electron, turn Transparency on without an image to see the native window material.
Choose an image to replace it. Remove the image to return to the native material.

## Driving it with the scene

Any scene works. Use the default scene for a settings pass:

```bash
vp exec tsx docs/verify-aify-zero/scripts/scene.ts --scenario slow-answer
```

Open the Sign-in Link, press `Settings`, then `Appearance`.

- Switch: `getByRole("switch", { name: "Transparency" })`.
- Level: `getByRole("slider", { name: "Transparency level" })`. The initial value is 60.
  `Home` sets 0, `End` sets 100, and the arrow keys move by 1.
- Image: `getByRole("button", { name: "Choose image" })` or `Replace image`, then use the
  file chooser. `Remove image` clears the stored image.
- Blur: `getByRole("slider", { name: "Background blur" })`. The initial value is 0. `End`
  sets 32.
- Reduced transparency: emulate `prefers-reduced-transparency: reduce` with CDP or change
  the OS setting.
- Persisted values: localStorage keys `transparency`, `transparency-level`,
  `background-blur`, and `background-image-revision`; IndexedDB database `aify-appearance`,
  store `backgrounds`, key `workspace`.
- Contrast: `vp exec tsx docs/verify-aify-zero/scripts/contrast.ts` prints the minimum
  contrast ratios for each Theme, Mode, and Level.

Right for a pass: a reload, or an Electron relaunch with the same profile, keeps the switch,
level, blur, and image. Turning Transparency off restores the Theme appearance and keeps the
level, blur, and image for the next enable. The image creates no upload request.

The committed headless case:

```bash
vp exec playwright test --config e2e/playwright.config.ts e2e/transparency.e2e.ts
```

## Gotchas

- Background Blur is hidden until a local image exists. Removing the image hides the slider
  and keeps the stored level and blur for the next image.
- Turning Transparency off hides the controls but keeps the stored values. Do not expect a
  reset.
- `data-native-glass` appears only in Electron on macOS. A browser has no `window.aifyDesktop`.
- The image lives in the browser profile for this origin. A new Playwright profile or scene
  has no image.
- Floating surfaces use their own blur even when the image blur is 0. Do not read the dialog
  or menu blur from `--background-blur`.
- A settings pass that ends on the Settings overlay should press `Back to app` before the
  next route.
