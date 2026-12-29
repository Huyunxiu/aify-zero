import type { CallToolResult } from "@ai-sdk/mcp";
import { tool } from "ai";
import type { Tool, ToolSet } from "ai";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { AgentContext } from "../../src/agent-context.js";
import { AgentSession } from "../../src/agent-session.js";
import { Agent } from "../../src/agents.js";
import type { CatalogUnavailable } from "../../src/extensions/capabilities.js";
import { McpExtension } from "../../src/extensions/mcp.js";
import type { McpServerConfig } from "../../src/mcp/config.js";
import type { McpConnectionHandle } from "../../src/mcp/manager.js";
import { McpManager } from "../../src/mcp/manager.js";
import type { AgentStore } from "../../src/storage/index.js";
import { buildSubagent, subagentHostOf } from "../../src/subagent/create.js";
import type { SubagentDefinition } from "../../src/subagent/definitions.js";
import { testModel, testResolveModel } from "../helpers/model-target.js";
import { testSandbox } from "../helpers/sandbox.js";

const asStore = (): AgentStore => ({}) as unknown as AgentStore;

/** A tool whose only job is to appear in a catalog. */
const catalogTool = (description: string): Tool =>
  tool({
    description,
    inputSchema: z.object({}),
  }) as unknown as Tool;

const hostAgent = (): Agent =>
  new Agent({
    approvalPolicy: "edit",
    name: "main",
    sessionId: "parent-session",
    session: new AgentSession({ turns: [] }),
    store: asStore(),
    context: new AgentContext({
      sandbox: testSandbox("/tmp", "/tmp/sessions/parent-session"),
      sessionId: "parent-session",
      projectDirs: ["/tmp"],
      sessionDir: "/tmp/sessions/parent-session",
      model: testModel(),
    }),
    model: testModel(),
    resolveModel: testResolveModel,
  });

const explore: SubagentDefinition = {
  name: "explore",
  description: "Read-only agent.",
  instructions: "Find things.",
  // The child may search and may use Linear; Notion stays outside its boundary.
  tools: ["search-tools", "linear__list_issues"],
};

const unavailable: CatalogUnavailable[] = [
  { server: "notion", reason: "needs authorization" },
];

/** A parent with one deferred Linear tool, one Notion tool, and a search tool. */
const parentWithCatalog = () => {
  const parent = hostAgent();

  parent.registerTool(
    "linear__list_issues",
    catalogTool("List issues in a Linear project."),
    "deferred"
  );
  parent.registerTool(
    "notion__search",
    catalogTool("Search Notion."),
    "deferred"
  );
  parent.registerTool("search-tools", catalogTool("Parent search."), "direct");

  return parent;
};

/** Build the child against the host snapshot, as the supervisor does. */
const childOf = (
  parent: Agent,
  catalogUnavailable?: () => CatalogUnavailable[]
) =>
  buildSubagent(
    {
      ...subagentHostOf(parent),
      ...(catalogUnavailable === undefined ? {} : { catalogUnavailable }),
    },
    {
      definition: explore,
      sessionId: "child-session",
      turns: [],
      store: asStore(),
    }
  );

const search = async (
  tools: ToolSet,
  input: { query: string }
): Promise<{
  results: { tool: string }[];
  unavailable?: CatalogUnavailable[];
}> => {
  const result = (await tools["search-tools"]?.execute?.(
    input,
    {} as never
  )) as
    | {
        output: {
          results: { tool: string }[];
          unavailable?: CatalogUnavailable[];
        };
      }
    | undefined;

  return result?.output ?? { results: [] };
};

describe("a subagent's own tool catalog", () => {
  test("searches only the tools its definition allows", async () => {
    const parent = parentWithCatalog();
    const child = childOf(parent);

    const output = await search(child.tools, { query: "notion" });
    const linear = await search(child.tools, { query: "linear" });

    expect(output.results).toStrictEqual([]);
    expect(linear.results.map((entry) => entry.tool)).toStrictEqual([
      "linear__list_issues",
    ]);
  });

  test("keeps the parent's unavailable servers in the answer", async () => {
    const parent = parentWithCatalog();
    const child = childOf(parent, () => unavailable);

    const output = await search(child.tools, { query: "linear" });

    expect(output.unavailable).toStrictEqual(unavailable);
  });

  test("keeps its catalog after the parent run disposes its extensions", async () => {
    const parent = parentWithCatalog();
    const child = childOf(parent);

    await parent.dispose();

    expect(Object.keys(child.tools)).toContain("linear__list_issues");
    const output = await search(child.tools, { query: "linear" });
    expect(output.results.map((entry) => entry.tool)).toStrictEqual([
      "linear__list_issues",
    ]);
  });

  test("the host snapshot does not follow a later registration", () => {
    const parent = parentWithCatalog();
    const host = subagentHostOf(parent);

    parent.registerTool("later__tool", catalogTool("Added later."), "deferred");

    expect(Object.keys(host.tools)).not.toContain("later__tool");
    expect([...host.toolExposure.keys()]).not.toContain("later__tool");
  });
});

describe("an inheriting child", () => {
  test("inherits its parents' plain tools and exposure", () => {
    const parent = parentWithCatalog();
    const child = childOf(parent);

    expect(child.toolExposure.get("linear__list_issues")).toBe("deferred");
    expect(child.tools.linear__list_issues).toBeDefined();
    // The Notion tool is outside the definition's allow-list.
    expect(child.tools.notion__search).toBeUndefined();
    expect(child.toolExposure.has("notion__search")).toBeFalsy();
  });
});

/** Linear answers; Notion does not start, so its tools are unavailable. */
const mcpManager = () =>
  new McpManager({
    createConnection: (server): McpConnectionHandle => ({
      listTools: () =>
        server.name === "notion"
          ? Promise.reject(new Error("nope"))
          : Promise.resolve([
              {
                name: "list_issues",
                description: "List issues.",
                inputSchema: { type: "object", properties: {} },
              },
            ]),
      callTool: () => Promise.resolve({ content: [] } as CallToolResult),
      close: () => Promise.resolve(),
    }),
    idleTimeoutMs: 60_000,
  });

describe("the catalog of an agent with a real MCP extension", () => {
  const linear: McpServerConfig = {
    id: "linear",
    name: "linear",
    enabled: true,
    autoApprove: false,
    transport: { type: "http", url: "https://example.com/mcp", headers: {} },
  };
  const notion: McpServerConfig = {
    ...linear,
    id: "notion",
    name: "notion",
  };

  test("takes the unavailable servers from the parent's MCP extension", async () => {
    const parent = hostAgent();
    await parent.registerExtension(
      new McpExtension({
        id: "mcp",
        manager: mcpManager(),
        servers: [linear, notion],
      })
    );
    parent.registerTool(
      "search-tools",
      catalogTool("Parent search."),
      "direct"
    );
    const child = childOf(parent);

    const output = await search(child.tools, { query: "linear" });

    expect(output.results.map((entry) => entry.tool)).toStrictEqual([
      "linear__list_issues",
    ]);
    expect(output.unavailable).toStrictEqual([
      { server: "notion", reason: "failed to start" },
    ]);
  });
});
