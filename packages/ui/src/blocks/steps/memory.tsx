import type { AgentToolPart, AgentToolSet } from "@workspace/agent-client";
import { BookOpenIcon } from "lucide-react";

import { ToolPanels } from "../tool-panels";
import { StepFrame, StepLabel, StepShell } from "./shell";
import { pendingSummary } from "./summary";
import type { StepViewPropsOf } from "./types";

/** The seven tools that read or change Bot Memory. */
export type MemoryToolPartName =
  | "tool-memory-list"
  | "tool-memory-read"
  | "tool-memory-write"
  | "tool-memory-edit"
  | "tool-memory-delete"
  | "tool-search-transcripts"
  | "tool-read-transcript";

/** The one field of a memory tool's input that names its subject. */
function detailOf(part: { input?: unknown }): string | undefined {
  const input = part.input as { path?: unknown; query?: unknown } | undefined;
  const path = typeof input?.path === "string" ? input.path : undefined;
  const query = typeof input?.query === "string" ? input.query : undefined;

  return path ?? query;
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

/**
 * One Bot Memory step.
 *
 * The row names the operation and the file or the words it touched, so the
 * chain shows when the Assistant consulted or changed its memory without a raw
 * tool name and a wall of JSON.
 */
export const MemoryStep = ({
  part,
  status,
  duration,
  onRespond,
}: StepViewPropsOf<MemoryToolPartName>) => {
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
          <ToolPanels
            onRespond={onRespond}
            part={part as AgentToolPart<AgentToolSet>}
          />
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
};
