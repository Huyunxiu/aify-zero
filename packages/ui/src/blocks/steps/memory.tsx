import type { AgentToolPart, AgentToolSet } from "@workspace/agent-client";
import { BookOpenIcon } from "@workspace/ui/icons";

import { fileNameOfInput } from "../../lib/workspace-path";
import { ToolPanels } from "../transcript/tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { pendingSummary } from "./summary";
import type { StepPartOf } from "./types";
import { defineStepView } from "./view";

/** The seven tools that read or change Bot Memory. */
export type MemoryToolPartName =
  | "tool-memory-list"
  | "tool-memory-read"
  | "tool-memory-write"
  | "tool-memory-edit"
  | "tool-memory-delete"
  | "tool-search-transcripts"
  | "tool-read-transcript";

/** The scope and subject fields of a memory tool's input. */
function detailOf(part: { input?: unknown }): string | undefined {
  const input = part.input as
    | { path?: unknown; query?: unknown; scope?: unknown }
    | undefined;
  const scope = typeof input?.scope === "string" ? input.scope : undefined;
  const path = typeof input?.path === "string" ? input.path : undefined;
  const query = typeof input?.query === "string" ? input.query : undefined;
  const target = path ?? query;

  if (scope && target) {
    return `${scope} · ${target}`;
  }
  return target ?? scope;
}

/** The verb of one memory tool. */
function actionOf(part: { type: string }): string {
  switch (part.type) {
    case "tool-memory-list": {
      return "List memory";
    }
    case "tool-memory-read": {
      return "Read memory";
    }
    case "tool-memory-write": {
      return "Write memory";
    }
    case "tool-memory-edit": {
      return "Edit memory";
    }
    case "tool-memory-delete": {
      return "Delete memory";
    }
    case "tool-search-transcripts": {
      return "Search transcripts";
    }
    default: {
      return "Read transcript";
    }
  }
}

const activeLabel = (part: StepPartOf<MemoryToolPartName>): string => {
  const action = actionOf(part);
  if (part.type === "tool-search-transcripts") {
    const input = part.input as { query?: unknown } | undefined;
    const query = typeof input?.query === "string" ? input.query : undefined;
    return query ? `${action}: ${query}` : action;
  }
  const input = part.input as { path?: unknown } | undefined;
  const name = fileNameOfInput(input?.path);
  return name ? `${action} ${name}` : action;
};

/**
 * One Bot Memory step.
 *
 * The row names the operation and the file or the words it touched, so the
 * chain shows when the Assistant consulted or changed its memory without a raw
 * tool name and a wall of JSON.
 */
export const MemoryStep = defineStepView<MemoryToolPartName>(
  ({ part, status, duration, onRespond }) => {
    const action = actionOf(part);
    const detail = detailOf(part);

    return (
      <StepShell
        approvalPart={part}
        body={
          <StepFrame
            detail={detail}
            duration={duration}
            status={status}
            summary={pendingSummary(part as AgentToolPart<AgentToolSet>)}
            title={action}
          >
            <ToolPanels part={part as AgentToolPart<AgentToolSet>} />
          </StepFrame>
        }
        duration={duration}
        icon={<BookOpenIcon />}
        label={<StepLabel action={action} detail={detail} />}
        onRespond={onRespond}
        status={status}
        summary={pendingSummary(part as AgentToolPart<AgentToolSet>)}
      />
    );
  },
  { activeLabel }
);
