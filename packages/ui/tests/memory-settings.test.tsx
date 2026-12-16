import type { MemoryDreamRun, MemoryFileEntry } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { MemorySettingsView } from "../src/blocks/settings/memory-settings";
import type { MemorySettingsViewProps } from "../src/blocks/settings/memory-settings";

const noop = () => {};

const baseProps: MemorySettingsViewProps = {
  memoryEnabled: true,
  memoryAutoDream: true,
  memoryModel: null,
  models: [],
  updatingSettings: false,
  scope: "operator",
  scopeId: "operator",
  bots: [{ id: "default", name: "Default Bot" }],
  projects: [{ id: "proj-1", name: "Project One" }],
  tab: "notes",
  files: [
    {
      scope: "operator",
      path: "PINNED.md",
      kind: "pinned",
      bytes: 28,
      updatedAt: 1_700_000_000_000,
    },
    {
      scope: "operator",
      path: "MEMORY.md",
      kind: "index",
      bytes: 42,
      updatedAt: 1_700_000_000_000,
    },
  ] satisfies MemoryFileEntry[],
  runs: [],
  activePath: "PINNED.md",
  draft: "# Always concise",
  dirty: true,
  newPath: "",
  dreamBusy: false,
  exporting: false,
  saving: false,
  loadingFiles: false,
  loadingFile: false,
  moveTargetScope: "bot",
  moveTargetScopeId: "default",
  onToggleEnabled: noop,
  onToggleAutoDream: noop,
  onChangeMemoryModel: noop,
  onChangeScope: noop,
  onChangeTab: noop,
  onOpenFile: noop,
  onChangeDraft: noop,
  onChangeNewPath: noop,
  onCreate: noop,
  onSave: noop,
  onDelete: noop,
  onChangeMoveTarget: noop,
  onMoveFile: noop,
  onDreamNow: noop,
  onExportMarkdown: noop,
};

const doneRun: MemoryDreamRun = {
  id: "run-1",
  scope: "batch",
  scopeId: "proj-1",
  trigger: "idle",
  status: "done",
  sessionIds: ["s1"],
  changedFiles: ["operator:operator/MEMORY.md"],
  modelProviderId: "p1",
  modelId: "m1",
  summary: "Refined operator preferences.",
  usage: { inputTokens: 100, outputTokens: 25, totalTokens: 125 },
  error: null,
  startedAt: 1_700_000_000_000,
  finishedAt: 1_700_000_001_000,
};

const skippedRun: MemoryDreamRun = {
  id: "run-2",
  scope: "bot",
  scopeId: "default",
  trigger: "pre_compact",
  status: "skipped",
  sessionIds: ["s2"],
  changedFiles: [],
  modelProviderId: null,
  modelId: null,
  summary: "Skipped below minimum content threshold.",
  usage: null,
  error: null,
  startedAt: 1_700_000_010_000,
  finishedAt: 1_700_000_010_100,
};

describe(MemorySettingsView, () => {
  test("renders global controls, PINNED.md protection badge, notes editor, and Move action", () => {
    const html = renderToStaticMarkup(<MemorySettingsView {...baseProps} />);

    expect(html).toContain("PINNED.md");
    expect(html).toContain("Dream-protected");
    expect(html).toContain("MEMORY.md");
    expect(html).toContain("Dream Now");
    expect(html).toContain("Export Markdown");
  });

  test("renders Dreaming History runs with status and trigger badges", () => {
    const html = renderToStaticMarkup(
      <MemorySettingsView
        {...baseProps}
        runs={[doneRun, skippedRun]}
        tab="history"
      />
    );

    expect(html).toContain("Done");
    expect(html).toContain("Skipped");
    expect(html).toContain("Idle");
    expect(html).toContain("Refined operator preferences.");
    expect(html).toContain("125 tokens");
  });
});
