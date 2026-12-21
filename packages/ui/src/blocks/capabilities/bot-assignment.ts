import type {
  BotGlobalMcpMode,
  BotSkillsConfig,
} from "@workspace/agent-client";

export type BotGlobalMcpSelection = {
  readonly globalMode: BotGlobalMcpMode;
  readonly globalServerIds: readonly string[];
};

export type CapabilityAssignmentBot = {
  readonly id: string;
  readonly isDefault: boolean;
  readonly name: string;
  readonly avatarPath: string | null;
  readonly skills: BotSkillsConfig;
  readonly mcp: BotGlobalMcpSelection;
};

/** Whether a Bot currently inherits or selects one host global Skill. */
export function isBotUsingGlobalSkill(
  skills: BotSkillsConfig,
  skillName: string
): boolean {
  if (skills.globalMode === "all") {
    return true;
  }
  if (skills.globalMode === "none") {
    return false;
  }
  return skills.globalNames.includes(skillName);
}

/**
 * Compute the next `BotSkillsConfig` when toggling one global Skill from Capabilities.
 *
 * Unchecking a Bot in `all` mode converts it to `selected` keeping every other
 * current global Skill. Checking a Bot in `none` mode converts it to `selected`
 * with only that Skill.
 */
export function computeNextBotSkillsConfig(
  current: BotSkillsConfig,
  skillName: string,
  checked: boolean,
  allGlobalSkillNames: readonly string[]
): { skills: BotSkillsConfig; modeChangedFromAll: boolean } {
  if (current.globalMode === "all") {
    if (checked) {
      return { skills: current, modeChangedFromAll: false };
    }
    const remaining = new Set(allGlobalSkillNames);
    remaining.delete(skillName);
    return {
      skills: {
        globalMode: "selected",
        globalNames: [...remaining].toSorted(),
      },
      modeChangedFromAll: true,
    };
  }

  if (current.globalMode === "none") {
    if (!checked) {
      return { skills: current, modeChangedFromAll: false };
    }
    return {
      skills: {
        globalMode: "selected",
        globalNames: [skillName],
      },
      modeChangedFromAll: false,
    };
  }

  const next = new Set(current.globalNames);
  if (checked) {
    next.add(skillName);
  } else {
    next.delete(skillName);
  }
  return {
    skills: {
      globalMode: "selected",
      globalNames: [...next].toSorted(),
    },
    modeChangedFromAll: false,
  };
}

/** Whether a Bot currently inherits or selects one global MCP Server. */
export function isBotUsingGlobalMcp(
  mcp: BotGlobalMcpSelection,
  serverId: string
): boolean {
  if (mcp.globalMode === "all") {
    return true;
  }
  return mcp.globalServerIds.includes(serverId);
}

/**
 * Compute the next global MCP selection when toggling one server from Capabilities.
 *
 * Unchecking a Bot in `all` mode converts it to `selected` keeping every other
 * current global server id.
 */
export function computeNextBotMcpConfig(
  current: BotGlobalMcpSelection,
  serverId: string,
  checked: boolean,
  allGlobalServerIds: readonly string[]
): {
  mcp: { globalMode: BotGlobalMcpMode; globalServerIds: string[] };
  modeChangedFromAll: boolean;
} {
  if (current.globalMode === "all") {
    if (checked) {
      return {
        mcp: {
          globalMode: "all",
          globalServerIds: [...current.globalServerIds],
        },
        modeChangedFromAll: false,
      };
    }
    const remaining = new Set(allGlobalServerIds);
    remaining.delete(serverId);
    return {
      mcp: {
        globalMode: "selected",
        globalServerIds: [...remaining],
      },
      modeChangedFromAll: true,
    };
  }

  const next = new Set(current.globalServerIds);
  if (checked) {
    next.add(serverId);
  } else {
    next.delete(serverId);
  }
  return {
    mcp: {
      globalMode: "selected",
      globalServerIds: [...next],
    },
    modeChangedFromAll: false,
  };
}
