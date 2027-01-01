import { getToolName, splitMcpToolName } from "@workspace/agent-client";
import type { AgentToolPart, AgentToolSet } from "@workspace/agent-client";

import { ToolPanels } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { StepIcon, stepIconForTool } from "./step-icon";
import { pendingSummary } from "./summary";
import type { StepPart } from "./types";
import { defineStepView } from "./view";

/**
 * Which tool this row is about.
 *
 * A routed call is one call from the model's side and another from the tool's
 * side: the row names the tool that actually ran, because `call-tool` says
 * nothing. The real name is in the input; a call that has not got that far falls
 * back to its own name.
 */
export const getDisplayedToolName = (
  part: AgentToolPart<AgentToolSet>
): string => {
  if (part.type !== "tool-call-tool" || !("input" in part)) {
    return getToolName(part);
  }

  return part.input?.name || getToolName(part);
};

/** The name a fallback row shows: `server · tool` for a host call. */
const formattedToolName = (part: AgentToolPart<AgentToolSet>): string => {
  const toolName = getDisplayedToolName(part);
  const mcp = splitMcpToolName(toolName);
  return mcp === undefined ? toolName : `${mcp.serverName} · ${mcp.toolName}`;
};

/**
 * Every call without a view of its own: the two catalog tools, and any tool the
 * host adds at run time.
 *
 * The routing tools name another tool in their input, and a dynamic tool is a
 * name this package has never heard of, so both read the name off the part.
 */
export const FallbackToolStep = defineStepView<
  "dynamic-tool" | Extract<StepPart["type"], `tool-${string}`>
>(
  ({ part, status, duration, onRespond }) => {
    const title = formattedToolName(part);

    return (
      <StepShell
        approvalPart={part}
        body={
          <StepFrame
            duration={duration}
            status={status}
            summary={pendingSummary(part)}
            title={title}
          >
            <ToolPanels part={part} />
          </StepFrame>
        }
        duration={duration}
        icon={<StepIcon name={stepIconForTool(getDisplayedToolName(part))} />}
        label={<StepLabel action={title} />}
        onRespond={onRespond}
        status={status}
        summary={pendingSummary(part)}
      />
    );
  },
  { activeLabel: formattedToolName }
);
