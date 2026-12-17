import {
  ARTIFACT_UI_SDK_WEB_VERSION,
  artifactUiSdkWebUrls,
} from "@workspace/agent-client";

import type { SkillInfo } from "../skill-types";

export const ARTIFACT_HTML_SKILL_NAME = "artifact-html";
export const ARTIFACT_HTML_SKILL_DESCRIPTION =
  "Build interactive HTML Artifacts without a bundler using locally hosted @ui-sdk/web components and clean styling.";

/** Build the `artifact-html` Built-in Skill referencing the version-pinned local `@ui-sdk/web` assets. */
export function createArtifactHtmlSkill(): SkillInfo {
  const urls = artifactUiSdkWebUrls(ARTIFACT_UI_SDK_WEB_VERSION);

  const content = `# Interactive HTML Artifacts

Build rich, offline-ready HTML Artifacts without a bundler by loading the locally hosted \`@ui-sdk/web@${ARTIFACT_UI_SDK_WEB_VERSION}\` components.

## Setup

Add these two tags inside \`<head>\` of your HTML entry file:

\`\`\`html
<link rel="stylesheet" href="${urls.styleUrl}" />
<script type="module" src="${urls.scriptUrl}"></script>
\`\`\`

\`web.js\` watches the DOM and automatically loads each \`<ui-*>\` element module on first use from \`${urls.baseUrl}\`.
If your script imports a controller or core helper directly, use the exact versioned module path:

\`\`\`html
<script type="module">
  import { createTabsController } from "${urls.baseUrl}tabs.js";
</script>
\`\`\`

## Component Markup Cheat Sheet

Always wrap native controls (\`<button>\`, \`<input>\`) inside the wrapper parts shown below. Listen for \`valuechange\`, \`checkedchange\`, or \`action\` events on the component element (\`event.detail\` carries \`{ value, reason }\`).

### Tabs
\`\`\`html
<ui-tabs default-value="overview">
  <ui-tabs-list aria-label="Sections">
    <ui-tabs-tab value="overview"><button type="button">Overview</button></ui-tabs-tab>
    <ui-tabs-tab value="details"><button type="button">Details</button></ui-tabs-tab>
  </ui-tabs-list>
  <ui-tabs-panel value="overview">Overview panel</ui-tabs-panel>
  <ui-tabs-panel value="details">Details panel</ui-tabs-panel>
</ui-tabs>
\`\`\`

### Select & Combobox
\`\`\`html
<ui-select placeholder="Select a role">
  <ui-select-label>Role</ui-select-label>
  <ui-select-trigger><button type="button"><ui-select-value></ui-select-value></button></ui-select-trigger>
  <ui-select-content>
    <ui-select-item value="viewer">Viewer</ui-select-item>
    <ui-select-item value="editor">Editor</ui-select-item>
  </ui-select-content>
</ui-select>

<ui-combobox>
  <ui-combobox-label>Filter</ui-combobox-label>
  <ui-combobox-input><input placeholder="Search..." /></ui-combobox-input>
  <ui-combobox-content hidden>
    <ui-combobox-list>
      <ui-combobox-item value="alpha">Alpha</ui-combobox-item>
      <ui-combobox-item value="beta">Beta</ui-combobox-item>
    </ui-combobox-list>
  </ui-combobox-content>
</ui-combobox>
\`\`\`

### Dialog, Popover & Tooltip
Give \`ui-dialog-backdrop\` and \`ui-dialog-content\` the \`hidden\` attribute so they stay hidden before upgrade.

\`\`\`html
<ui-dialog>
  <ui-dialog-trigger><button type="button">Open</button></ui-dialog-trigger>
  <ui-dialog-backdrop hidden></ui-dialog-backdrop>
  <ui-dialog-content hidden>
    <ui-dialog-title>Details</ui-dialog-title>
    <ui-dialog-description>Review before continuing.</ui-dialog-description>
    <ui-dialog-close><button type="button">Close</button></ui-dialog-close>
  </ui-dialog-content>
</ui-dialog>

<ui-popover>
  <ui-popover-trigger><button type="button">Options</button></ui-popover-trigger>
  <ui-popover-content>
    <ui-popover-title>Configure</ui-popover-title>
    <ui-popover-close><button type="button">Done</button></ui-popover-close>
  </ui-popover-content>
</ui-popover>

<ui-tooltip>
  <ui-tooltip-trigger><button type="button">Info</button></ui-tooltip-trigger>
  <ui-tooltip-content>Short plain-text hint</ui-tooltip-content>
</ui-tooltip>
\`\`\`

### Accordion, Switch, Slider, Input & Button
\`\`\`html
<ui-accordion default-value="one">
  <ui-accordion-item value="one">
    <ui-accordion-header>
      <h3><ui-accordion-trigger><button type="button">Section 1</button></ui-accordion-trigger></h3>
    </ui-accordion-header>
    <ui-accordion-panel>Section content</ui-accordion-panel>
  </ui-accordion-item>
</ui-accordion>

<label>
  Enable feature
  <ui-switch><ui-switch-thumb></ui-switch-thumb></ui-switch>
</label>

<ui-slider default-value="50">
  <ui-slider-value></ui-slider-value>
  <ui-slider-control>
    <ui-slider-track>
      <ui-slider-indicator></ui-slider-indicator>
      <ui-slider-thumb aria-label="Amount"></ui-slider-thumb>
    </ui-slider-track>
  </ui-slider-control>
</ui-slider>

<ui-input-group>
  <ui-input><input type="search" aria-label="Search" /></ui-input>
  <ui-input-clear><button type="button" aria-label="Clear">x</button></ui-input-clear>
</ui-input-group>

<ui-button><button type="button">Run</button></ui-button>
\`\`\`

## Styling & Sandbox Rules

- Support both light and dark themes with CSS custom properties and \`@media (prefers-color-scheme: dark)\`.
- Use \`box-sizing: border-box\`, comfortable spacing, clear hierarchy, and responsive layout.
- HTML Artifacts run in an opaque sandbox (\`<iframe sandbox="allow-scripts">\` without \`allow-same-origin\`). Keep state in memory (or URL hash); do not rely on \`localStorage\`, \`sessionStorage\`, or authenticated local \`/api\` endpoints.

## Presenting & Updating

- Write your files in the workspace and call \`present-artifact\` with the file or bundle directory path.
- When iterating on a multi-file HTML bundle, pass \`carryFromPrevious: true\`, changed \`paths\`, optional \`removePaths\`, and \`baseRevision\` instead of re-snapshotting unchanged files.
`;

  return {
    name: ARTIFACT_HTML_SKILL_NAME,
    description: ARTIFACT_HTML_SKILL_DESCRIPTION,
    location: `builtin://${ARTIFACT_HTML_SKILL_NAME}/SKILL.md`,
    dir: "builtin",
    content,
    category: "builtin",
    metadata: {
      name: ARTIFACT_HTML_SKILL_NAME,
      description: ARTIFACT_HTML_SKILL_DESCRIPTION,
    },
    source: "builtin",
  };
}
