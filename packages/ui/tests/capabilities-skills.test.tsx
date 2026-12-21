import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import {
  CapabilitiesSkillsView,
  filterCapabilitySkills,
} from "../src/blocks/capabilities/capabilities-skills-section";
import type { CapabilitySkillRow } from "../src/blocks/capabilities/skill-detail-dialog";
import { SETTINGS_SECTIONS } from "../src/blocks/settings/sections";

const noop = () => {};

const hostSkill: CapabilitySkillRow = {
  name: "alpha",
  description: "Alpha workflow helper.",
  content: "# Alpha",
  location: "/home/user/.aify-studio/skills/alpha/SKILL.md",
  dirPath: "/home/user/.aify-studio/skills/alpha",
  origin: { kind: "host", dir: ".aify-studio" },
  enabled: true,
  toggleable: true,
  metadata: {},
};

const disabledHostSkill: CapabilitySkillRow = {
  name: "beta",
  description: "Disabled global skill.",
  content: "# Beta",
  location: "/home/user/.agents/skills/beta/SKILL.md",
  dirPath: "/home/user/.agents/skills/beta",
  origin: { kind: "host", dir: ".agents" },
  enabled: false,
  toggleable: true,
  metadata: {},
};

const builtinSkill: CapabilitySkillRow = {
  name: "artifact-html",
  description: "Interactive HTML artifact builder.",
  content: "# Builtin",
  location: "builtin://artifact-html/SKILL.md",
  dirPath: "builtin://artifact-html",
  origin: { kind: "builtin" },
  enabled: true,
  toggleable: false,
  overriddenBy: { kind: "host", dir: ".agents" },
  metadata: {},
};

describe("Capabilities Skills view", () => {
  test("filters skills by source kind and free-text query", () => {
    const all = [hostSkill, disabledHostSkill, builtinSkill];

    expect(filterCapabilitySkills(all, "all", "")).toHaveLength(3);
    expect(
      filterCapabilitySkills(all, "host", "").map((skill) => skill.name)
    ).toStrictEqual(["alpha", "beta"]);
    expect(
      filterCapabilitySkills(all, "builtin", "").map((skill) => skill.name)
    ).toStrictEqual(["artifact-html"]);
    expect(
      filterCapabilitySkills(all, "all", ".agents").map((skill) => skill.name)
    ).toStrictEqual(["beta"]);
    expect(
      filterCapabilitySkills(all, "all", "workflow").map((skill) => skill.name)
    ).toStrictEqual(["alpha"]);
  });

  test("renders host global skills and Built-in metadata with override callout", () => {
    const html = renderToStaticMarkup(
      <CapabilitiesSkillsView
        bots={[
          {
            id: "default",
            isDefault: true,
            name: "Default Bot",
            avatarPath: null,
            skills: { globalMode: "all", globalNames: [] },
            mcp: { globalMode: "all", globalServerIds: [] },
          },
        ]}
        diagnostics={[]}
        onOpenRoot={noop}
        onRefresh={noop}
        onSearchChange={noop}
        onSelectSkill={noop}
        onSourceFilterChange={noop}
        onToggleBot={noop}
        onToggleEnabled={noop}
        roots={[
          {
            dir: ".aify-studio",
            path: "/home/user/.aify-studio/skills",
            exists: true,
          },
          {
            dir: ".agents",
            path: "/home/user/.agents/skills",
            exists: false,
          },
        ]}
        searchQuery=""
        skills={[hostSkill, disabledHostSkill, builtinSkill]}
        sourceFilter="all"
      />
    );

    expect(html).toContain("alpha");
    expect(html).toContain(".aify-studio");
    expect(html).toContain("beta");
    expect(html).toContain("artifact-html");
    expect(html).toContain("Overridden by global skill in .agents");
  });

  test("renders switches for host global skills and keeps Built-in Skills read-only", () => {
    const html = renderToStaticMarkup(
      <CapabilitiesSkillsView
        bots={[]}
        diagnostics={[]}
        onOpenRoot={noop}
        onRefresh={noop}
        onSearchChange={noop}
        onSelectSkill={noop}
        onSourceFilterChange={noop}
        onToggleBot={noop}
        onToggleEnabled={noop}
        roots={[]}
        searchQuery=""
        skills={[hostSkill, disabledHostSkill, builtinSkill]}
        sourceFilter="all"
      />
    );

    expect(html).toContain("Built-in");
    expect(html).toContain("Always on");
    expect(html).toContain('aria-label="Enable skill alpha"');
    expect(html).toContain('aria-label="Enable skill beta"');
    expect(html).not.toContain('aria-label="Enable skill artifact-html"');
  });

  test("removes legacy MCP section from Settings navigation", () => {
    const paths = SETTINGS_SECTIONS.map((section) => section.to);
    expect(paths).not.toContain("/settings/mcp");
  });
});
