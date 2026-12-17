import { createHash } from "node:crypto";

import { BUILTIN_STATIC_TOOL_NAMES } from "@workspace/agent-client";
import type {
  AssemblerContext,
  AssemblerModule,
  AgentStreamEvent,
} from "@workspace/agent-client";
import { logger } from "@workspace/shared/logger";
import type { Tool, ToolSet } from "ai";

import type {
  HookEventName,
  HookOptions,
  HooksManager,
  HooksMap,
  PreToolCallResult,
} from "../hooks-manager";
import type { CallTargetResolver } from "../tools/execution";
import type { AgentToolSet, ToolExposure } from "../types";
import { generateEventId, generateStepId } from "../utils/id-util";
import { joinBlocks } from "./block";
import { Capabilities } from "./capabilities";
import type {
  CapabilityToken,
  EventWriter,
  ToolEnvironment,
} from "./capabilities";
import type {
  Extension,
  ExtensionAgentInfo,
  ExtensionAPI,
  ExtensionPartHandle,
  ExtensionStreamAPI,
  InstructionsSection,
} from "./types";

export type ToolRegistrationMeta = {
  dynamic: boolean;
  pluginId: string;
};

export interface ExtensionManagerDeps {
  agent: ExtensionAgentInfo;
  environment: ToolEnvironment;
  /** 内核预先提供的 capability，例如 transcript。 */
  capabilities?: ReadonlyMap<string, unknown>;
  tools: ToolSet;
  registerTool(
    name: string,
    tool: Tool,
    exposure: ToolExposure,
    resolveCall?: CallTargetResolver,
    meta?: ToolRegistrationMeta
  ): void;
  unregisterTool(name: string): void;
  hooks: HooksManager;
}

interface RegisteredSection {
  section: InstructionsSection;
  /** 同优先级时按注册顺序决定先后。 */
  order: number;
}

interface RegisteredExtension {
  extension: Extension;
  /** 这个扩展注册的工具，卸载时用它判断工具是否仍然归自己所有。 */
  tools: Map<string, Tool>;
  sections: RegisteredSection[];
  hookOffs: (() => void)[];
  /** 这个扩展贡献的装配模块，卸载时按顺序移除。 */
  assemblers: AssemblerModule<AgentToolSet>[];
  /** 这个扩展提供的 capability id。 */
  capabilities: Set<string>;
}

/**
 * 扩展管理器。
 *
 * 工具、hook 和提示片段在 `add` 时立即生效；扩展自己的资源（技能、上下文
 * 文件等）由扩展在 `init` 里加载并持有，管理器不关心。
 */
export class ExtensionManager {
  readonly #extensions = new Map<string, RegisteredExtension>();
  readonly #sections: RegisteredSection[] = [];
  /** 按注册顺序排好的装配模块；每个 turn 开始时注入装配器。 */
  readonly #assemblers: AssemblerModule<AgentToolSet>[] = [];
  /** 已被认领的 custom kind → 扩展 id。 */
  readonly #assemblerKeys = new Map<string, string>();
  /** capability id → 提供它的扩展 id；内核预置的没有所有者。 */
  readonly #capabilityOwners = new Map<string, string>();
  readonly #capabilities: Map<string, unknown>;
  readonly #deps: ExtensionManagerDeps;
  #order = 0;

  constructor(deps: ExtensionManagerDeps) {
    this.#deps = deps;
    this.#capabilities = new Map(deps.capabilities);
  }

  /**
   * 注册一个扩展。重复 id、工具名或提示片段 id 冲突都会抛错；扩展的
   * `init` 失败时，已经产生的工具、hook 和提示片段会被回滚。
   */
  async add(extension: Extension): Promise<void> {
    if (this.#extensions.has(extension.id)) {
      throw new Error(`extension "${extension.id}" is already registered`);
    }

    const record: RegisteredExtension = {
      extension,
      tools: new Map(),
      sections: [],
      hookOffs: [],
      assemblers: [],
      capabilities: new Set(),
    };

    try {
      await extension.init(this.#createApi(record));
    } catch (error) {
      await this.#discard(record);
      throw error;
    }

    this.#extensions.set(extension.id, record);
  }

  /** 卸载一个扩展；不存在时返回 false。 */
  async dispose(id: string): Promise<boolean> {
    const record = this.#extensions.get(id);
    if (!record) {
      return false;
    }

    this.#extensions.delete(id);
    await this.#discard(record);

    return true;
  }

  /** 按注册的逆序卸载全部扩展。 */
  async disposeAll(): Promise<void> {
    const ids = [...this.#extensions.keys()].toReversed();
    for (const id of ids) {
      await this.dispose(id);
    }
  }

  /**
   * 当前所有装配模块，按注册顺序排好。
   *
   * 模块集合在 turn 开始时取一次快照：turn 中途加载或卸载扩展只影响下一个
   * turn，重放同一个 turn 才能得到同样的 transcript。
   */
  listAssemblers(): readonly AssemblerModule<AgentToolSet>[] {
    return [...this.#assemblers];
  }

  /**
   * 读取一个已经提供的 capability，没有时返回 undefined。
   *
   * 这是给内核用的：`use` 是扩展的入口，缺失就抛错；内核只是想知道某个
   * 能力有没有被装上。
   */
  capability<T>(token: CapabilityToken<T>): T | undefined {
    return this.#capabilities.get(token.id) as T | undefined;
  }

  /** 当前所有提示片段，已经按执行顺序排好。 */
  listSections(): InstructionsSection[] {
    return [...this.#sections]
      .toSorted(
        (a, b) =>
          (a.section.priority ?? 0) - (b.section.priority ?? 0) ||
          a.order - b.order
      )
      .map((entry) => entry.section);
  }

  /** Applies every instructions section to `base`, in order. */
  renderInstructions(base = ""): string {
    return renderSections(this.listSections(), base);
  }

  #createApi(record: RegisteredExtension): ExtensionAPI {
    const pluginId = record.extension.id;
    const writeEvent = async (
      event: AgentStreamEvent<AgentToolSet>
    ): Promise<void> => {
      const events = this.#capabilities.get(Capabilities.events.id) as
        | EventWriter
        | undefined;
      if (!events) {
        throw new Error(
          `capability "${Capabilities.events.id}" is not provided`
        );
      }
      await events.write(event);
    };

    const openPart = async (input: {
      turnId: string;
      stepId: string;
      id?: string;
      kind: string;
      version: number;
      visibility: "visible" | "silent";
      data: Parameters<ExtensionStreamAPI["openPart"]>[0]["data"];
      fallback?: Parameters<ExtensionStreamAPI["openPart"]>[0]["fallback"];
      state?: "streaming" | "done";
      onInterrupt?: "done" | "retract";
    }): Promise<ExtensionPartHandle> => {
      const id = input.id ?? generateEventId();
      const currentVersion = input.version;
      let currentVisibility = input.visibility;

      await writeEvent({
        type: "extension.part.upsert",
        turnId: input.turnId,
        stepId: input.stepId,
        id,
        pluginId,
        kind: input.kind,
        version: currentVersion,
        visibility: currentVisibility,
        data: input.data,
        ...(input.fallback === undefined ? {} : { fallback: input.fallback }),
        ...(input.state === undefined ? {} : { state: input.state }),
        ...(input.onInterrupt === undefined
          ? {}
          : { onInterrupt: input.onInterrupt }),
        createdAt: Date.now(),
      });

      return {
        id,
        update: async (patch) => {
          if (patch.visibility !== undefined) {
            currentVisibility = patch.visibility;
          }
          await writeEvent({
            type: "extension.part.upsert",
            turnId: input.turnId,
            stepId: input.stepId,
            id,
            pluginId,
            kind: input.kind,
            version: currentVersion,
            visibility: currentVisibility,
            data: patch.data,
            ...(patch.fallback === undefined
              ? {}
              : { fallback: patch.fallback }),
            createdAt: Date.now(),
          });
        },
        end: async (final) => {
          await writeEvent({
            type: "extension.part.end",
            turnId: input.turnId,
            stepId: input.stepId,
            id,
            pluginId,
            kind: input.kind,
            ...(final?.data === undefined ? {} : { data: final.data }),
            ...(final?.fallback === undefined
              ? {}
              : { fallback: final.fallback }),
            createdAt: Date.now(),
          });
        },
        retract: async () => {
          await writeEvent({
            type: "extension.part.retract",
            turnId: input.turnId,
            stepId: input.stepId,
            id,
            pluginId,
            kind: input.kind,
            createdAt: Date.now(),
          });
        },
      };
    };

    const stream: ExtensionStreamAPI = {
      signal: (kind, payload) => {
        const signals = this.#capabilities.get(Capabilities.signals.id) as
          | {
              broadcast(pluginId: string, kind: string, payload: unknown): void;
            }
          | undefined;
        signals?.broadcast(pluginId, kind, payload);
      },
      openPart,
      beginStep: async (input) => {
        const stepId = input.stepId ?? generateStepId();
        await writeEvent({
          type: "step.start",
          turnId: input.turnId,
          stepId,
          stepType: "extension",
          pluginId,
          kind: input.kind,
          ...(input.request === undefined ? {} : { request: input.request }),
          createdAt: Date.now(),
        });

        return {
          stepId,
          openPart: (partInput) =>
            openPart({
              ...partInput,
              turnId: input.turnId,
              stepId,
            }),
          finish: async (finishInput) => {
            await writeEvent({
              ...finishInput,
              type: "step.finish",
              turnId: input.turnId,
              stepId,
              createdAt: Date.now(),
            });
          },
        };
      },
    };

    // 全部用箭头函数，让回调里的 this 仍然指向管理器。
    return {
      agent: this.#deps.agent,
      environment: this.#deps.environment,
      stream,
      tool: (name, tool, options) => {
        if (name in this.#deps.tools && !options?.override) {
          throw new Error(`tool "${name}" is already registered`);
        }
        const dynamic =
          options?.dynamic ?? !BUILTIN_STATIC_TOOL_NAMES.has(name);
        const toolPluginId = options?.pluginId ?? pluginId;
        this.#deps.registerTool(
          name,
          tool,
          options?.exposure ?? "direct",
          options?.resolveCall,
          { dynamic, pluginId: toolPluginId }
        );
        record.tools.set(name, tool);
      },
      use: <T>(token: CapabilityToken<T>): T => {
        const value = this.#capabilities.get(token.id);
        if (value === undefined) {
          throw new Error(`capability "${token.id}" is not provided`);
        }
        return value as T;
      },
      optional: <T>(token: CapabilityToken<T>): T | undefined =>
        this.#capabilities.get(token.id) as T | undefined,
      provide: <T>(
        token: CapabilityToken<T>,
        value: T,
        options?: { override?: boolean }
      ): void => {
        const owner = this.#capabilityOwners.get(token.id);
        if (owner !== undefined && !options?.override) {
          throw new Error(
            `capability "${token.id}" is already provided by extension "${owner}"`
          );
        }
        this.#capabilities.set(token.id, value);
        this.#capabilityOwners.set(token.id, record.extension.id);
        record.capabilities.add(token.id);
      },
      instructionsSection: (section) => {
        if (this.#sections.some((entry) => entry.section.id === section.id)) {
          throw new Error(
            `instructions section "${section.id}" is already registered`
          );
        }

        const entry: RegisteredSection = { section, order: this.#order++ };
        record.sections.push(entry);
        this.#sections.push(entry);
      },
      instructionsDigest: () =>
        createHash("sha256")
          .update(
            renderSections(
              this.listSections().filter(
                (section) => section.excludeFromPrefixDigest !== true
              )
            )
          )
          .digest("hex"),
      on: <K extends HookEventName>(
        name: K,
        handler: HooksMap[K],
        options?: HookOptions
      ): void => {
        if (name === "pre_tool_call") {
          const preHandler = handler as HooksMap["pre_tool_call"];
          const wrapped: HooksMap["pre_tool_call"] = async (event, api) => {
            const decision = await preHandler(event, api);
            if (!decision) {
              return null;
            }
            const {
              approvalExtension,
              approvalExtensions: _ignoredForeignExtensions,
              ...rest
            } = decision;
            if (approvalExtension === undefined) {
              return Object.keys(rest).length === 0
                ? null
                : (rest as PreToolCallResult);
            }
            return {
              ...rest,
              approvalExtensions: {
                [pluginId]: approvalExtension,
              },
            } as PreToolCallResult;
          };
          record.hookOffs.push(
            this.#deps.hooks.on("pre_tool_call", wrapped, options)
          );
          return;
        }
        // 绑定在管理器上的 off 函数，卸载扩展时一并调用。
        record.hookOffs.push(this.#deps.hooks.on(name, handler, options));
      },
      assembler: (module) => {
        console.warn(
          `[agent] ExtensionAPI.assembler() called by "${pluginId}" is deprecated; use api.stream with declarative AgentExtensionPart instead.`
        );
        const name = `${record.extension.id}/${module.name}`;
        if (this.#assemblers.some((candidate) => candidate.name === name)) {
          throw new Error(`assembler "${name}" is already registered`);
        }

        for (const key of Object.keys(module.events)) {
          if (!key.startsWith(CUSTOM_EVENT_PREFIX)) {
            throw new Error(
              `assembler event "${key}" is not a custom kind; protocol events are assembled by the core modules`
            );
          }

          if (key.length === CUSTOM_EVENT_PREFIX.length) {
            throw new Error(`assembler event "${key}" has an empty kind`);
          }

          const owner = this.#assemblerKeys.get(key);
          if (owner) {
            throw new Error(
              `assembler event "${key}" is already handled by extension "${owner}"`
            );
          }
        }

        const isolated = isolateAssembler(record.extension.id, {
          ...module,
          name,
        });
        for (const key of Object.keys(module.events)) {
          this.#assemblerKeys.set(key, record.extension.id);
        }
        record.assemblers.push(isolated);
        this.#assemblers.push(isolated);
      },
    };
  }

  async #discard(record: RegisteredExtension): Promise<void> {
    for (const entry of record.sections) {
      this.#remove(this.#sections, entry);
    }

    for (const module of record.assemblers) {
      this.#remove(this.#assemblers, module);
      // 只撤自己还持有的键。
      for (const key of Object.keys(module.events)) {
        if (this.#assemblerKeys.get(key) === record.extension.id) {
          this.#assemblerKeys.delete(key);
        }
      }
    }

    for (const [name, tool] of record.tools) {
      // 只有当前工具仍然是这个扩展注册的那一个才删除，避免把后来覆盖的
      // 工具一起带走。
      if (this.#deps.tools[name] === tool) {
        this.#deps.unregisterTool(name);
      }
    }

    for (const id of record.capabilities) {
      // 只撤自己仍然持有的 capability。
      if (this.#capabilityOwners.get(id) === record.extension.id) {
        this.#capabilities.delete(id);
        this.#capabilityOwners.delete(id);
      }
    }

    for (const off of record.hookOffs) {
      try {
        off();
      } catch (error) {
        logger.warn(
          `[extensions] "${record.extension.id}" hook cleanup failed`,
          error
        );
      }
    }

    try {
      await record.extension.dispose();
    } catch (error) {
      logger.warn(
        `[extensions] "${record.extension.id}" dispose failed`,
        error
      );
    }
  }

  #remove<T>(list: T[], entry: T): void {
    const index = list.indexOf(entry);
    if (index !== -1) {
      list.splice(index, 1);
    }
  }
}

/** 扩展自己的事件键前缀。 */
const CUSTOM_EVENT_PREFIX = "custom:";

/**
 * 把扩展的 handler 包成失败不打断流的形式。
 *
 * 扩展是运行期加载的代码：一个 handler 抛错时，装配器继续装配剩下的 part，
 * 而不是让整轮对话失败。错误带扩展 id，日志里能定位到来源。
 */
function isolateAssembler(
  extensionId: string,
  module: AssemblerModule<AgentToolSet>
): AssemblerModule<AgentToolSet> {
  const events: Record<string, unknown> = {};

  for (const [key, handler] of Object.entries(module.events)) {
    if (typeof handler !== "function") {
      continue;
    }

    const run = handler as (
      ctx: AssemblerContext<AgentToolSet>,
      event: AgentStreamEvent<AgentToolSet>
    ) => void | Promise<void>;

    events[key] = async (
      ctx: AssemblerContext<AgentToolSet>,
      event: AgentStreamEvent<AgentToolSet>
    ): Promise<void> => {
      try {
        await run(ctx, event);
      } catch (error) {
        logger.warn(
          `[extensions] "${extensionId}" assembler failed on ${event.type}`,
          error
        );
      }
    };
  }

  return {
    name: module.name,
    events: events as unknown as AssemblerModule<AgentToolSet>["events"],
    ...(module.settle ? { settle: module.settle } : {}),
  };
}

/** Joins the blocks of every section after `base`, in priority order. */
export function renderSections(
  sections: readonly InstructionsSection[],
  base = ""
): string {
  return joinBlocks([base, ...sections.map((section) => section.render())]);
}
