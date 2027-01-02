import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";
import {
  CUSTOM_BOT_PLUGINS_CONFIG,
  DEFAULT_BOT_DELEGATION_CONFIG,
  DEFAULT_BOT_SANDBOX_CONFIG,
  DEFAULT_BOT_TOOL_GROUPS,
} from "@workspace/agent-client";
import type { BotDetail } from "@workspace/agent-client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { BotSettingsProvider } from "../src/blocks/bots/bot-settings-context";
import { BotSkillsSection } from "../src/blocks/bots/bot-skills-section";
import {
  CapabilitiesSkillsView,
  filterCapabilitySkills,
} from "../src/blocks/capabilities/capabilities-skills-section";
import { SkillDetailDialog } from "../src/blocks/capabilities/skill-detail-dialog";
import type { CapabilitySkillRow } from "../src/blocks/capabilities/skill-detail-dialog";
import {
  filterMcpServers,
  McpServerManager,
} from "../src/blocks/mcp/mcp-server-manager";
import type { McpServerRow } from "../src/blocks/mcp/mcp-server-manager";
import { SETTINGS_SECTIONS } from "../src/blocks/settings/sections";
import { isHidingMatch } from "../src/lib/route-static-data";
import { Route as CapabilitiesRoute } from "../src/routes/_shell/capabilities";
import { Route as CapabilitiesIndexRoute } from "../src/routes/_shell/capabilities/index";
import { Route as LegacySettingsMcpRoute } from "../src/routes/_shell/settings/mcp";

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
};

const builtinSkill: CapabilitySkillRow = {
  name: "artifacts",
  description: "Interactive React and HTML artifact builder.",
  content: "# Builtin",
  location: "plugin://@aify/artifacts/skills/artifacts/SKILL.md",
  dirPath: "plugin://@aify/artifacts/skills/artifacts",
  origin: { kind: "builtin" },
  enabled: true,
  toggleable: false,
  overriddenBy: { kind: "host", dir: ".agents" },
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
    ).toStrictEqual(["artifacts"]);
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
        onSelectSkillKey={noop}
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
    expect(html).toContain("artifacts");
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
        onSelectSkillKey={noop}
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
    expect(html).not.toContain('aria-label="Enable skill artifacts"');
  });

  test("removes legacy MCP section from Settings navigation", () => {
    const paths = SETTINGS_SECTIONS.map((section) => section.to);
    expect(paths).not.toContain("/settings/mcp");
  });

  test("redirects legacy /settings/mcp route to /capabilities/mcp", () => {
    let caught: unknown;
    try {
      LegacySettingsMcpRoute.options.beforeLoad?.({} as never);
    } catch (error) {
      caught = error;
    }
    expect(isRedirect(caught)).toBeTruthy();
    expect(caught).toMatchObject({
      options: {
        to: "/capabilities/mcp",
        replace: true,
      },
    });
  });

  test("marks /capabilities as HIDES_SESSION and redirects /capabilities/ to /capabilities/plugins", () => {
    expect(
      isHidingMatch({
        staticData: CapabilitiesRoute.options.staticData,
      } as never)
    ).toBeTruthy();

    let caught: unknown;
    try {
      CapabilitiesIndexRoute.options.beforeLoad?.({} as never);
    } catch (error) {
      caught = error;
    }
    expect(isRedirect(caught)).toBeTruthy();
    expect(caught).toMatchObject({
      options: {
        to: "/capabilities/plugins",
        replace: true,
      },
    });
  });

  test("shows Disabled globally badge in BotSkillsSection only for globally disabled skills", () => {
    const queryClient = new QueryClient();
    const bot: BotDetail = {
      id: "bot-1",
      isDefault: false,
      name: "Skill Bot",
      avatarPath: null,
      description: null,
      instructions: null,
      defaultModel: null,
      defaultEffort: null,
      defaultComputerId: null,
      defaultApprovalPolicy: "edit",
      allowRules: [],
      toolGroups: DEFAULT_BOT_TOOL_GROUPS,
      sandbox: DEFAULT_BOT_SANDBOX_CONFIG,
      skills: {
        globalMode: "selected",
        globalNames: ["alpha", "beta"],
      },
      mcp: {
        globalMode: "all",
        globalServerIds: [],
        servers: [],
      },
      plugins: CUSTOM_BOT_PLUGINS_CONFIG,
      delegation: DEFAULT_BOT_DELEGATION_CONFIG,
      includeGlobalContext: true,
      compaction: null,
      runGuard: null,
      envKeys: [],
      homeDir: "/tmp/bot-1",
      workspaceDir: "/tmp/bot-1/workspace",
      skillsDir: "/tmp/bot-1/skills",
      createdAt: 0,
      updatedAt: 0,
    };

    queryClient.setQueryData(["bot-skills", bot.id], {
      skillsDir: bot.skillsDir,
      botSkills: [],
      globalSkills: [
        {
          name: "alpha",
          description: "Enabled skill.",
          location: "/tmp/.agents/skills/alpha/SKILL.md",
        },
        {
          name: "beta",
          description: "Disabled skill.",
          location: "/tmp/.agents/skills/beta/SKILL.md",
        },
      ],
      disabledGlobalSkills: ["beta"],
      diagnostics: [],
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <BotSettingsProvider
          value={{
            bot,
            isSaving: false,
            onUpdate: () => Promise.resolve(),
          }}
        >
          <BotSkillsSection />
        </BotSettingsProvider>
      </QueryClientProvider>
    );

    const badgeMatches = html.match(/Disabled globally/g) ?? [];
    expect(badgeMatches).toHaveLength(1);
    expect(html.indexOf("Disabled globally")).toBeGreaterThan(
      html.indexOf("beta")
    );
  });
});

describe(SkillDetailDialog, () => {
  test("renders host skill path, body, and global switch", () => {
    const html = renderToStaticMarkup(
      <SkillDetailDialog
        bots={[]}
        onOpenChange={noop}
        onToggleBot={noop}
        onToggleEnabled={noop}
        skill={hostSkill}
      />
    );

    expect(html).toContain(hostSkill.location);
    expect(html).toContain("# Alpha");
    expect(html).toContain('aria-label="Enable skill alpha"');
  });

  test("renders Built-in Skill as read-only with override notice", () => {
    const html = renderToStaticMarkup(
      <SkillDetailDialog
        bots={[]}
        onOpenChange={noop}
        onToggleBot={noop}
        onToggleEnabled={noop}
        skill={builtinSkill}
      />
    );

    expect(html).toContain("Always on");
    expect(html).toContain("Overridden by global skill in .agents");
    expect(html).toContain("# Builtin");
    expect(html).not.toContain('aria-label="Enable skill artifacts"');
  });
});

describe("McpServerManager display-only search", () => {
  const docsServer: McpServerRow = {
    id: "global-docs",
    name: "docs",
    enabled: true,
    autoApprove: false,
    transport: {
      type: "http",
      url: "https://docs.example.com/mcp",
      headers: {},
    },
  };
  const fsServer: McpServerRow = {
    id: "global-fs",
    name: "files",
    enabled: true,
    autoApprove: false,
    transport: { type: "stdio", command: "npx", args: ["fs-mcp"], env: {} },
  };

  test("filters displayed rows without mutating the source array", () => {
    const all = [docsServer, fsServer];

    expect(filterMcpServers(all, "docs").map((s) => s.id)).toStrictEqual([
      "global-docs",
    ]);
    expect(filterMcpServers(all, "npx").map((s) => s.id)).toStrictEqual([
      "global-fs",
    ]);
    expect(all).toHaveLength(2);
  });

  test("shows matching servers only and renders empty filter copy when none match", () => {
    const queryClient = new QueryClient();
    const filteredHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <McpServerManager
          onAuthorize={() => Promise.resolve()}
          onRevoke={() => Promise.resolve()}
          onSaveServers={() => Promise.resolve()}
          onTestServer={() => Promise.resolve({ ok: true, toolCount: 0 })}
          searchQuery="docs"
          servers={[docsServer, fsServer]}
          statuses={[]}
          title="MCP Servers"
        />
      </QueryClientProvider>
    );
    expect(filteredHtml).toContain("docs");
    expect(filteredHtml).not.toContain("files");

    const emptyHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <McpServerManager
          onAuthorize={() => Promise.resolve()}
          onRevoke={() => Promise.resolve()}
          onSaveServers={() => Promise.resolve()}
          onTestServer={() => Promise.resolve({ ok: true, toolCount: 0 })}
          searchQuery="missing-server"
          servers={[docsServer, fsServer]}
          statuses={[]}
          title="MCP Servers"
        />
      </QueryClientProvider>
    );
    expect(emptyHtml).toContain("No items match your filter.");
  });
});
