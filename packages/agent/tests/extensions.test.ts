import {
  AgentTurnAssembler,
  unrecordedRequestOf,
} from "@workspace/agent-client";
import type { AssemblerContext } from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { Tool, ToolSet } from "ai";
import { describe, expect, test, vi } from "vitest";

import { AgentSession } from "../src/agent-session.js";
import type { ContextFile } from "../src/context-files.js";
import { capability } from "../src/extensions/capabilities.js";
import { ExtensionManager } from "../src/extensions/manager.js";
import type { ExtensionManagerDeps } from "../src/extensions/manager.js";
import { ContextExtension, SkillExtension } from "../src/extensions/plugins.js";
import type { ExtensionAPI } from "../src/extensions/types.js";
import { Extension } from "../src/extensions/types.js";
import { HooksManager } from "../src/hooks-manager.js";
import type { HooksMap } from "../src/hooks-manager.js";
import type { ContextSource, SkillSource } from "../src/resources/types.js";
import type { SkillInfo } from "../src/skill/skill-types.js";
import type { AgentToolSet, ToolExposure } from "../src/types.js";
import { testSandbox } from "./helpers/sandbox.js";

const makeTool = (description: string): Tool =>
  ({ description }) as unknown as Tool;

const makeSkill = (name: string, source: SkillInfo["source"]): SkillInfo => ({
  name,
  description: `${name} description`,
  location: `${source}/${name}/SKILL.md`,
  dir: ".agents",
  content: "",
  category: "project",
  metadata: {},
  source,
});

const skillSource = (skills: SkillInfo[]): SkillSource => ({
  load: () => Promise.resolve(skills),
});

const contextSource = (files: ContextFile[]): ContextSource => ({
  load: () => Promise.resolve(files),
});

/** 用一组回调拼出测试用扩展，省掉为每种场景写一个子类。 */
class TestExtension extends Extension {
  readonly #init: (api: ExtensionAPI) => void | Promise<void>;
  readonly #dispose?: () => void | Promise<void>;

  constructor(
    id: string,
    init: (api: ExtensionAPI) => void | Promise<void>,
    dispose?: () => void | Promise<void>
  ) {
    super({ id });
    this.#init = init;
    this.#dispose = dispose;
  }

  init(api: ExtensionAPI): void | Promise<void> {
    return this.#init(api);
  }

  dispose(): void | Promise<void> {
    return this.#dispose?.();
  }
}

const makeDeps = () => {
  const tools: ToolSet = {};
  const exposure = new Map<string, ToolExposure>();
  const hooks = new HooksManager();
  const deps: ExtensionManagerDeps = {
    agent: {
      name: "main",
      sessionId: "session-1",
      projectDirs: ["/repo"],
      sessionDir: "/sessions/session-1",
    },
    environment: {
      sessionId: "session-1",
      projectDirs: ["/repo"],
      primaryProjectDir: "/repo",
      sessionDir: "/sessions/session-1",
      sandbox: testSandbox("/repo", "/sessions/session-1"),
    },
    tools,
    registerTool: (name, tool, value) => {
      tools[name] = tool;
      exposure.set(name, value);
    },
    unregisterTool: (name) => {
      Reflect.deleteProperty(tools, name);
      exposure.delete(name);
    },
    hooks,
  };

  return { deps, tools, exposure, hooks };
};

const emitTurnStart = (hooks: HooksManager) =>
  hooks.emit(
    "turn_start",
    {
      sessionId: "session-1",
      name: "main",
      projectDirs: ["/repo"],
      sessionDir: "/sessions/session-1",
      model: { providerId: "test-provider", modelId: "test-model" },
    },
    {}
  );

describe(ExtensionManager, () => {
  test("rejects an extension id that is already registered", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(new TestExtension("same", () => {}));
    await expect(
      manager.add(new TestExtension("same", () => {}))
    ).rejects.toThrow('extension "same" is already registered');
  });

  test("rejects a tool that another extension owns unless it overrides", async () => {
    const { deps, tools } = makeDeps();
    const manager = new ExtensionManager(deps);
    const first = makeTool("first");
    const second = makeTool("second");
    const third = makeTool("third");

    await manager.add(
      new TestExtension("first", (api) => api.tool("shared", first))
    );

    await expect(
      manager.add(
        new TestExtension("second", (api) => api.tool("shared", second))
      )
    ).rejects.toThrow('tool "shared" is already registered');

    await manager.add(
      new TestExtension("third", (api) =>
        api.tool("shared", third, { override: true })
      )
    );

    expect(tools.shared).toBe(third);
  });

  test("records a tool as direct unless it asks to be deferred", async () => {
    const { deps, exposure } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("tools", (api) => {
        api.tool("resident", makeTool("resident"));
        api.tool("hidden", makeTool("hidden"), { exposure: "deferred" });
      })
    );

    expect(exposure.get("resident")).toBe("direct");
    expect(exposure.get("hidden")).toBe("deferred");
  });

  test("takes the overriding extension's exposure, and drops it on dispose", async () => {
    const { deps, exposure } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("first", (api) =>
        api.tool("shared", makeTool("first"), { exposure: "deferred" })
      )
    );
    await manager.add(
      new TestExtension("second", (api) =>
        api.tool("shared", makeTool("second"), { override: true })
      )
    );

    expect(exposure.get("shared")).toBe("direct");

    await manager.dispose("second");

    // 卸载第二个扩展时工具跟着没了，暴露方式不能留下一条没有对应工具的记录。
    expect(exposure.has("shared")).toBeFalsy();
  });

  test("applies prompt sections by priority, then registration order", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("first", (api) => {
        api.instructionsSection({
          id: "late",
          priority: 10,
          render: () => "A",
        });
        api.instructionsSection({
          id: "early",
          priority: 0,
          render: () => "B",
        });
      })
    );
    await manager.add(
      new TestExtension("second", (api) =>
        api.instructionsSection({
          id: "same-priority",
          render: () => "C",
        })
      )
    );

    expect(manager.renderInstructions("base")).toBe("base\n\nB\n\nC\n\nA");
    expect(manager.listSections().map((section) => section.id)).toStrictEqual([
      "early",
      "same-priority",
      "late",
    ]);
  });

  test("leaves no gap for a section that contributes nothing", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("quiet", (api) =>
        api.instructionsSection({ id: "quiet", render: () => "" })
      )
    );

    expect(manager.renderInstructions("base")).toBe("base");
  });

  test("rejects a prompt section id that is already registered", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("first", (api) =>
        api.instructionsSection({
          id: "shared",
          render: () => "",
        })
      )
    );

    await expect(
      manager.add(
        new TestExtension("second", (api) =>
          api.instructionsSection({
            id: "shared",
            render: () => "",
          })
        )
      )
    ).rejects.toThrow('instructions section "shared" is already registered');
  });

  test("removes tools and sections when an extension is disposed", async () => {
    const { deps, tools } = makeDeps();
    const manager = new ExtensionManager(deps);
    const tool = makeTool("owned");

    await manager.add(
      new TestExtension("owned", (api) => {
        api.tool("owned-tool", tool);
        api.instructionsSection({
          id: "owned-section",
          render: () => "owned",
        });
      })
    );

    expect(tools["owned-tool"]).toBe(tool);
    expect(manager.listSections()).toHaveLength(1);

    await expect(manager.dispose("owned")).resolves.toBeTruthy();

    expect(tools["owned-tool"]).toBeUndefined();
    expect(manager.listSections()).toStrictEqual([]);
  });

  test("stops listening to hooks and calls dispose once", async () => {
    const { deps, hooks } = makeDeps();
    const manager = new ExtensionManager(deps);
    const handler = vi.fn<HooksMap["turn_start"]>();
    const dispose = vi.fn<() => void>();

    await manager.add(
      new TestExtension(
        "owned",
        (api) => api.on("turn_start", handler),
        dispose
      )
    );

    await emitTurnStart(hooks);
    expect(handler).toHaveBeenCalledOnce();

    await manager.dispose("owned");
    expect(dispose).toHaveBeenCalledOnce();

    await emitTurnStart(hooks);
    expect(handler).toHaveBeenCalledOnce();

    await expect(manager.dispose("owned")).resolves.toBeFalsy();
  });

  test("does not remove a tool that a later extension overrode", async () => {
    const { deps, tools } = makeDeps();
    const manager = new ExtensionManager(deps);
    const original = makeTool("original");
    const replacement = makeTool("replacement");

    await manager.add(
      new TestExtension("original", (api) => api.tool("shared", original))
    );
    await manager.add(
      new TestExtension("replacement", (api) =>
        api.tool("shared", replacement, { override: true })
      )
    );

    await manager.dispose("original");

    expect(tools.shared).toBe(replacement);
  });

  test("rolls back contributions when init throws", async () => {
    const { deps, tools, hooks } = makeDeps();
    const manager = new ExtensionManager(deps);
    const handler = vi.fn<HooksMap["turn_start"]>();

    await expect(
      manager.add(
        new TestExtension("broken", (api) => {
          api.tool("broken-tool", makeTool("broken"));
          api.on("turn_start", handler);
          api.instructionsSection({
            id: "broken-section",
            render: () => "",
          });
          throw new Error("boom");
        })
      )
    ).rejects.toThrow("boom");

    expect(tools["broken-tool"]).toBeUndefined();
    expect(manager.listSections()).toStrictEqual([]);

    await emitTurnStart(hooks);
    expect(handler).not.toHaveBeenCalled();

    expect(manager.renderInstructions("base")).toBe("base");
  });

  test("disposes every extension in reverse registration order", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);
    const order: string[] = [];

    await manager.add(
      new TestExtension(
        "first",
        () => {},
        () => {
          order.push("first");
        }
      )
    );
    await manager.add(
      new TestExtension(
        "second",
        () => {},
        () => {
          order.push("second");
        }
      )
    );

    await manager.disposeAll();

    expect(order).toStrictEqual(["second", "first"]);
    expect(manager.listSections()).toStrictEqual([]);
  });
});

describe(SkillExtension, () => {
  test("loads its sources and contributes a skills section", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);
    const extension = new SkillExtension({
      id: "skills",
      sources: [skillSource([makeSkill("review", "filesystem")])],
      dirs: [".agents"],
    });

    await manager.add(extension);

    expect(
      extension.manager.listUserAvailableSkills().map((skill) => skill.name)
    ).toStrictEqual(["review"]);
    expect(manager.renderInstructions("base")).toBe(
      [
        "base",
        "",
        "## Available Skills",
        "",
        "A description is a summary: load the skill with load-skill before you follow it.",
        "",
        "- **review**: review description",
      ].join("\n")
    );
  });

  test("loads with the agent's primary project directory", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);
    const projectDirs: string[] = [];

    await manager.add(
      new SkillExtension({
        id: "skills",
        sources: [
          {
            load: (context) => {
              projectDirs.push(context.projectDir);
              return Promise.resolve([]);
            },
          },
        ],
      })
    );

    expect(projectDirs).toStrictEqual(["/repo"]);
  });
});

describe(ContextExtension, () => {
  test("renders its files into the prompt", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new ContextExtension({
        id: "context",
        sources: [
          contextSource([
            { path: "/repo/AGENTS.md", content: "Always run the tests." },
          ]),
        ],
      })
    );

    expect(manager.renderInstructions("base")).toBe(
      [
        "base",
        "",
        "## Project instructions",
        "",
        '<project_instructions path="/repo/AGENTS.md">',
        "Always run the tests.",
        "</project_instructions>",
      ].join("\n")
    );
  });

  test("registers no section when every source is empty", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new ContextExtension({
        id: "context",
        sources: [contextSource([])],
      })
    );

    expect(manager.listSections()).toStrictEqual([]);
  });
});

const customEvent = (kind: `${string}.${string}`) =>
  ({
    type: "custom",
    kind,
    turnId: "turn-1",
    stepId: "step-1",
    createdAt: 1,
  }) as const;

describe("ExtensionManager#assembler", () => {
  test("collects the modules an extension contributes", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("ext", (api) => {
        api.assembler({
          name: "plan",
          events: { "custom:plan.updated": () => {} },
        });
      })
    );

    expect(manager.listAssemblers().map((module) => module.name)).toStrictEqual(
      ["ext/plan"]
    );
  });

  test("rejects a protocol event the core modules handle", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await expect(
      manager.add(
        new TestExtension("ext", (api) => {
          api.assembler({ name: "text", events: { "text.delta": () => {} } });
        })
      )
    ).rejects.toThrow('assembler event "text.delta" is not a custom kind');
  });

  test("rejects an empty custom kind", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await expect(
      manager.add(
        new TestExtension("ext", (api) => {
          api.assembler({ name: "empty", events: { "custom:": () => {} } });
        })
      )
    ).rejects.toThrow('assembler event "custom:" has an empty kind');
  });

  test("rejects a kind another extension claimed", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("first", (api) => {
        api.assembler({
          name: "plan",
          events: { "custom:plan.updated": () => {} },
        });
      })
    );

    await expect(
      manager.add(
        new TestExtension("second", (api) => {
          api.assembler({
            name: "plan",
            events: { "custom:plan.updated": () => {} },
          });
        })
      )
    ).rejects.toThrow(
      'assembler event "custom:plan.updated" is already handled by extension "first"'
    );
  });

  test("removes the module when the extension is disposed", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("ext", (api) => {
        api.assembler({
          name: "plan",
          events: { "custom:plan.updated": () => {} },
        });
      })
    );

    await manager.dispose("ext");

    expect(manager.listAssemblers()).toStrictEqual([]);
  });

  test("keeps the turn alive when a module handler throws", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    try {
      await manager.add(
        new TestExtension("ext", (api) => {
          api.assembler({
            name: "broken",
            events: {
              "custom:plan.updated": () => {
                throw new Error("boom");
              },
            },
          });
        })
      );

      const [module] = manager.listAssemblers();
      const handler = module?.events["custom:plan.updated"];

      await expect(
        handler?.(
          {} as AssemblerContext<AgentToolSet>,
          customEvent("plan.updated")
        )
      ).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
  });

  test("hands the modules to the assembler a turn starts with", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);
    const handler = vi.fn<() => void>();

    await manager.add(
      new TestExtension("ext", (api) => {
        api.assembler({
          name: "plan",
          events: { "custom:plan.updated": handler },
        });
      })
    );

    const session = new AgentSession({ turns: [] });
    await session.startTurn({
      turns: [],
      assemblers: manager.listAssemblers(),
    });
    await session.assembler?.push(customEvent("plan.updated"));

    expect(handler).toHaveBeenCalledOnce();
  });

  test("routes a claimed kind through an assembler built from the list", async () => {
    const { deps } = makeDeps();
    const manager = new ExtensionManager(deps);
    const handler = vi.fn<() => void>();

    await manager.add(
      new TestExtension("ext", (api) => {
        api.assembler({
          name: "plan",
          events: { "custom:plan.updated": handler },
        });
      })
    );

    const assembler = new AgentTurnAssembler<AgentToolSet>({
      turns: [],
      assemblers: manager.listAssemblers(),
    });

    await assembler.push({
      type: "turn.start",
      turnId: "turn-1",
      turnType: "assistant",
      createdAt: 1,
    });
    await assembler.push({
      type: "step.start",
      stepId: "step-1",
      turnId: "turn-1",
      stepType: "assistant",
      request: unrecordedRequestOf("test-model"),
      createdAt: 2,
    });
    await assembler.push(customEvent("plan.updated"));

    expect(handler).toHaveBeenCalledOnce();
  });
});

describe("tool permissions", () => {
  const call = {
    sessionId: "session-1",
    turnId: "turn-1",
    stepId: "step-1",
    toolCallId: "call-1",
    toolName: "write-file",
    input: { path: "notes.md" },
    messages: [],
  };

  test("an extension decides through pre_tool_call and can be disposed", async () => {
    const { deps, hooks } = makeDeps();
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("policy", (api) => {
        api.on("pre_tool_call", (event) =>
          event.toolName === "write-file" ? { decision: "ask" } : undefined
        );
      })
    );

    await expect(hooks.emit("pre_tool_call", call, {})).resolves.toStrictEqual({
      decision: "ask",
    });

    await manager.dispose("policy");

    // 卸载后扩展不再参与决策，内核也没有留下按名字询问的名单。
    await expect(
      hooks.emit("pre_tool_call", call, {})
    ).resolves.toBeUndefined();
  });
});

describe("capabilities", () => {
  test("seeds the manager with what it was given", async () => {
    const { deps } = makeDeps();
    const token = capability<string>("greeting");
    deps.capabilities = new Map([[token.id, "hi"]]);
    const manager = new ExtensionManager(deps);
    let seen: string | undefined;

    await manager.add(
      new TestExtension("reader", (api) => {
        seen = api.use(token);
      })
    );

    expect(seen).toBe("hi");
  });

  test("removes a provided capability when its provider is disposed", async () => {
    const { deps } = makeDeps();
    const token = capability<string>("greeting");
    const manager = new ExtensionManager(deps);

    await manager.add(
      new TestExtension("provider", (api) => {
        api.provide(token, "hi");
      })
    );
    await manager.dispose("provider");

    await expect(
      manager.add(
        new TestExtension("reader", (api) => {
          api.use(token);
        })
      )
    ).rejects.toThrow('capability "greeting" is not provided');
  });
});
